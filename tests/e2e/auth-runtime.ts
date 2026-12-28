import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { request as playwrightRequest, type APIRequestContext, type APIResponse } from "@playwright/test";
import dotenv from "dotenv";
import { createPool, type Pool, type RowDataPacket } from "mysql2/promise";

const E2E_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(E2E_DIR, "..", "..");
const TEST_DATABASE_NAME = process.env.MEDIALATTICE_TEST_DB_NAME ?? "medialattice_test";
const SERVER_ENTRY = path.join(PROJECT_ROOT, "server", "dist", "server.js");
const MIGRATION_ENTRY = path.join(PROJECT_ROOT, "server", "dist", "db", "migrate-cli.js");
const DROPPABLE_TABLES = [
  "upload_parts",
  "upload_sessions",
  "file_tags",
  "files",
  "tags",
  "folders",
  "sessions",
  "admins",
  "schema_migrations",
] as const;

export interface AuthE2eRuntimeConfig {
  readonly host: string;
  readonly db: {
    readonly host: string;
    readonly port: number;
    readonly name: string;
    readonly user: string;
    readonly password: string;
    readonly ssl: boolean;
    readonly connectionLimit: number;
  };
  readonly dataDir: string;
}

function readRootEnvironment(): NodeJS.ProcessEnv {
  let fileEnvironment: Record<string, string> = {};
  try {
    fileEnvironment = dotenv.parse(readFileSync(path.join(PROJECT_ROOT, ".env")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  return { ...fileEnvironment, ...process.env };
}

function integerFromEnvironment(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined || value.trim() === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`E2E 测试环境变量 ${label} 不是正整数`);
  }
  return parsed;
}

function createE2ePool(config: AuthE2eRuntimeConfig): Pool {
  const { db } = config;
  const loopback = new Set(["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  return createPool({
    host: db.host,
    port: db.port,
    user: db.user,
    password: db.password,
    database: db.name,
    waitForConnections: true,
    connectionLimit: db.connectionLimit,
    queueLimit: 0,
    connectTimeout: 10_000,
    timezone: "Z",
    charset: "utf8mb4",
    multipleStatements: false,
    namedPlaceholders: false,
    ssl: db.ssl ? { rejectUnauthorized: true } : undefined,
    allowPublicKeyRetrieval: !db.ssl && loopback.has(db.host.trim().toLowerCase()),
  });
}

async function runMigrationCli(environment: NodeJS.ProcessEnv): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [MIGRATION_ENTRY], {
      cwd: PROJECT_ROOT,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`迁移 E2E 测试库失败（退出码 ${code ?? "null"}）：\n${output}`));
      }
    });
  });
}

async function reserveLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function portIsClosed(baseUrl: string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await fetch(`${baseUrl}/api/setup/status`);
    } catch {
      return;
    }
    await sleep(100);
  }
  throw new Error("E2E 测试服务关闭后端口仍然响应");
}

async function resetTestDatabase(pool: Pool): Promise<void> {
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT DATABASE() AS name");
    const databaseName = String(rows[0]?.name ?? "");
    if (!/_test$/i.test(databaseName)) {
      throw new Error(`拒绝清理非测试数据库：${databaseName}`);
    }
    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    try {
      for (const table of DROPPABLE_TABLES) {
        await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
      }
    } finally {
      await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    }
  } finally {
    connection.release();
  }
}

export interface SessionCookieReplay {
  readonly raw: string;
  readonly value: string;
}

/** 从 Set-Cookie 响应头中取出当前会话 Cookie 的原始名值，用于重放旧 Cookie。 */
export function sessionCookieFromResponse(response: APIResponse, label: string): SessionCookieReplay {
  const setCookie = response.headers()["set-cookie"];
  if (!setCookie) {
    throw new Error(`${label} 未收到 Set-Cookie`);
  }
  const match = /medialattice_session=([^;]+)/.exec(setCookie);
  if (!match) {
    throw new Error(`${label} 的 Set-Cookie 不含 medialattice_session`);
  }
  const value = match[1] ?? "";
  return { raw: `medialattice_session=${value}`, value };
}

/**
 * 官方 Playwright 认证测试的隔离运行时：
 * - 只连 MEDIALATTICE_TEST_DB_NAME 指定的 *_test 数据库，不碰真实资料库；
 * - 每次测试前重置并迁移测试库、清空临时 DATA_DIR、启动真实生产构建；
 * - 允许同一端口重启服务，用于验证数据库会话跨重启仍有效；
 * - 结束后重置测试库、关闭连接池并删除临时目录。
 */
