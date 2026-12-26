import { pathToFileURL } from "node:url";
import { ConfigError, loadConfig } from "../config.js";
import { describeDatabaseError } from "./errors.js";
import { MigrationError, migrateDatabase } from "./migrate.js";
import { createDatabasePool } from "./pool.js";
import type { Pool } from "mysql2/promise";

/** `npm run db:migrate` 的实现：不打印密码、不打印 SQL/堆栈，失败返回非零。 */
export async function runMigrateCli(): Promise<number> {
  let pool: Pool | undefined;
  try {
    const config = loadConfig();
    pool = createDatabasePool(config.db);
    const result = await migrateDatabase(pool);
    console.log(
      `数据库迁移完成：本次应用 ${result.appliedVersions.length} 个，跳过 ${result.skippedVersions.length} 个，当前版本 ${result.currentVersion}。`,
    );
    return 0;
  } catch (error) {
    const message =
      error instanceof MigrationError || error instanceof ConfigError
        ? error.message
        : describeDatabaseError(error);
    console.error(`数据库迁移失败：${message}`);
    return 1;
  } finally {
    if (pool) {
      try {
        await pool.end();
      } catch {
        // 关闭失败不覆盖原始退出结果。
      }
    }
  }
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
  void runMigrateCli().then((code) => {
    process.exitCode = code;
  });
}
