import assert from "node:assert/strict";
import { access, lstat, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import type { Server } from "node:http";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { createApiRouter, type ApiRouterOptions } from "../src/routes/api.js";
import { hashPassword } from "../src/services/password.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupOrphanChunkDirectories } from "../src/storage/chunk-cleanup.js";
import { startApplication, type StartApplicationOptions } from "../src/startup.js";
import {
  cleanupTestConfig,
  createTestConfig,
  resetTestDatabase,
} from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let rootPasswordHash: string;
let editorPasswordHash: string;

const ROOT_PASSWORD = "MediaLattice root admin deletion password 2026";
const EDITOR_PASSWORD = "MediaLattice editor admin deletion password 2026";
const FIXED_NOW = new Date("2026-12-28T08:00:00.000Z");
const TARGET_UPLOAD_ID = "11111111-1111-4111-8111-111111111111";
const ROOT_UPLOAD_ID = "22222222-2222-4222-8222-222222222222";

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

before(async () => {
  config = await createTestConfig();
  pool = createDatabasePool(config.db);
  rootPasswordHash = await hashPassword(ROOT_PASSWORD);
  editorPasswordHash = await hashPassword(EDITOR_PASSWORD);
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
  await rm(config.dataDir, { recursive: true, force: true });
  await mkdir(path.join(config.dataDir, "chunks"), { recursive: true });
});

async function seedAdmin(
  username: string,
  passwordHash: string,
  role: "root" | "subadmin" = "subadmin",
  displayName: string = username,
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins
       (username, display_name, password_hash, role, is_active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`,
    [username, displayName, passwordHash, role, FIXED_NOW],
  );
  return Number(result.insertId);
}

async function seedCompletedContent(
  ownerId: number,
  ownerName: string,
): Promise<{ folderId: number; fileId: number }> {
  const [folder] = await pool.execute<ResultSetHeader>(
    "INSERT INTO folders (name, created_by, created_at) VALUES (?, ?, ?)",
    ["保留的目录", ownerId, FIXED_NOW],
  );
  const folderId = Number(folder.insertId);
  const [file] = await pool.execute<ResultSetHeader>(
    `INSERT INTO files
       (title, description, original_name, storage_key, extension, size, mime_type,
        checksum_sha256, system_type, folder_id, uploader_id, uploader_name, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "保留的归档文件",
      "删除上传者后仍应保留",
      "保留的原文件.txt",
      "adm04-storage-key-0001",
      "txt",
      12,
      "text/plain",
      "d".repeat(64),
      "text",
      folderId,
      ownerId,
      ownerName,
      FIXED_NOW,
    ],
  );
  return { folderId, fileId: Number(file.insertId) };
}

/** 插入一个 pending 上传会话、两个分块记录，并在临时 DATA_DIR 中创建对应目录。 */
async function seedUploadSession(
  adminId: number,
  uploadId: string,
  fingerprintCharacter: string,
): Promise<string> {
  await pool.execute(
    `INSERT INTO upload_sessions
       (id, admin_id, fingerprint, original_name, mime_type, declared_size, chunk_size,
        total_chunks, status, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      uploadId,
      adminId,
      fingerprintCharacter.repeat(64),
      "resume.bin",
      "application/octet-stream",
      10,
      5,
      2,
      FIXED_NOW,
      FIXED_NOW,
      new Date(FIXED_NOW.getTime() + 60_000),
    ],
  );
  for (const index of [0, 1]) {
    await pool.execute(
      `INSERT INTO upload_parts (upload_id, part_index, size, sha256, received_at)
       VALUES (?, ?, ?, ?, ?)`,
      [uploadId, index, 5, "a".repeat(64), FIXED_NOW],
    );
  }
  const directory = path.join(config.dataDir, "chunks", uploadId);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "0.part"), "abcde");
  await writeFile(path.join(directory, "1.part"), "fghij");
  return directory;
}

function chunkDirectory(uploadId: string): string {
  return path.join(config.dataDir, "chunks", uploadId);
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withAppForStore(
  store: Pool,
  run: (baseUrl: string) => Promise<void>,
  extraOptions: Partial<ApiRouterOptions> = {},
): Promise<void> {
  const now = () => FIXED_NOW;
  const app = createApp({
    apiRouter: createApiRouter(store, { now, dataDir: config.dataDir, ...extraOptions }),
    apiAccessGate: createApiAccessGate({ store, now }),
    requestLog: () => {},
    errorLog: () => {},
  });
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) {
    await once(server, "listening");
  }
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await closeServer(server);
  }
}

async function withApp(
  run: (baseUrl: string) => Promise<void>,
  extraOptions: Partial<ApiRouterOptions> = {},
): Promise<void> {
  return withAppForStore(pool, run, extraOptions);
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(response.status, 200);
  const setCookie = response.headers.getSetCookie()[0];
  assert.ok(setCookie);
  const [cookiePair] = setCookie.split(";");
  assert.ok(cookiePair?.startsWith(`${SESSION_COOKIE_NAME}=`));
  return cookiePair;
}

async function deleteAdmin(
  baseUrl: string,
  adminId: number | string,
  cookie?: string,
): Promise<Response> {
  const headers: Record<string, string> = { Origin: baseUrl };
  if (cookie !== undefined) headers.Cookie = cookie;
  return fetch(`${baseUrl}/api/admins/${encodeURIComponent(String(adminId))}`, {
    method: "DELETE",
    headers,
  });
}

async function expectErrorCode(
  response: Response,
  status: number,
  code: string,
): Promise<void> {
  assert.equal(response.status, status);
  const body = (await response.json()) as { error?: { code?: string } };
  assert.equal(body.error?.code, code);
}

test("ADM-04: 删除子管理员保留已完成文件和目录、清空文件上传者快照并清理会话/上传/分块", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const editorId = await seedAdmin("editor", editorPasswordHash, "subadmin", "内容编辑");
  const { folderId, fileId } = await seedCompletedContent(editorId, "内容编辑");
  const targetDirectory = await seedUploadSession(editorId, TARGET_UPLOAD_ID, "a");
  const rootDirectory = await seedUploadSession(rootId, ROOT_UPLOAD_ID, "b");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    await loginAs(baseUrl, "editor", EDITOR_PASSWORD);

    const sessionsBefore = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
      [editorId],
    );
    assert.equal(Number(sessionsBefore[0]?.[0]?.total), 1);

    const response = await deleteAdmin(baseUrl, editorId, rootCookie);
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");

    const [admins] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM admins WHERE id = ?",
      [editorId],
    );
    assert.equal(Number(admins[0]?.total), 0);
    const [sessions] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
      [editorId],
    );
    assert.equal(Number(sessions[0]?.total), 0);
    const [uploads] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM upload_sessions WHERE admin_id = ?",
      [editorId],
    );
    assert.equal(Number(uploads[0]?.total), 0);
    const [parts] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM upload_parts WHERE upload_id = ?",
      [TARGET_UPLOAD_ID],
    );
    assert.equal(Number(parts[0]?.total), 0);
    assert.equal(await pathExists(targetDirectory), false);

    const [fileRows] = await pool.execute<RowDataPacket[]>(
      "SELECT title, uploader_id, uploader_name, folder_id FROM files WHERE id = ?",
      [fileId],
    );
    assert.deepEqual(fileRows[0], {
      title: "保留的归档文件",
      uploader_id: null,
      uploader_name: "内容编辑",
      folder_id: folderId,
    });
    const [folderRows] = await pool.execute<RowDataPacket[]>(
      "SELECT name, created_by FROM folders WHERE id = ?",
      [folderId],
    );
    assert.deepEqual(folderRows[0], { name: "保留的目录", created_by: null });

    const [rootUploads] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ?",
      [ROOT_UPLOAD_ID],
    );
    assert.equal(Number(rootUploads[0]?.total), 1);
    assert.equal(await pathExists(rootDirectory), true);
    const [rootSessions] = await pool.execute<RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
      [rootId],
    );
    assert.equal(Number(rootSessions[0]?.total), 1);
  });
});

test("ADM-04: 仅 root 可删除；root、缺失和非法 ID 受保护且失败不改变数据", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const editorId = await seedAdmin("editor", editorPasswordHash, "subadmin", "内容编辑");

  await withApp(async (baseUrl) => {
    const anonymous = await deleteAdmin(baseUrl, editorId);
    await expectErrorCode(anonymous, 401, "UNAUTHENTICATED");

    const editorCookie = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const subadminAttempt = await deleteAdmin(baseUrl, rootId, editorCookie);
    assert.equal(subadminAttempt.status, 403);

    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    await expectErrorCode(
      await deleteAdmin(baseUrl, rootId, rootCookie),
      403,
      "ROOT_ADMIN_PROTECTED",
    );
    await expectErrorCode(
      await deleteAdmin(baseUrl, 999999, rootCookie),
      404,
      "ADMIN_NOT_FOUND",
    );
    for (const invalidId of ["abc", "0", "01", "-1", "1.5"]) {
      await expectErrorCode(
        await deleteAdmin(baseUrl, invalidId, rootCookie),
        400,
        "INVALID_ADMIN_ID",
      );
    }
  });

  const [admins] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM admins",
  );
  assert.equal(Number(admins[0]?.total), 2);
});

test("ADM-04: 分块清理失败仍返回 204，残留目录由启动孤儿清理兜底", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const editorId = await seedAdmin("editor", editorPasswordHash, "subadmin", "内容编辑");
  const directory = await seedUploadSession(editorId, TARGET_UPLOAD_ID, "a");
  let rootCookie = "";

  await withApp(
    async (baseUrl) => {
      rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
      const response = await deleteAdmin(baseUrl, editorId, rootCookie);
      assert.equal(response.status, 204);
    },
    {
      chunkCleanup: async (uploadIds) => ({
        removed: [],
        failed: uploadIds.map((uploadId) => ({
          uploadId,
          error: new Error("simulated disk cleanup failure"),
        })),
      }),
    },
  );

  assert.equal(await pathExists(directory), true);
  const [remaining] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ?",
    [TARGET_UPLOAD_ID],
  );
  assert.equal(Number(remaining[0]?.total), 0);

  const cleanup = await cleanupOrphanChunkDirectories(pool, config.dataDir);
  assert.deepEqual(cleanup.removed, [TARGET_UPLOAD_ID]);
  assert.equal(cleanup.failed.length, 0);
  assert.equal(await pathExists(directory), false);

  const secondId = await seedAdmin(
    "editor2",
    editorPasswordHash,
    "subadmin",
    "第二编辑",
  );
  await withApp(
    async (baseUrl) => {
      const response = await deleteAdmin(baseUrl, secondId, rootCookie);
      assert.equal(response.status, 204);
    },
    {
      chunkCleanup: async () => {
        throw new Error("simulated disk cleanup exception");
      },
    },
  );
  const [secondAdmin] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM admins WHERE id = ?",
    [secondId],
  );
  assert.equal(Number(secondAdmin[0]?.total), 0);
  const [rootAdmin] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM admins WHERE id = ?",
    [rootId],
  );
  assert.equal(Number(rootAdmin[0]?.total), 1);
});

test("ADM-04: 删除事务失败整体回滚，管理员、会话、上传记录、文件和分块目录保持原状", async () => {
  await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const editorId = await seedAdmin("editor", editorPasswordHash, "subadmin", "内容编辑");
  const { fileId } = await seedCompletedContent(editorId, "内容编辑");
  const directory = await seedUploadSession(editorId, TARGET_UPLOAD_ID, "a");

  const failingStore = {
    execute: pool.execute.bind(pool),
    query: pool.query.bind(pool),
    getConnection: async () => {
      const connection = await pool.getConnection();
      const originalExecute = connection.execute.bind(connection) as (
        sql: string,
        values?: unknown,
      ) => Promise<unknown>;
      connection.execute = (async (sql: string, values?: unknown) => {
        if (typeof sql === "string" && sql.includes("DELETE FROM admins")) {
          throw new Error("simulated deletion failure");
        }
        return originalExecute(sql, values);
      }) as unknown as typeof connection.execute;
      return connection;
    },
  } as unknown as Pool;

  await withAppForStore(failingStore, async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const response = await deleteAdmin(baseUrl, editorId, rootCookie);
    await expectErrorCode(response, 500, "INTERNAL_ERROR");
  });

  const [admins] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM admins WHERE id = ?",
    [editorId],
  );
  assert.equal(Number(admins[0]?.total), 1);
  const [sessions] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
    [editorId],
  );
  assert.equal(Number(sessions[0]?.total), 1);
  const [uploads] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM upload_sessions WHERE id = ?",
    [TARGET_UPLOAD_ID],
  );
  assert.equal(Number(uploads[0]?.total), 1);
  const [parts] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM upload_parts WHERE upload_id = ?",
    [TARGET_UPLOAD_ID],
  );
  assert.equal(Number(parts[0]?.total), 2);
  const [files] = await pool.execute<RowDataPacket[]>(
    "SELECT uploader_id FROM files WHERE id = ?",
    [fileId],
  );
  assert.equal(Number(files[0]?.uploader_id), editorId);
  assert.equal(await pathExists(directory), true);
});

test("ADM-04: 启动孤儿清理只删除未引用的 UUID 目录，保留引用目录、未知文件和符号链接", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const referencedId = "44444444-4444-4444-8444-444444444444";
  const orphanId = "55555555-5555-4555-8555-555555555555";
  const referencedDirectory = await seedUploadSession(rootId, referencedId, "c");
  const orphanDirectory = chunkDirectory(orphanId);
  await mkdir(orphanDirectory, { recursive: true });
  await writeFile(path.join(orphanDirectory, "part.bin"), "orphan");

  const unknownDirectory = chunkDirectory("not-a-uuid");
  await mkdir(unknownDirectory, { recursive: true });
  const plainFile = path.join(config.dataDir, "chunks", "plain.txt");
  await writeFile(plainFile, "keep me");

  const outsideDirectory = path.join(config.dataDir, "outside");
  await mkdir(outsideDirectory, { recursive: true });
  await writeFile(path.join(outsideDirectory, "keep.txt"), "outside");
  const linkId = "66666666-6666-4666-8666-666666666666";
  const linkPath = chunkDirectory(linkId);
  let symlinkCreated = false;
  try {
    await symlink(
      outsideDirectory,
      linkPath,
      process.platform === "win32" ? "junction" : "dir",
    );
    symlinkCreated = true;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "EPERM" && code !== "EACCES" && code !== "ENOTSUP") {
      throw error;
    }
  }

  const cleanup = await cleanupOrphanChunkDirectories(pool, config.dataDir);
  assert.deepEqual(cleanup.removed, [orphanId]);
  assert.equal(cleanup.failed.length, 0);
  assert.equal(await pathExists(orphanDirectory), false);
  assert.equal(await pathExists(referencedDirectory), true);
  assert.equal(await pathExists(unknownDirectory), true);
  assert.equal(await pathExists(plainFile), true);
  assert.equal(await pathExists(outsideDirectory), true);
  if (symlinkCreated) {
    const linkStat = await lstat(linkPath);
    assert.equal(linkStat.isSymbolicLink(), true);
    assert.equal(await pathExists(outsideDirectory), true);
  }
});

test("ADM-04: startApplication 在迁移校验后、监听前执行孤儿清理，清理失败不阻止启动", async () => {
  const fakePool = { end: async () => {} } as unknown as Pool;
  const fakeServer = { closeAllConnections: () => {} } as unknown as Server;

  const order: string[] = [];
  const options: StartApplicationOptions = {
    prepareDataDirectories: async () => {
      order.push("directories");
    },
    createPool: () => {
      order.push("database");
      return fakePool;
    },
    verifyMigrations: async () => {
      order.push("migrations");
    },
    cleanupOrphanChunks: async (_pool, dataDir) => {
      order.push(dataDir === config.dataDir ? "cleanup" : "wrong-dir");
    },
    startHttpServer: async () => {
      order.push("listen");
      return fakeServer;
    },
  };

  const running = await startApplication(config, options);
  assert.equal(running.pool, fakePool);
  assert.equal(running.server, fakeServer);
  assert.deepEqual(order, ["directories", "database", "migrations", "cleanup", "listen"]);

  const failedOrder: string[] = [];
  const runningDespiteFailure = await startApplication(config, {
    ...options,
    prepareDataDirectories: async () => {
      failedOrder.push("directories");
    },
    createPool: () => {
      failedOrder.push("database");
      return fakePool;
    },
    verifyMigrations: async () => {
      failedOrder.push("migrations");
    },
    cleanupOrphanChunks: async () => {
      failedOrder.push("cleanup");
      throw new Error("simulated startup orphan cleanup failure");
    },
    startHttpServer: async () => {
      failedOrder.push("listen");
      return fakeServer;
    },
  });
  assert.equal(runningDespiteFailure.pool, fakePool);
  assert.deepEqual(failedOrder, ["directories", "database", "migrations", "cleanup", "listen"]);
});
