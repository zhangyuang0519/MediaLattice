import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { runResetRootPasswordCli } from "../src/cli/reset-root-password.js";
import { PasswordPolicyError, hashPassword, verifyPassword } from "../src/services/password.js";
import {
  RootAdminNotFoundError,
  resetRootPassword,
  type RootPasswordResetStore,
} from "../src/services/root-password-reset.js";
import { createSession } from "../src/services/session.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let oldPasswordHash: string;

const OLD_PASSWORD = "MediaLattice old root password 2026";
const NEW_PASSWORD = "MediaLattice reset root password 2026";
const THIRD_PASSWORD = "MediaLattice different root password 2026";
const SERVER_DIR = fileURLToPath(new URL("../", import.meta.url));

interface PasswordHashRow extends RowDataPacket {
  password_hash: string;
}

interface CountRow extends RowDataPacket {
  count: number | string;
}

before(async () => {
  config = await createTestConfig();
  pool = createDatabasePool(config.db);
  oldPasswordHash = await hashPassword(OLD_PASSWORD);
});

after(async () => {
  try {
    await resetTestDatabase(pool);
  } finally {
    await pool.end();
    await cleanupTestConfig(config);
  }
});

beforeEach(async () => {
  await resetTestDatabase(pool);
  await migrateDatabase(pool);
});

