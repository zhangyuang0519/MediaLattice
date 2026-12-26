import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { AppConfig } from "../src/config.js";
import { databaseErrorCode, describeDatabaseError } from "../src/db/errors.js";
import {
  assertMigrationsCurrent,
  checkMigrations,
  loadMigrations,
  migrateDatabase,
  MigrationError,
  REQUIRED_SCHEMA_TABLES,
  splitSqlStatements,
} from "../src/db/migrate.js";
import { buildPoolOptions, createDatabasePool } from "../src/db/pool.js";
import { withTransaction } from "../src/db/transaction.js";
import {
  cleanupTestConfig,
  createTestConfig,
  resetTestDatabase,
} from "./helpers/test-db.js";

const CHECKSUM = "a".repeat(64);

let config: AppConfig;
let pool: Pool;

before(async () => {
  config = await createTestConfig();
  pool = createDatabasePool(config.db);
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

async function insertAdmin(
  role: "root" | "subadmin",
  username: string,
  displayName: string,
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    "INSERT INTO admins (username, display_name, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
    [username, displayName, "$scrypt$test-only-placeholder", role],
  );
  return result.insertId;
}

async function insertFolder(name: string, createdBy: number | null): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    "INSERT INTO folders (name, created_by) VALUES (?, ?)",
    [name, createdBy],
  );
  return result.insertId;
}

interface FileInput {
  folderId?: number | null;
  uploaderId?: number | null;
  uploaderName?: string;
  storageKey?: string;
  title?: string;
  originalName?: string;
  checksum?: string;
  size?: number;
}

async function insertFile(adminId: number, input: FileInput = {}): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO files
       (title, description, original_name, storage_key, size, mime_type, checksum_sha256,
        system_type, folder_id, uploader_id, uploader_name, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [
      input.title ?? "测试文件",
      "测试描述",
      input.originalName ?? "原始 文件.txt",
      input.storageKey ?? randomBytes(16).toString("hex"),
      input.size ?? 12,
      "text/plain",
      input.checksum ?? CHECKSUM,
      "text",
      input.folderId ?? null,
      input.uploaderId ?? adminId,
      input.uploaderName ?? "测试上传者",
    ],
  );
  return result.insertId;
}

async function insertPending(
  adminId: number,
  fingerprint: string,
  options: { sessionId?: string; archiveFolderId?: number | null } = {},
): Promise<string> {
  const sessionId = options.sessionId ?? randomUUID();
  await pool.execute(
    `INSERT INTO upload_sessions
       (id, admin_id, fingerprint, original_name, mime_type, declared_size, chunk_size,
        total_chunks, status, expires_at, archive_folder_id)
     VALUES (?, ?, ?, '大 文件.bin', 'application/octet-stream', 10, 4, 3, 'pending',
             DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY), ?)`,
    [sessionId, adminId, fingerprint, options.archiveFolderId ?? null],
  );
  return sessionId;
}