export class AuthE2eRuntime {
  readonly config: AuthE2eRuntimeConfig;
  readonly pool: Pool;
  readonly port: number;
  private child: ChildProcess | undefined;
  private output = "";

  private constructor(config: AuthE2eRuntimeConfig, pool: Pool, port: number) {
    this.config = config;
    this.pool = pool;
    this.port = port;
  }

  static async create(): Promise<AuthE2eRuntime> {
    if (!/_test$/i.test(TEST_DATABASE_NAME)) {
      throw new Error("测试数据库名必须以 _test 结尾");
    }
    const environment = readRootEnvironment();
    const password = environment.DB_PASSWORD ?? "";
    if (password.trim().length === 0) {
      throw new Error("E2E 测试需要可用的 DB_PASSWORD（来自 .env 或当前进程环境）");
    }
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "medialattice-e2e-"));
    const config: AuthE2eRuntimeConfig = {
      host: "127.0.0.1",
      db: {
        host: environment.DB_HOST?.trim() || "127.0.0.1",
        port: integerFromEnvironment(environment.DB_PORT, 3306, "DB_PORT"),
        name: TEST_DATABASE_NAME,
        user: environment.DB_USER?.trim() || "medialattice_app",
        password,
        ssl: (environment.DB_SSL ?? "").trim().toLowerCase() === "true",
        connectionLimit: integerFromEnvironment(
          environment.DB_CONNECTION_LIMIT,
          10,
          "DB_CONNECTION_LIMIT",
        ),
      },
      dataDir,
    };
    const pool = createE2ePool(config);
    const port = await reserveLoopbackPort();
    return new AuthE2eRuntime(config, pool, port);
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get serverOutput(): string {
    return this.output;
  }

  async prepareTest(): Promise<void> {
    await this.stopServer();
    await resetTestDatabase(this.pool);
    await runMigrationCli(this.serverEnvironment());
    await rm(this.config.dataDir, { recursive: true, force: true });
    await mkdir(this.config.dataDir, { recursive: true });
    this.output = "";
    await this.startServer();
  }

  private serverEnvironment(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOST: this.config.host,
      PORT: String(this.port),
      DB_NAME: this.config.db.name,
      DATA_DIR: this.config.dataDir,
    };
  }

  private async startServer(): Promise<void> {
    if (this.child) {
      throw new Error("E2E 测试服务已在运行");
    }
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: PROJECT_ROOT,
      env: this.serverEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      this.output += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      this.output += chunk;
    });

    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (child.exitCode !== null) {
        this.child = undefined;
        throw new Error(`E2E 测试服务提前退出（${child.exitCode}）：\n${this.output}`);
      }
      try {
        const response = await fetch(`${this.baseUrl}/api/setup/status`);
        if (response.status === 200) {
          return;
        }
      } catch {
        // 服务尚未开始监听。
      }
      await sleep(100);
    }
    await this.stopServer();
    throw new Error(`E2E 测试服务未能就绪：\n${this.output}`);
  }

  async stopServer(): Promise<void> {
    const child = this.child;
    if (!child) {
      return;
    }
    this.child = undefined;
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await Promise.race([
        once(child, "exit").then(() => undefined),
        sleep(5_000),
      ]);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await Promise.race([
          once(child, "exit").then(() => undefined),
          sleep(3_000),
        ]);
      }
    }
    await portIsClosed(this.baseUrl);
  }

  async restartServer(): Promise<void> {
    await this.stopServer();
    await this.startServer();
  }

  async dispose(): Promise<void> {
    await this.stopServer().catch(() => undefined);
    await resetTestDatabase(this.pool).catch(() => undefined);
    await this.pool.end().catch(() => undefined);
    await rm(this.config.dataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 新建带同源 Origin 的 API 请求上下文；`cookie` 为需要重放的旧 Cookie 原始名值。 */
export async function newApiContext(
  runtime: AuthE2eRuntime,
  cookie?: string,
): Promise<APIRequestContext> {
  const extraHTTPHeaders: Record<string, string> = { Origin: runtime.baseUrl };
  if (cookie) {
    extraHTTPHeaders.Cookie = cookie;
  }
  return await playwrightRequest.newContext({
    baseURL: runtime.baseUrl,
    extraHTTPHeaders,
  });
}
