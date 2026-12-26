import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { loadConfig, type AppConfig } from "../../src/config.js";

/** 测试只允许使用以 _test 结尾的独立库，绝不触碰真实资料库。 */
export const TEST_DATABASE_NAME = process.env.MEDIALATTICE_TEST_DB_NAME ?? "medialattice_test";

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

export async function createTestConfig(): Promise<AppConfig> {
  if (!/_test$/i.test(TEST_DATABASE_NAME)) {
    throw new Error("测试数据库名必须以 _test 结尾");
  }
  const base = loadConfig();
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "medialattice-test-"));
  return {
    ...base,
    db: { ...base.db, name: TEST_DATABASE_NAME },
    dataDir,
  };
}

export async function cleanupTestConfig(config: AppConfig): Promise<void> {
  const tempRoot = path.resolve(os.tmpdir());
  const target = path.resolve(config.dataDir);
  if (!target.startsWith(tempRoot + path.sep) || !path.basename(target).startsWith("medialattice-test-")) {
    throw new Error("拒绝清理非测试临时目录");
  }
  await rm(target, { recursive: true, force: true });
}

/** 清空测试库（包括 schema_migrations），让每个测试从空库开始。 */
export async function resetTestDatabase(pool: Pool): Promise<void> {
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT DATABASE() AS name");
    const name = String(rows[0]?.name ?? "");
    if (!/_test$/i.test(name)) {
      throw new Error(`拒绝清理非测试数据库：${name}`);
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
