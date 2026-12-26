import {
  createPool,
  type Pool,
  type PoolOptions,
} from "mysql2/promise";
import type { DatabaseConfig } from "../config.js";

const UTC_SESSION_SQL = "SET time_zone = '+00:00'";

/**
 * 所有业务与测试连接池的唯一入口。
 * 说明：不开启 multipleStatements；所有业务 SQL 使用 `?` 参数占位符 + execute()。
 */
function buildPoolOptions(db: DatabaseConfig): PoolOptions {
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