async function insertPart(
  uploadId: string,
  index: number,
  size = 4,
  sha256 = CHECKSUM,
): Promise<void> {
  await pool.execute(
    `INSERT INTO upload_parts (upload_id, part_index, size, sha256, received_at)
     VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [uploadId, index, size, sha256],
  );
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(sql, params);
  return Number(rows[0]?.total ?? 0);
}

test("migrateDatabase applies the initial migration once and records version, name, checksum and UTC time", async () => {
  await resetTestDatabase(pool);

  const first = await migrateDatabase(pool);
  assert.deepEqual(first.appliedVersions, [1]);
  assert.deepEqual(first.skippedVersions, []);
  assert.equal(first.currentVersion, 1);

  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version",
  );
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0]?.version), 1);
  assert.equal(rows[0]?.name, "initial_schema");
  assert.match(String(rows[0]?.checksum), /^[0-9a-f]{64}$/);
  assert.ok(Number.isFinite(new Date(rows[0]?.applied_at).getTime()));
  assert.ok(Math.abs(new Date(rows[0]?.applied_at).getTime() - Date.now()) < 60_000);

  for (const table of REQUIRED_SCHEMA_TABLES) {
    const [tableRows] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
      [table],
    );
    assert.equal(Number(tableRows[0]?.total), 1, `缺少表 ${table}`);
  }

  const again = await migrateDatabase(pool);
  assert.deepEqual(again.appliedVersions, []);
  assert.deepEqual(again.skippedVersions, [1]);
  assert.equal(again.currentVersion, 1);
  assert.equal(await count("SELECT COUNT(*) AS total FROM schema_migrations"), 1);
});

test("initial migration SQL itself is repeatable", async () => {
  const [migration] = await loadMigrations();
  assert.ok(migration);
  const statements = splitSqlStatements(migration.sql);
  assert.ok(statements.length >= 8);
  const connection = await pool.getConnection();
  try {
    for (const statement of statements) await connection.query(statement);
    for (const statement of statements) await connection.query(statement);
  } finally {
    connection.release();
  }
  assert.equal(await count("SELECT COUNT(*) AS total FROM schema_migrations"), 1);
});

test("splitSqlStatements keeps semicolons inside quotes and comments", () => {
  const statements = splitSqlStatements(
    "-- 行注释; 不拆\nSELECT ';' AS a; /* 块;注释 */ SELECT \"x;y\", `a;b`; SELECT 'it''s;ok'; SELECT 'back\\\\slash;' -- tail; \nSELECT 3",
  );
  assert.deepEqual(statements, [
    "-- 行注释; 不拆\nSELECT ';' AS a",
    "/* 块;注释 */ SELECT \"x;y\", `a;b`",
    "SELECT 'it''s;ok'",
    "SELECT 'back\\\\slash;' -- tail; \nSELECT 3",
  ]);
  assert.throws(() => splitSqlStatements("SELECT 'unclosed"), MigrationError);
  assert.throws(() => splitSqlStatements("SELECT 'unclosed; -- comment"), MigrationError);
  assert.throws(() => splitSqlStatements("SELECT 1 /* unclosed"), MigrationError);
  assert.deepEqual(splitSqlStatements(" ; ; -- only comment\n"), ["-- only comment"]);
});

test("checkMigrations and assertMigrationsCurrent reject missing, tampered and unknown migrations", async () => {
  const ok = await checkMigrations(pool);
  assert.deepEqual(ok, { currentVersion: 1, latestVersion: 1, pending: [] });
  await assertMigrationsCurrent(pool);

  await resetTestDatabase(pool);
  assert.deepEqual(await checkMigrations(pool), { currentVersion: 0, latestVersion: 1, pending: [1] });
  await assert.rejects(assertMigrationsCurrent(pool), /数据库迁移不完整/);

  await migrateDatabase(pool);
  await pool.execute("UPDATE schema_migrations SET checksum = ? WHERE version = 1", ["0".repeat(64)]);
  await assert.rejects(checkMigrations(pool), /校验值与磁盘文件不一致/);
  await assert.rejects(assertMigrationsCurrent(pool), /校验值与磁盘文件不一致/);

  await resetTestDatabase(pool);
  await migrateDatabase(pool);
  await pool.execute(
    "INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (99, 'future_change', ?, UTC_TIMESTAMP(3))",
    [CHECKSUM],
  );
  await assert.rejects(checkMigrations(pool), /不认识的迁移版本 99/);
  await assert.rejects(assertMigrationsCurrent(pool), /不认识的迁移版本 99/);
});

test("assertMigrationsCurrent rejects a recorded migration whose required table is missing", async () => {
  await pool.query("DROP TABLE upload_parts");
  await assert.rejects(assertMigrationsCurrent(pool), /数据库结构不完整（缺少表 upload_parts）/);
  // 迁移器不会偷偷改 schema；人工移除有问题的迁移记录后，可重复执行的 SQL 能重新建表修复。
  await pool.execute("DELETE FROM schema_migrations WHERE version = 1");
  const repaired = await migrateDatabase(pool);
  assert.deepEqual(repaired.appliedVersions, [1]);
  await assertMigrationsCurrent(pool);
});

test("pool connections use UTC session time, accept parameters and reject multiple statements", async () => {
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.query<RowDataPacket[]>(
      "SELECT @@session.time_zone AS tz, @@session.autocommit AS autocommit, UTC_TIMESTAMP(3) AS utc_now, NOW(3) AS local_now",
    );
    assert.equal(rows[0]?.tz, "+00:00");
    assert.equal(Number(rows[0]?.autocommit), 1);
    assert.equal(
      new Date(rows[0]?.local_now).getTime(),
      new Date(rows[0]?.utc_now).getTime(),
    );

    const [params] = await connection.execute<RowDataPacket[]>("SELECT ? AS value", ["你好"]);
    assert.equal(params[0]?.value, "你好");

    await assert.rejects(
      connection.query("SELECT 1 AS a; SELECT 2 AS b"),
      (error: unknown) => databaseErrorCode(error) === "ER_PARSE_ERROR",
    );
    const [afterError] = await connection.query<RowDataPacket[]>("SELECT 1 AS ok");
    assert.equal(Number(afterError[0]?.ok), 1);
  } finally {
    connection.release();
  }
});

test("pool permits RSA public key retrieval only for local non-TLS MySQL", () => {
  for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "::ffff:127.0.0.1"]) {
    const local = buildPoolOptions({ ...config.db, host, ssl: false });
    assert.equal(local.allowPublicKeyRetrieval, true, `${host} 应允许本机公钥读取`);
    assert.equal(local.ssl, undefined);
  }
  for (const host of ["db.example.com", "10.0.0.5", "127.0.0.1.evil.example", "localhost.evil"]) {
    assert.equal(
      buildPoolOptions({ ...config.db, host, ssl: false }).allowPublicKeyRetrieval,
      false,
      `${host} 不是回环地址，不得明文读取公钥`,
    );
  }
  const encrypted = buildPoolOptions({ ...config.db, host: "db.example.com", ssl: true });
  assert.equal(encrypted.allowPublicKeyRetrieval, false);
  assert.ok(encrypted.ssl);
  assert.equal(encrypted.multipleStatements, false);
  assert.equal(encrypted.timezone, "Z");
});

test("withTransaction commits on success and rolls back on failure", async () => {
  await assert.rejects(
    withTransaction(pool, async (connection) => {
      await connection.execute(
        "INSERT INTO admins (username, display_name, password_hash, role) VALUES ('rolled_back', '回滚', 'hash', 'subadmin')",
      );
      throw new Error("expected failure");
    }),
    /expected failure/,
  );
  assert.equal(await count("SELECT COUNT(*) AS total FROM admins"), 0);

  const insertedId = await withTransaction(pool, async (connection) => {
    const [result] = await connection.execute<ResultSetHeader>(
      "INSERT INTO admins (username, display_name, password_hash, role) VALUES ('committed', '已提交', 'hash', 'subadmin')",
    );
    return result.insertId;
  });
  assert.ok(insertedId > 0);
  assert.equal(await count("SELECT COUNT(*) AS total FROM admins WHERE username = 'committed'"), 1);
});

test("admins enforce unique usernames and a single, name-checked root", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  assert.ok(rootId > 0);
  await assert.rejects(
    insertAdmin("root", "root", "重复 root"),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );
  await assert.rejects(
    insertAdmin("subadmin", "root", "Duplicate username"),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );
  await assert.rejects(
    insertAdmin("root", "not_root", "第二 root"),
    (error: unknown) =>
      databaseErrorCode(error) === "ER_CHECK_CONSTRAINT_VIOLATED" ||
      /chk_admins_root_username|Check constraint/.test(String((error as Error).message)),
  );
  await assert.rejects(
    pool.execute(
      "INSERT INTO admins (username, display_name, password_hash, role) VALUES ('', '空用户名', 'hash', 'subadmin')",
    ),
    (error: unknown) => /Check constraint|chk_admins_username/.test(String((error as Error).message)),
  );
  await assert.rejects(
    pool.execute(
      "INSERT INTO admins (username, display_name, password_hash, role, is_active) VALUES ('inactive', '停用', 'hash', 'subadmin', 2)",
    ),
    (error: unknown) => /Check constraint|chk_admins_is_active/.test(String((error as Error).message)),
  );

  await pool.execute("DELETE FROM admins WHERE id = ?", [rootId]);
  await assert.rejects(
    insertAdmin("root", "root_again", "错名 root"),
    (error: unknown) => /Check constraint|chk_admins_root_username/.test(String((error as Error).message)),
  );
  const rootAgainId = await insertAdmin("root", "root", "唯一根");
  const otherId = await insertAdmin("subadmin", "second", "第二管理员");
  assert.ok(rootAgainId > 0 && otherId > 0);
});

test("deleting a subadmin cascades sessions and pending uploads but preserves files and folder records", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const subId = await insertAdmin("subadmin", "alice", "Alice");
  const folderId = await insertFolder("资料", subId);
  const fileId = await insertFile(subId, {
    folderId,
    uploaderName: "Alice 快照",
    title: "保留的文件",
  });
  const uploadId = await insertPending(subId, "b".repeat(64), { archiveFolderId: folderId });
  await insertPart(uploadId, 0);
  const tagId = (await pool.execute<ResultSetHeader>("INSERT INTO tags (name) VALUES ('标签')"))[0].insertId;
  await pool.execute("INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?)", [fileId, tagId]);

  const [sessionResult] = await pool.execute<ResultSetHeader>(
    `INSERT INTO sessions (admin_id, token_hash, expires_at, last_seen_at)
     VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY), UTC_TIMESTAMP(3))`,
    [subId, randomBytes(32).toString("hex")],
  );
  assert.ok(sessionResult.insertId > 0);
  await pool.execute(
    `INSERT INTO sessions (admin_id, token_hash, expires_at, last_seen_at)
     VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 DAY), UTC_TIMESTAMP(3))`,
    [rootId, randomBytes(32).toString("hex")],
  );

  await pool.execute("DELETE FROM admins WHERE id = ?", [subId]);

  assert.equal(await count("SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?", [subId]), 0);
  assert.equal(await count("SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?", [rootId]), 1);
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_sessions WHERE admin_id = ?", [subId]), 0);
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_parts WHERE upload_id = ?", [uploadId]), 0);

  const [files] = await pool.query<RowDataPacket[]>(
    "SELECT uploader_id, uploader_name, folder_id FROM files WHERE id = ?",
    [fileId],
  );
  assert.equal(files.length, 1);
  assert.equal(files[0]?.uploader_id, null);
  assert.equal(files[0]?.uploader_name, "Alice 快照");
  assert.equal(Number(files[0]?.folder_id), folderId);
  const [folders] = await pool.query<RowDataPacket[]>("SELECT created_by FROM folders WHERE id = ?", [folderId]);
  assert.equal(folders[0]?.created_by, null);
  assert.equal(await count("SELECT COUNT(*) AS total FROM tags WHERE id = ?", [tagId]), 1);
});

test("deleting a folder only detaches files and upload archive references", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const folderId = await insertFolder("待删目录", rootId);
  const fileId = await insertFile(rootId, { folderId });
  const uploadId = await insertPending(rootId, "c".repeat(64), { archiveFolderId: folderId });
  const [result] = await pool.execute<ResultSetHeader>("DELETE FROM folders WHERE id = ?", [folderId]);

  assert.equal(result.affectedRows, 1);
  assert.equal(await count("SELECT COUNT(*) AS total FROM files WHERE id = ? AND folder_id IS NULL", [fileId]), 1);
  assert.equal(
    await count("SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ? AND archive_folder_id IS NULL", [uploadId]),
    1,
  );
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ? AND status = 'pending'", [uploadId]), 1);
  assert.ok((await insertFolder("待删目录", rootId)) > 0);
});

test("file_tags cascades on file or tag deletion without deleting the other side", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const fileId = await insertFile(rootId);
  const tagA = (await pool.execute<ResultSetHeader>("INSERT INTO tags (name) VALUES ('A')"))[0].insertId;
  const tagB = (await pool.execute<ResultSetHeader>("INSERT INTO tags (name) VALUES ('B')"))[0].insertId;
  await pool.execute("INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?), (?, ?)", [fileId, tagA, fileId, tagB]);
  assert.equal(await count("SELECT COUNT(*) AS total FROM file_tags WHERE file_id = ?", [fileId]), 2);

  await pool.execute("DELETE FROM tags WHERE id = ?", [tagA]);
  assert.equal(await count("SELECT COUNT(*) AS total FROM file_tags WHERE file_id = ?", [fileId]), 1);
  assert.equal(await count("SELECT COUNT(*) AS total FROM files WHERE id = ?", [fileId]), 1);

  await pool.execute("DELETE FROM files WHERE id = ?", [fileId]);
  assert.equal(await count("SELECT COUNT(*) AS total FROM file_tags WHERE file_id = ?", [fileId]), 0);
  assert.equal(await count("SELECT COUNT(*) AS total FROM tags WHERE id = ?", [tagB]), 1);
  await assert.rejects(
    pool.execute("INSERT INTO tags (name) VALUES ('A'), ('A')"),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );
});

test("files enforce unique storage keys and basic value constraints", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const storageKey = "f".repeat(32);
  const firstId = await insertFile(rootId, { storageKey });
  assert.ok(firstId > 0);
  await assert.rejects(
    insertFile(rootId, { storageKey }),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );
  await assert.rejects(
    insertFile(rootId, { storageKey: "e".repeat(1), title: "" }),
    (error: unknown) => /Check constraint|chk_files_title/.test(String((error as Error).message)),
  );
  await assert.rejects(
    insertFile(rootId, { storageKey: "e".repeat(1), originalName: "   " }),
    /Check constraint|chk_files_original_name/,
  );
  await assert.rejects(
    insertFile(rootId, { storageKey: "e".repeat(1), checksum: "x".repeat(63) }),
    /Check constraint|chk_files_checksum/,
  );
  await assert.rejects(
    insertFile(rootId, { storageKey: "e".repeat(1), uploaderName: "   " }),
    /Check constraint|chk_files_uploader_name/,
  );
});

test("upload_sessions allow only one pending session per admin and fingerprint, but cancelled ones can be replaced", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const otherId = await insertAdmin("subadmin", "bob", "Bob");
  const fingerprint = "d".repeat(64);
  const firstId = await insertPending(rootId, fingerprint);
  await assert.rejects(
    insertPending(rootId, fingerprint),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );

  await insertPending(otherId, fingerprint);
  const secondId = await insertPending(rootId, "e".repeat(64));
  assert.notEqual(firstId, secondId);

  await pool.execute("UPDATE upload_sessions SET status = 'cancelled' WHERE id = ?", [firstId]);
  const replacementId = await insertPending(rootId, fingerprint);
  assert.notEqual(replacementId, firstId);

  await pool.execute("UPDATE upload_sessions SET status = 'expired' WHERE id = ?", [replacementId]);
  const replacement2 = await insertPending(rootId, fingerprint);
  assert.ok(replacement2.length === 36);
});

test("completed sessions require a file, link uniquely to it and cascade when the file is deleted", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  const sessionId = await insertPending(rootId, "1".repeat(64));
  await assert.rejects(
    pool.execute("UPDATE upload_sessions SET status = 'completed' WHERE id = ?", [sessionId]),
    (error: unknown) => /Check constraint|chk_upload_sessions_completed/.test(String((error as Error).message)),
  );

  const fileId = await insertFile(rootId);
  await pool.execute(
    "UPDATE upload_sessions SET status = 'completed', completed_file_id = ? WHERE id = ?",
    [fileId, sessionId],
  );
  const secondSessionId = await insertPending(rootId, "2".repeat(64));
  await assert.rejects(
    pool.execute(
      "UPDATE upload_sessions SET status = 'completed', completed_file_id = ? WHERE id = ?",
      [fileId, secondSessionId],
    ),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );

  await pool.execute("DELETE FROM files WHERE id = ?", [fileId]);
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ?", [sessionId]), 0);
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ?", [secondSessionId]), 1);
  // 文件永久删除后，已完成的会话也被级联清理；迟到的 complete 将找不到会话（接口层按契约返回 404/410）。
  const [lateComplete] = await pool.execute<ResultSetHeader>(
    "UPDATE upload_sessions SET status = 'completed', completed_file_id = ? WHERE id = ?",
    [fileId, sessionId],
  );
  assert.equal(lateComplete.affectedRows, 0);
});

test("upload_sessions enforce chunk accounting and upload_parts enforce positive size, sha length and cascades", async () => {
  const rootId = await insertAdmin("root", "root", "根管理员");
  await assert.rejects(
    pool.execute(
      `INSERT INTO upload_sessions
         (id, admin_id, fingerprint, original_name, mime_type, declared_size, chunk_size, total_chunks, expires_at)
       VALUES (?, ?, ?, 'a', 'b', 9, 4, 1, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 HOUR))`,
      [randomUUID(), rootId, "3".repeat(64)],
    ),
    (error: unknown) => /Check constraint|chk_upload_sessions_total_chunks/.test(String((error as Error).message)),
  );
  await assert.rejects(
    pool.execute(
      `INSERT INTO upload_sessions
         (id, admin_id, fingerprint, original_name, mime_type, declared_size, chunk_size, total_chunks, expires_at)
       VALUES (?, ?, ?, 'a', 'b', 0, 0, 0, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 HOUR))`,
      [randomUUID(), rootId, "4".repeat(64)],
    ),
    (error: unknown) => /Check constraint|chk_upload_sessions_chunk_size/.test(String((error as Error).message)),
  );

  const uploadId = await insertPending(rootId, "5".repeat(64));
  await insertPart(uploadId, 0, 4);
  await assert.rejects(
    insertPart(uploadId, 0, 4),
    (error: unknown) => databaseErrorCode(error) === "ER_DUP_ENTRY",
  );
  await assert.rejects(insertPart(uploadId, 1, 0), /Check constraint|chk_upload_parts_size/);
  await assert.rejects(insertPart(uploadId, 1, 4, "x".repeat(63)), /Check constraint|chk_upload_parts_sha/);
  await assert.rejects(insertPart(uploadId, -1, 4), /Out of range|Data truncated|WARN_DATA/);

  await insertPart(uploadId, 1, 4, "b".repeat(64));
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_parts WHERE upload_id = ?", [uploadId]), 2);
  await pool.execute("DELETE FROM upload_sessions WHERE id = ?", [uploadId]);
  assert.equal(await count("SELECT COUNT(*) AS total FROM upload_parts WHERE upload_id = ?", [uploadId]), 0);
});

test("all schema tables are InnoDB/utf8mb4, indexes cover the documented lookup paths and a fresh database is empty", async () => {
  const tables = [
    ...REQUIRED_SCHEMA_TABLES,
    "schema_migrations",
  ];
  const [tableRows] = await pool.query<RowDataPacket[]>(
    `SELECT table_name AS tableName, engine AS engineName, table_collation AS tableCollation
       FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_name IN (${tables.map(() => "?").join(",")})`,
    tables,
  );
  assert.equal(tableRows.length, tables.length);
  for (const row of tableRows) {
    assert.equal(String(row.engineName).toUpperCase(), "INNODB", `${row.tableName} 不是 InnoDB`);
    assert.match(String(row.tableCollation), /^utf8mb4_/, `${row.tableName} 不是 utf8mb4`);
  }
  for (const table of REQUIRED_SCHEMA_TABLES) {
    assert.equal(await count(`SELECT COUNT(*) AS total FROM \`${table}\``), 0, `空库不应有预置数据：${table}`);
  }

  const [indexRows] = await pool.query<RowDataPacket[]>(
    `SELECT table_name AS tableName, index_name AS indexName, NON_UNIQUE AS nonUnique,
            GROUP_CONCAT(column_name ORDER BY seq_in_index) AS columnsInOrder
       FROM information_schema.statistics
      WHERE table_schema = DATABASE()
      GROUP BY table_name, index_name, non_unique`,
  );
  const indexes = new Map(
    indexRows.map((row) => [
      `${String(row.tableName)}.${String(row.indexName)}`,
      { unique: Number(row.nonUnique) === 0, columns: String(row.columnsInOrder) },
    ]),
  );
  const expected: Array<[string, boolean, string]> = [
    ["sessions.uq_sessions_token_hash", true, "token_hash"],
    ["sessions.idx_sessions_admin_expires", false, "admin_id,expires_at"],
    ["folders.uq_folders_name", true, "name"],
    ["files.uq_files_storage_key", true, "storage_key"],
    ["files.idx_files_uploaded_at", false, "uploaded_at"],
    ["files.idx_files_type_uploaded", false, "system_type,uploaded_at"],
    ["files.idx_files_folder", false, "folder_id"],
    ["files.idx_files_uploader", false, "uploader_id"],
    ["tags.uq_tags_name", true, "name"],
    ["file_tags.PRIMARY", true, "file_id,tag_id"],
    ["file_tags.idx_file_tags_tag", false, "tag_id"],
    ["upload_sessions.uq_upload_sessions_pending", true, "admin_id,fingerprint,pending_guard"],
    ["upload_sessions.uq_upload_sessions_completed_file", true, "completed_file_id"],
    ["upload_sessions.idx_upload_sessions_admin_status", false, "admin_id,status,expires_at"],
    ["upload_sessions.idx_upload_sessions_expires", false, "status,expires_at"],
    ["upload_parts.PRIMARY", true, "upload_id,part_index"],
    ["admins.uq_admins_username", true, "username"],
    ["admins.uq_admins_root_guard", true, "root_guard"],
  ];
  for (const [name, unique, columns] of expected) {
    assert.deepEqual(indexes.get(name), { unique, columns }, `索引 ${name} 不符合预期`);
  }
});

