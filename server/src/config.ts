import path from "node:path";
import { fileURLToPath } from "node:url";
import { isIP } from "node:net";
import dotenv from "dotenv";

const SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** 项目根目录（server/src 或 server/dist 向上两级）。 */
export const PROJECT_ROOT = path.resolve(SOURCE_DIR, "../..");
/** server 目录（源码与构建产物都位于其下一级）。 */
export const SERVER_ROOT = path.resolve(SOURCE_DIR, "..");
/** 前端生产构建产物目录。 */
export const WEB_DIST_DIR = path.join(PROJECT_ROOT, "web", "dist");
/** 默认环境文件；不打印其绝对路径，避免日志泄露服务器目录。 */
export const DEFAULT_ENV_FILE = path.join(PROJECT_ROOT, ".env");

export const CONFIG_DEFAULTS = Object.freeze({
  HOST: "127.0.0.1",
  PORT: 8787,
  DB_HOST: "127.0.0.1",
  DB_PORT: 3306,
  DB_NAME: "medialattice",
  DB_USER: "medialattice_app",
  DB_SSL: false,
  DB_CONNECTION_LIMIT: 10,
  DATA_DIR: "./data",
  MAX_UPLOAD_BYTES: 10_737_418_240,
  CHUNK_SIZE_BYTES: 5_242_880,
  UPLOAD_SESSION_TTL_HOURS: 168,
  COOKIE_SECURE: false,
});

export const CONFIG_LIMITS = Object.freeze({
  PORT_MIN: 1,
  PORT_MAX: 65_535,
  DB_CONNECTION_LIMIT_MIN: 1,
  DB_CONNECTION_LIMIT_MAX: 100,
  MAX_UPLOAD_BYTES_MIN: 1,
  MAX_UPLOAD_BYTES_MAX: Number.MAX_SAFE_INTEGER,
  // 基线写死的是 1–16 MiB，下界是 1 MiB（1048576 字节），不是 1 字节。
  CHUNK_SIZE_BYTES_MIN: 1024 * 1024,
  CHUNK_SIZE_BYTES_MAX: 16 * 1024 * 1024,
  UPLOAD_SESSION_TTL_HOURS_MIN: 1,
  UPLOAD_SESSION_TTL_HOURS_MAX: 8_760,
});

export interface DatabaseConfig {
  host: string;
  port: number;
  name: string;
  user: string;
  password: string;
  ssl: boolean;
  connectionLimit: number;
}

export interface AppConfig {
  host: string;
  port: number;
  db: DatabaseConfig;
  dataDir: string;
  maxUploadBytes: number;
  chunkSizeBytes: number;
  uploadSessionTtlHours: number;
  cookieSecure: boolean;
}

export class ConfigError extends Error {
  readonly variable: string;

  constructor(variable: string, requirement: string) {
    super(`配置项 ${variable} ${requirement}`);
    this.name = "ConfigError";
    this.variable = variable;
  }
}

function rawValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) {
    return undefined;
  }
  // 可选配置显式留空视同未设置，使用默认值；DB_PASSWORD 单独严格校验。
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function readString(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  return rawValue(env, name) ?? fallback;
}

function readBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const text = rawValue(env, name);
  if (text === undefined) {
    return fallback;
  }
  const normalized = text.toLowerCase();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  throw new ConfigError(name, "必须是 true 或 false");
}

function readInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const text = rawValue(env, name);
  if (text === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(text)) {
    throw new ConfigError(name, `必须是 ${min}–${max} 之间的整数`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(name, `必须是 ${min}–${max} 之间的整数`);
  }
  return value;
}

function readDatabaseName(env: NodeJS.ProcessEnv): string {
  // 库名是必填的连接标识：未设置用默认值，但显式留空视为非法而不是悄悄回退。
  const value = env.DB_NAME === undefined ? CONFIG_DEFAULTS.DB_NAME : env.DB_NAME.trim();
  if (!/^[A-Za-z0-9_]{1,64}$/.test(value)) {
    throw new ConfigError("DB_NAME", "只能包含字母、数字和下划线，长度为 1–64");
  }
  return value;
}

function readHost(env: NodeJS.ProcessEnv, name: "HOST" | "DB_HOST", fallback: string): string {
  const value = readString(env, name, fallback);
  const ipv6 = value.includes(":") && isIP(value) === 6;
  if (!ipv6 && !/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new ConfigError(name, "必须是主机名或 IP 地址（不能包含端口、协议或空白）");
  }
  return value;
}

function readDatabaseUser(env: NodeJS.ProcessEnv): string {
  const value = readString(env, "DB_USER", CONFIG_DEFAULTS.DB_USER);
  if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ConfigError("DB_USER", "长度不能超过 128，且不能包含控制字符");
  }
  return value;
}

function readDatabasePassword(env: NodeJS.ProcessEnv): string {
  const value = env.DB_PASSWORD;
  if (value === undefined || value.trim().length === 0) {
    throw new ConfigError("DB_PASSWORD", "缺失或为空，请在 .env 中填写数据库密码");
  }
  return value;
}

