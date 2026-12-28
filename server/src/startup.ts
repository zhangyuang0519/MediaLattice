import type { Server } from "node:http";
import type { Pool } from "mysql2/promise";
import type { AppConfig, DatabaseConfig } from "./config.js";
import { describeDatabaseError } from "./db/errors.js";
import { assertMigrationsCurrent, MigrationError } from "./db/migrate.js";
import { createDatabasePool } from "./db/pool.js";
import { describeListenFailure, startHttpServer } from "./http-server.js";
import {
  DataDirectoryError,
  describeDataDirectoryError,
  prepareDataDirectories,
} from "./storage/directories.js";
import { cleanupOrphanChunkDirectories } from "./storage/chunk-cleanup.js";

export type StartupStage = "directories" | "database" | "migrations" | "listen";

/** 启动失败时携带阶段与安全中文说明；原始错误只留在 cause 中供诊断，不直接输出。 */
export class StartupError extends Error {
  readonly stage: StartupStage;

  constructor(stage: StartupStage, message: string, options: { cause?: unknown } = {}) {
    super(message);
    this.name = "StartupError";
    this.stage = stage;
    this.cause = options.cause;
  }
}

export interface RunningApplication {
  server: Server;
  pool: Pool;
}

export interface StartApplicationOptions {
  prepareDataDirectories?: (dataDir: string) => Promise<void>;
  createPool?: (db: DatabaseConfig) => Pool;
  verifyMigrations?: (pool: Pool) => Promise<unknown>;
  cleanupOrphanChunks?: (pool: Pool, dataDir: string) => Promise<unknown>;
  startHttpServer?: (config: AppConfig, pool: Pool) => Promise<Server>;
}

async function closePoolQuietly(pool: Pool): Promise<void> {
  try {
    await pool.end();
  } catch {
    // 已失败的启动流程不再覆盖原始错误；关闭失败的连接由进程退出回收。
  }
}

async function openDatabase(
  config: AppConfig,
  createPool: (db: DatabaseConfig) => Pool,
  verifyMigrations: (pool: Pool) => Promise<unknown>,
): Promise<Pool> {
  let pool: Pool | undefined;
  try {
    pool = createPool(config.db);
    await verifyMigrations(pool);
    return pool;
  } catch (error) {
    if (pool) await closePoolQuietly(pool);
    if (error instanceof StartupError) throw error;
    if (error instanceof MigrationError) {
      throw new StartupError("migrations", error.message, { cause: error });
    }
    throw new StartupError("database", describeDatabaseError(error), { cause: error });
  }
}

/**
 * BASE-09 的启动顺序：创建并检查 DATA_DIR 子目录 → 连接 MySQL 并验证迁移完整 → 才开始监听。
 * 任一步失败都抛出带安全中文信息的 StartupError；数据库连接和端口监听不会在失败时残留。
 */
export async function startApplication(
  config: AppConfig,
  options: StartApplicationOptions = {},
): Promise<RunningApplication> {
  const prepare = options.prepareDataDirectories ?? prepareDataDirectories;
  const createPool = options.createPool ?? createDatabasePool;
  const verifyMigrations = options.verifyMigrations ?? assertMigrationsCurrent;
  const cleanupOrphanChunks =
    options.cleanupOrphanChunks ?? cleanupOrphanChunkDirectories;
  const listen = options.startHttpServer ?? startHttpServer;

  try {
    await prepare(config.dataDir);
  } catch (error) {
    if (error instanceof StartupError) throw error;
    const message =
      error instanceof DataDirectoryError ? error.message : describeDataDirectoryError(error);
    throw new StartupError("directories", message, { cause: error });
  }

  const pool = await openDatabase(config, createPool, verifyMigrations);

  try {
    await cleanupOrphanChunks(pool, config.dataDir);
  } catch {
    process.stderr.write("启动时分块孤儿目录清理失败，将留待下次启动重试。\n");
  }

  try {
    const server = await listen(config, pool);
    return { server, pool };
  } catch (error) {
    await closePoolQuietly(pool);
    throw new StartupError("listen", describeListenFailure(error), { cause: error });
  }
}
