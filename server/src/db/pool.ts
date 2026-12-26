import {
  createPool,
  type Pool,
  type PoolOptions,
} from "mysql2/promise";
import type { DatabaseConfig } from "../config.js";

const UTC_SESSION_SQL = "SET time_zone = '+00:00'";
const LOOPBACK_DATABASE_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * MySQL 8 默认使用 caching_sha2_password。非 TLS 连接在认证缓存为空（例如 MySQL 刚重启）时
 * 需要向服务器读取 RSA 公钥；mysql2 默认禁止该行为。只对本机回环连接开放，避免在不可信
 * 网络上明文取公钥；远程明文连接必须由部署者显式启用 DB_SSL=true。
 */
function isLoopbackDatabaseHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_DATABASE_HOSTS.has(normalized);
}

/**
 * 所有业务与测试连接池的唯一入口。
 * 说明：不开启 multipleStatements；所有业务 SQL 使用 `?` 参数占位符 + execute()。
 */
export function buildPoolOptions(db: DatabaseConfig): PoolOptions {
  return {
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
    allowPublicKeyRetrieval: !db.ssl && isLoopbackDatabaseHost(db.host),
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
  };
}

export function createDatabasePool(db: DatabaseConfig): Pool {
  const pool = createPool(buildPoolOptions(db));
  // mysql2 的 timezone: 'Z' 负责 JS Date 解析/序列化；这里再把 MySQL session 时区固定为 UTC，
  // 保证 CURRENT_TIMESTAMP / NOW(3) / UTC 比较不会受本机时区影响。SET 命令会先于业务查询排队。
  // 注意：promise 包装的 Pool 发出的 connection 事件给的是 core（回调式）连接，
  // 因此使用底层 pool 并用回调排队，确保 SET time_zone 先于业务查询在同一连接执行。
  pool.pool.on("connection", (connection) => {
    connection.query(UTC_SESSION_SQL, (error) => {
      // 无法建立 UTC 会话的连接不能交给业务查询。
      if (error) connection.destroy();
    });
  });
  return pool;
}