function readDataDir(env: NodeJS.ProcessEnv): string {
  const value = rawValue(env, "DATA_DIR") ?? CONFIG_DEFAULTS.DATA_DIR;
  if (value.includes("\u0000")) {
    throw new ConfigError("DATA_DIR", "不能包含空字符");
  }
  const resolved = path.resolve(PROJECT_ROOT, value);
  const comparable = (entry: string): string => {
    const absolute = path.resolve(entry);
    return process.platform === "win32" ? absolute.toLowerCase() : absolute;
  };
  const isWithin = (candidate: string, parent: string): boolean => {
    const normalizedCandidate = comparable(candidate);
    const normalizedParent = comparable(parent);
    const prefix = normalizedParent.endsWith(path.sep) ? normalizedParent : `${normalizedParent}${path.sep}`;
    return normalizedCandidate === normalizedParent || normalizedCandidate.startsWith(prefix);
  };
  // data 目录不得进入静态目录 web/（尤其 web/dist）或任何源码/测试目录；
  // 允许项目根下的 ./data，但根目录本身不能被当作数据目录。
  const forbiddenTree = [SERVER_ROOT, path.join(PROJECT_ROOT, "web"), path.join(PROJECT_ROOT, "tests")];
  if (comparable(resolved) === comparable(PROJECT_ROOT) || forbiddenTree.some((root) => isWithin(resolved, root))) {
    throw new ConfigError("DATA_DIR", "不能指向项目根目录、server、web、tests 或其子目录，请使用独立的数据目录");
  }
  return resolved;
}

/**
 * 纯解析函数：不读取 .env，不修改传入对象。用于把已加载的环境变量转换为受校验的配置。
 * 任何错误消息都只指出变量名与规则，不回显任何原始值（尤其不会回显 DB_PASSWORD）。
 */
export function parseConfig(env: NodeJS.ProcessEnv): AppConfig {
  const host = readHost(env, "HOST", CONFIG_DEFAULTS.HOST);
  const dbHost = readHost(env, "DB_HOST", CONFIG_DEFAULTS.DB_HOST);

  return {
    host,
    port: readInteger(
      env,
      "PORT",
      CONFIG_DEFAULTS.PORT,
      CONFIG_LIMITS.PORT_MIN,
      CONFIG_LIMITS.PORT_MAX,
    ),
    db: {
      host: dbHost,
      port: readInteger(
        env,
        "DB_PORT",
        CONFIG_DEFAULTS.DB_PORT,
        CONFIG_LIMITS.PORT_MIN,
        CONFIG_LIMITS.PORT_MAX,
      ),
      name: readDatabaseName(env),
      user: readDatabaseUser(env),
      password: readDatabasePassword(env),
      ssl: readBoolean(env, "DB_SSL", CONFIG_DEFAULTS.DB_SSL),
      connectionLimit: readInteger(
        env,
        "DB_CONNECTION_LIMIT",
        CONFIG_DEFAULTS.DB_CONNECTION_LIMIT,
        CONFIG_LIMITS.DB_CONNECTION_LIMIT_MIN,
        CONFIG_LIMITS.DB_CONNECTION_LIMIT_MAX,
      ),
    },
    dataDir: readDataDir(env),
    maxUploadBytes: readInteger(
      env,
      "MAX_UPLOAD_BYTES",
      CONFIG_DEFAULTS.MAX_UPLOAD_BYTES,
      CONFIG_LIMITS.MAX_UPLOAD_BYTES_MIN,
      CONFIG_LIMITS.MAX_UPLOAD_BYTES_MAX,
    ),
    chunkSizeBytes: readInteger(
      env,
      "CHUNK_SIZE_BYTES",
      CONFIG_DEFAULTS.CHUNK_SIZE_BYTES,
      CONFIG_LIMITS.CHUNK_SIZE_BYTES_MIN,
      CONFIG_LIMITS.CHUNK_SIZE_BYTES_MAX,
    ),
    uploadSessionTtlHours: readInteger(
      env,
      "UPLOAD_SESSION_TTL_HOURS",
      CONFIG_DEFAULTS.UPLOAD_SESSION_TTL_HOURS,
      CONFIG_LIMITS.UPLOAD_SESSION_TTL_HOURS_MIN,
      CONFIG_LIMITS.UPLOAD_SESSION_TTL_HOURS_MAX,
    ),
    cookieSecure: readBoolean(env, "COOKIE_SECURE", CONFIG_DEFAULTS.COOKIE_SECURE),
  };
}

export interface LoadConfigOptions {
  /** 要解析的环境对象；默认 process.env。传入自定义对象时不会写入真实 process.env。 */
  env?: NodeJS.ProcessEnv;
  /** 指定 .env 路径；传 false 可跳过文件加载（纯环境变量场景）。 */
  envFile?: string | false;
}

/**
 * 加载 .env（默认项目根目录，已有的环境变量优先）并校验配置。
 * dotenv 的解析错误与读取错误合并为 ConfigError，不打印文件内容或密码。
 */
export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const env = options.env ?? process.env;
  if (options.envFile !== false) {
    const result = dotenv.config({
      path: options.envFile ?? DEFAULT_ENV_FILE,
      processEnv: env,
      override: false,
      quiet: true,
    });
    if (result.error) {
      const code = (result.error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw new ConfigError("ENV_FILE", "无法读取，请检查 .env 文件权限与编码");
      }
    }
  }
  return parseConfig(env);
}