async function createAdmin(
  username: string,
  role: "root" | "subadmin" = username === "root" ? "root" : "subadmin",
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active, created_at)
     VALUES (?, ?, ?, ?, 1, UTC_TIMESTAMP(3))`,
    [username, username, oldPasswordHash, role],
  );
  return Number(result.insertId);
}

async function readPasswordHash(adminId: number): Promise<string> {
  const [rows] = await pool.execute<PasswordHashRow[]>(
    "SELECT password_hash FROM admins WHERE id = ?",
    [adminId],
  );
  assert.ok(rows[0]);
  return rows[0].password_hash;
}

async function adminSessionCount(adminId: number): Promise<number> {
  const [rows] = await pool.execute<CountRow[]>(
    "SELECT COUNT(*) AS count FROM sessions WHERE admin_id = ?",
    [adminId],
  );
  return Number(rows[0]?.count ?? 0);
}

function makeCapture(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return { stream, text: () => chunks.join("") };
}

interface InProcessCliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runInProcess(
  inputText: string,
  args: readonly string[] = [],
  store: RootPasswordResetStore = pool,
): Promise<InProcessCliResult> {
  const output = makeCapture();
  const errorOutput = makeCapture();
  const code = await runResetRootPasswordCli({
    input: Readable.from(inputText.length === 0 ? [] : [Buffer.from(inputText, "utf8")]),
    output: output.stream,
    errorOutput: errorOutput.stream,
    args,
    store,
  });
  return { code, stdout: output.text(), stderr: errorOutput.text() };
}

interface ChildResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runResetScript(stdinText: string): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/cli/reset-root-password.ts"],
      {
        cwd: SERVER_DIR,
        env: { ...process.env, DB_NAME: config.db.name },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolve({ code, signal, stdout, stderr });
    });
    child.stdin.end(stdinText);
  });
}

/** 让重置事务在删除会话时失败，用于验证更新密码也被一并回滚。 */
function createDeleteFailingStore(): RootPasswordResetStore {
  return {
    getConnection: (async () => {
      const connection = await pool.getConnection();
      return new Proxy(connection, {
        get(target, property) {
          if (property === "execute") {
            return async (sql: string, values?: unknown) => {
              if (typeof sql === "string" && sql.startsWith("DELETE FROM sessions")) {
                throw new Error("injected session cleanup failure");
              }
              return (target.execute as (...args: unknown[]) => unknown)(sql, values);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as unknown as RootPasswordResetStore["getConnection"],
    execute: pool.execute.bind(pool) as RootPasswordResetStore["execute"],
  };
}

test("AUTH-09: resetRootPassword 更新 root 哈希并只撤销 root 的全部会话", async () => {
  const rootId = await createAdmin("root", "root");
  const otherId = await createAdmin("alice", "subadmin");
  await createSession(pool, rootId);
  await createSession(pool, rootId);
  await createSession(pool, otherId);
  assert.equal(await adminSessionCount(rootId), 2);

  const result = await resetRootPassword(pool, NEW_PASSWORD);

  assert.deepEqual(result, { adminId: rootId, revokedSessions: 2 });
  const nextHash = await readPasswordHash(rootId);
  assert.notEqual(nextHash, oldPasswordHash);
  assert.equal(await verifyPassword(OLD_PASSWORD, nextHash), false);
  assert.equal(await verifyPassword(NEW_PASSWORD, nextHash), true);
  assert.equal(await adminSessionCount(rootId), 0);
  assert.equal(await adminSessionCount(otherId), 1);
});

test("AUTH-09: 没有 root 时拒绝重置，不创建 root 也不影响已有子管理员", async () => {
  const subadminId = await createAdmin("alice", "subadmin");
  await createSession(pool, subadminId);

  await assert.rejects(resetRootPassword(pool, NEW_PASSWORD), RootAdminNotFoundError);

  const [admins] = await pool.execute<CountRow[]>("SELECT COUNT(*) AS count FROM admins");
  assert.equal(Number(admins[0]?.count), 1);
  assert.equal(await readPasswordHash(subadminId), oldPasswordHash);
  assert.equal(await adminSessionCount(subadminId), 1);
});

test("AUTH-09: 新密码不符合策略时在写库前拒绝，旧哈希与会话保持不变", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);

  await assert.rejects(resetRootPassword(pool, "short"), PasswordPolicyError);

  assert.equal(await readPasswordHash(rootId), oldPasswordHash);
  assert.equal(await adminSessionCount(rootId), 1);
});

test("AUTH-09: 删除会话失败时整个重置事务回滚，旧密码仍有效", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);
  await createSession(pool, rootId);

  await assert.rejects(
    resetRootPassword(createDeleteFailingStore(), NEW_PASSWORD),
    /injected session cleanup failure/,
  );

  const currentHash = await readPasswordHash(rootId);
  assert.equal(currentHash, oldPasswordHash);
  assert.equal(await verifyPassword(OLD_PASSWORD, currentHash), true);
  assert.equal(await adminSessionCount(rootId), 2);
});

test("AUTH-09: CLI 二次确认不一致时退出码为 1，不改哈希、不撤销会话、不回显密码", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);

  const result = await runInProcess(`${NEW_PASSWORD}\n${THIRD_PASSWORD}\n`);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /两次输入的新密码不一致/);
  assert.equal(result.stderr.includes(NEW_PASSWORD), false);
  assert.equal(result.stdout.includes(NEW_PASSWORD), false);
  assert.equal(await readPasswordHash(rootId), oldPasswordHash);
  assert.equal(await adminSessionCount(rootId), 1);
});

test("AUTH-09: CLI 不接受弱密码，策略提示不包含输入内容", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);
  const weakPassword = "short";

  const result = await runInProcess(`${weakPassword}\n${weakPassword}\n`);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /新密码不符合要求：.*至少需要 8 个字符/);
  assert.equal(result.stderr.includes(weakPassword), false);
  assert.equal(result.stdout.includes(weakPassword), false);
  assert.equal(await readPasswordHash(rootId), oldPasswordHash);
  assert.equal(await adminSessionCount(rootId), 1);
});

test("AUTH-09: CLI 拒绝命令行参数中的密码，不读取标准输入也不改库", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);

  const result = await runInProcess(`${NEW_PASSWORD}\n${NEW_PASSWORD}\n`, [
    "--password",
    NEW_PASSWORD,
  ]);

  assert.equal(result.code, 1);
  assert.match(result.stderr, /不接受命令行参数/);
  assert.equal(result.stderr.includes(NEW_PASSWORD), false);
  assert.equal(result.stdout.includes(NEW_PASSWORD), false);
  assert.equal(await readPasswordHash(rootId), oldPasswordHash);
  assert.equal(await adminSessionCount(rootId), 1);
});

test("AUTH-09: CLI 在 EOF 取消且没有 root 时给出明确失败，不留下部分修改", async () => {
  const rootId = await createAdmin("root", "root");
  await createSession(pool, rootId);

  const cancelled = await runInProcess("");
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.stderr, /已取消：未读取到完整的新密码/);
  assert.equal(await readPasswordHash(rootId), oldPasswordHash);
  assert.equal(await adminSessionCount(rootId), 1);

  await resetTestDatabase(pool);
  await migrateDatabase(pool);
  const subadminId = await createAdmin("alice", "subadmin");
  const noRoot = await runInProcess(`${NEW_PASSWORD}\n${NEW_PASSWORD}\n`);
  assert.equal(noRoot.code, 1);
  assert.match(noRoot.stderr, /未找到 root 管理员/);
  assert.equal(await readPasswordHash(subadminId), oldPasswordHash);
});

test("AUTH-09: 真实子进程从标准输入读取并确认新密码，脚本入口生效且旧会话作废", async () => {
  const rootId = await createAdmin("root", "root");
  const otherId = await createAdmin("alice", "subadmin");
  await createSession(pool, rootId);
  await createSession(pool, rootId);
  await createSession(pool, otherId);

  const result = await runResetScript(`${NEW_PASSWORD}\n${NEW_PASSWORD}\n`);

  assert.equal(result.code, 0, `CLI stderr: ${result.stderr}`);
  assert.equal(result.signal, null);
  assert.match(result.stdout, /root 密码已重置/);
  assert.match(result.stdout, /共撤销 2 个/);
  assert.equal(result.stdout.includes(NEW_PASSWORD), false);
  assert.equal(result.stderr.includes(NEW_PASSWORD), false);
  const nextHash = await readPasswordHash(rootId);
  assert.equal(await verifyPassword(OLD_PASSWORD, nextHash), false);
  assert.equal(await verifyPassword(NEW_PASSWORD, nextHash), true);
  assert.equal(await adminSessionCount(rootId), 0);
  assert.equal(await adminSessionCount(otherId), 1);
});
