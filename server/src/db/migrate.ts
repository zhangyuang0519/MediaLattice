import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../sql/", import.meta.url));

/** 初始迁移必须提供的业务表；启动检查会确认它们真实存在，而不只看迁移记录。 */
export const REQUIRED_SCHEMA_TABLES = [
  "admins",
  "sessions",
  "folders",
  "files",
  "tags",
  "file_tags",
  "upload_sessions",
  "upload_parts",
] as const;

export interface MigrationFile {
  version: number;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
}

export interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

export interface MigrationResult {
  appliedVersions: number[];
  skippedVersions: number[];
  currentVersion: number;
}

export interface MigrationStatus {
  currentVersion: number;
  latestVersion: number;
  pending: number[];
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

const MIGRATION_FILE_PATTERN = /^(\d+)_([a-z0-9][a-z0-9_-]*)\.sql$/i;

/**
 * 把迁移 SQL 拆成单条语句，让业务连接池保持 multipleStatements=false。
 * 支持单/双引号、反引号、-- / # 行注释与块注释中的分号；不支持 DELIMITER 指令（迁移文件不使用存储过程）。
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let state: "normal" | "single" | "double" | "backtick" | "line-comment" | "block-comment" = "normal";

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i] ?? "";
    const next = sql[i + 1] ?? "";

    if (state === "line-comment") {
      current += ch;
      if (ch === "\n") state = "normal";
      continue;
    }
    if (state === "block-comment") {
      current += ch;
      if (ch === "*" && next === "/") {
        current += next;
        i += 1;
        state = "normal";
      }
      continue;
    }
    if (state === "single" || state === "double" || state === "backtick") {
      current += ch;
      const quote = state === "single" ? "'" : state === "double" ? '"' : "`";
      if (ch === "\\" && state !== "backtick" && i + 1 < sql.length) {
        current += sql[i + 1] ?? "";
        i += 1;
        continue;
      }
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          current += sql[i + 1] ?? "";
          i += 1;
          continue;
        }
        state = "normal";
      }
      continue;
    }

    if (ch === "'") {
      state = "single";
      current += ch;
    } else if (ch === '"') {
      state = "double";
      current += ch;
    } else if (ch === "`") {
      state = "backtick";
      current += ch;
    } else if (ch === "#" || (ch === "-" && next === "-")) {
      state = "line-comment";
      current += ch;
    } else if (ch === "/" && next === "*") {
      state = "block-comment";
      current += ch;
    } else if (ch === ";") {
      const statement = current.trim();
      if (statement.length > 0) statements.push(statement);
      current = "";
    } else {
      current += ch;
    }
  }

  if (state === "single" || state === "double" || state === "backtick" || state === "block-comment") {
    throw new MigrationError("迁移 SQL 中存在未闭合的引号或块注释");
  }
  const tail = current.trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

export async function loadMigrations(directory: string = DEFAULT_MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: MigrationFile[] = [];
  const versions = new Set<number>();

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = MIGRATION_FILE_PATTERN.exec(entry.name);
    if (!match) continue;
    const version = Number(match[1]);
    const name = match[2] ?? "";
    if (!Number.isSafeInteger(version) || version < 1 || version > 4_294_967_295) {
      throw new MigrationError(`迁移文件名中的版本号非法：${entry.name}`);
    }
    if (versions.has(version)) {
      throw new MigrationError(`存在重复的迁移版本：${version}`);
    }
    versions.add(version);
    // 统一换行后再算校验值：Windows 换行转换不应被误判成“已应用迁移被修改”。
    const raw = await readFile(path.join(directory, entry.name), "utf8");
    const sql = raw.replace(/\r\n/g, "\n");
    if (sql.trim().length === 0) throw new MigrationError(`迁移文件为空：${entry.name}`);
    files.push({
      version,
      name,
      filename: entry.name,
      sql,
      checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
    });
  }

  files.sort((a, b) => a.version - b.version);
  if (files.length === 0) throw new MigrationError("没有找到任何版本化迁移文件（server/sql/*.sql）");
  return files;
}

async function schemaMigrationsTableExists(connection: PoolConnection): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'schema_migrations'",
  );
  return Number(rows[0]?.count ?? 0) > 0;
}

async function ensureSchemaMigrationsTable(connection: PoolConnection): Promise<void> {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INT UNSIGNED NOT NULL,
      name VARCHAR(255) NOT NULL,
      checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (version)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `);
}

async function readAppliedMigrations(connection: PoolConnection): Promise<AppliedMigration[]> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT version, name, checksum FROM schema_migrations ORDER BY version ASC",
  );
  return rows.map((row) => ({
    version: Number(row.version),
    name: String(row.name),
    checksum: String(row.checksum),
  }));
}

/** 校验已应用记录与磁盘文件一致，返回仍需应用的迁移。 */
function planMigrations(
  files: MigrationFile[],
  applied: AppliedMigration[],
): MigrationFile[] {
  const byVersion = new Map(files.map((file) => [file.version, file]));
  const appliedVersions = new Set<number>();
  for (const record of applied) {
    appliedVersions.add(record.version);
    const file = byVersion.get(record.version);
    if (!file) {
      throw new MigrationError(
        `数据库包含当前代码不认识的迁移版本 ${record.version}（${record.name}）；请确认代码与数据库版本匹配`,
      );
    }
    if (file.name !== record.name) {
      throw new MigrationError(`数据库迁移 ${record.version} 的名称与磁盘文件不一致；请勿修改已应用的迁移`);
    }
    if (file.checksum !== record.checksum) {
      throw new MigrationError(
        `数据库迁移 ${record.version} 的校验值与磁盘文件不一致；请新增迁移，不要修改已应用的迁移文件`,
      );
    }
  }
  return files.filter((file) => !appliedVersions.has(file.version));
}

/**
 * 应用尚未执行的迁移。迁移文件必须幂等；并发迁移由 MySQL GET_LOCK 串行化。
 * 迁移 SQL 通过拆句后逐条执行，因此可由关闭 multipleStatements 的连接池执行。
 */
export async function migrateDatabase(
  pool: Pool,
  directory: string = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationResult> {
  const files = await loadMigrations(directory);
  const connection = await pool.getConnection();
  let locked = false;
  let lockName = "";
  let releaseConnection = true;

  try {
    const [dbRows] = await connection.query<RowDataPacket[]>("SELECT DATABASE() AS dbName");
    const dbName = String(dbRows[0]?.dbName ?? "");
    if (!dbName) throw new MigrationError("当前数据库连接没有选择数据库");
    lockName = `ml_migrate_${createHash("sha256").update(dbName, "utf8").digest("hex").slice(0, 40)}`;
    const [lockRows] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK(?, 30) AS acquired", [lockName]);
    if (Number(lockRows[0]?.acquired) !== 1) {
      throw new MigrationError("无法获取数据库迁移锁，请确认没有另一个迁移正在运行");
    }
    locked = true;

    await ensureSchemaMigrationsTable(connection);
    const applied = await readAppliedMigrations(connection);
    const due = planMigrations(files, applied);
    const appliedVersions: number[] = [];

    for (const migration of due) {
      const statements = splitSqlStatements(migration.sql);
      for (const statement of statements) {
        await connection.query(statement);
      }
      await connection.query(
        "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))",
        [migration.version, migration.name, migration.checksum],
      );
      appliedVersions.push(migration.version);
    }

    const appliedVersionSet = new Set(applied.map((record) => record.version));
    return {
      appliedVersions,
      skippedVersions: files
        .filter((file) => appliedVersionSet.has(file.version))
        .map((file) => file.version),
      currentVersion: files[files.length - 1]?.version ?? 0,
    };
  } finally {
    if (locked) {
      try {
        await connection.query("SELECT RELEASE_LOCK(?) AS released", [lockName]);
      } catch {
        // 无法正常释放命名锁时销毁连接，避免把持锁的连接留在池里。
        connection.destroy();
        releaseConnection = false;
      }
    }
    if (releaseConnection) connection.release();
  }
}

/** 只读检查迁移记录，不修改数据库。 */
export async function checkMigrations(
  pool: Pool,
  directory: string = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationStatus> {
  const files = await loadMigrations(directory);
  const connection = await pool.getConnection();
  try {
    const applied = (await schemaMigrationsTableExists(connection))
      ? await readAppliedMigrations(connection)
      : [];
    const pending = planMigrations(files, applied).map((file) => file.version);
    return {
      currentVersion: applied[applied.length - 1]?.version ?? 0,
      latestVersion: files[files.length - 1]?.version ?? 0,
      pending,
    };
  } finally {
    connection.release();
  }
}

/**
 * 启动前门禁：迁移记录完整、校验值匹配，且初始迁移的关键业务表全部存在。
 * 缺迁移时只提示执行 db:migrate，不会在服务监听过程中偷偷改 schema。
 */
export async function assertMigrationsCurrent(
  pool: Pool,
  directory: string = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationStatus> {
  const status = await checkMigrations(pool, directory);
  if (status.pending.length > 0) {
    throw new MigrationError(
      `数据库迁移不完整（缺少版本 ${status.pending.join("、")}）；请先运行 npm run db:migrate 再启动服务`,
    );
  }
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT table_name AS tableName FROM information_schema.tables WHERE table_schema = DATABASE()",
    );
    const present = new Set(rows.map((row) => String(row.tableName).toLowerCase()));
    const missing = REQUIRED_SCHEMA_TABLES.filter((table) => !present.has(table));
    if (missing.length > 0) {
      throw new MigrationError(
        `数据库结构不完整（缺少表 ${missing.join("、")}）；请运行 npm run db:migrate 修复后再启动服务`,
      );
    }
  } finally {
    connection.release();
  }
  return status;
}