test("describeDatabaseError distinguishes common failures without leaking raw error text", () => {
  const cases: Array<[string, RegExp]> = [
    ["ECONNREFUSED", /连接被拒绝/],
    ["ENOTFOUND", /找不到数据库主机/],
    ["ETIMEDOUT", /超时/],
    ["ER_ACCESS_DENIED_ERROR", /拒绝登录/],
    ["PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED", /登录认证失败/],
    ["ER_BAD_DB_ERROR", /数据库不存在/],
    ["ER_DBACCESS_DENIED_ERROR", /没有访问该数据库的权限.*DB_NAME/],
    ["ER_NO_SUCH_TABLE", /先运行 npm run db:migrate/],
  ];
  const messages = new Set<string>();
  for (const [code, pattern] of cases) {
    const error = Object.assign(new Error(`secret-${code} SELECT password FROM users C:\\private`), { code });
    const message = describeDatabaseError(error);
    assert.match(message, pattern);
    assert.doesNotMatch(message, /secret-|SELECT|C:\\private/i);
    messages.add(message);
  }
  assert.equal(messages.size, cases.length, "不同错误场景必须给出可区分的说明");

  assert.equal(describeDatabaseError(new Error("raw failure details")), "数据库操作失败");
  assert.equal(
    describeDatabaseError({ cause: { cause: { code: "ER_LOCK_DEADLOCK" } } }),
    "数据库当前繁忙，请稍后重试",
  );
  assert.equal(
    describeDatabaseError(Object.assign(new Error("duplicate"), { code: "ER_DUP_ENTRY" })),
    "数据已存在，请勿重复提交",
  );
});
