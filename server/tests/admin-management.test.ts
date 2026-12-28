import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { createApiRouter } from "../src/routes/api.js";
import {
  resetSubadminPassword,
  setSubadminActive,
  type AdminMutationStore,
} from "../src/services/admin-management.js";
import { hashPassword, verifyPassword } from "../src/services/password.js";
import { createSession } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let rootPasswordHash: string;
let editorPasswordHash: string;

const ROOT_PASSWORD = "MediaLattice root admin management password 2026";
const EDITOR_PASSWORD = "MediaLattice editor admin management password 2026";
const NEW_PASSWORD = "MediaLattice reset subadmin password 2026";
const FIXED_NOW = new Date("2026-12-28T08:00:00.000Z");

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

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withApp(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const now = () => FIXED_NOW;
  const app = createApp({
    apiRouter: createApiRouter(pool, { now }),
    apiAccessGate: createApiAccessGate({ store: pool, now }),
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

async function updateStatus(
  baseUrl: string,
  cookie: string,
  adminId: number,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api/admins/${adminId}/status`, {
    method: "PATCH",
    headers: { Origin: baseUrl, Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function resetPassword(
  baseUrl: string,
  cookie: string,
  adminId: number,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api/admins/${adminId}/reset-password`, {
    method: "POST",
    headers: { Origin: baseUrl, Cookie: cookie, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

interface AdminRow extends RowDataPacket {
  readonly username: string;
  readonly display_name: string;
  readonly password_hash: string;
  readonly role: string;
  readonly is_active: number | string;
}

async function readAdminRow(adminId: number): Promise<AdminRow> {
  const [rows] = await pool.execute<AdminRow[]>(
    `SELECT username, display_name, password_hash, role, is_active
       FROM admins
      WHERE id = ?`,
    [adminId],
  );
  const row = rows[0];
  assert.ok(row);
  return row;
}

async function countSessions(adminId: number): Promise<number> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
    [adminId],
  );
  return Number(rows[0]?.total);
}

interface AdminResponse {
  readonly admin: {
    readonly id: number;
    readonly username: string;
    readonly displayName: string;
    readonly role: string;
    readonly isActive: boolean;
    readonly createdAt: string;
    readonly lastLoginAt: string | null;
  };
  readonly revokedSessions?: number;
}

interface ErrorResponse {
  readonly error: { readonly code: string; readonly message: string };
}

test("ADM-03: 停用立即撤销全部会话并阻止登录；启用不恢复旧会话", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const editorId = await seedAdmin("editor", editorPasswordHash, "subadmin", "内容编辑");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const editorCookieA = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const editorCookieB = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    assert.equal(await countSessions(rootId), 1);
    assert.equal(await countSessions(editorId), 2);

    const disabled = await updateStatus(baseUrl, rootCookie, editorId, { isActive: false });
    assert.equal(disabled.status, 200);
    const disabledBody = (await disabled.json()) as AdminResponse;
    assert.deepEqual(disabledBody.admin, {
      id: editorId,
      username: "editor",
      displayName: "内容编辑",
      role: "subadmin",
      isActive: false,
      createdAt: FIXED_NOW.toISOString(),
      lastLoginAt: FIXED_NOW.toISOString(),
    });
    assert.equal(disabledBody.revokedSessions, 2);
    assert.deepEqual(Object.keys(disabledBody.admin).sort(), [
      "createdAt",
      "displayName",
      "id",
      "isActive",
      "lastLoginAt",
      "role",
      "username",
    ]);
    assert.equal(JSON.stringify(disabledBody).includes("password"), false);

    const disabledRow = await readAdminRow(editorId);
    assert.equal(Number(disabledRow.is_active), 0);
    assert.equal(await countSessions(editorId), 0);
    assert.equal(await countSessions(rootId), 1);

    for (const cookie of [editorCookieA, editorCookieB]) {
      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
      assert.equal(me.status, 401);
      assert.equal(((await me.json()) as ErrorResponse).error.code, "UNAUTHENTICATED");
    }
    const blockedLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "editor", password: EDITOR_PASSWORD }),
    });
    assert.equal(blockedLogin.status, 401);
    assert.equal(((await blockedLogin.json()) as ErrorResponse).error.code, "INVALID_CREDENTIALS");

    const enabled = await updateStatus(baseUrl, rootCookie, editorId, { isActive: true });
    assert.equal(enabled.status, 200);
    const enabledBody = (await enabled.json()) as AdminResponse;
    assert.equal(enabledBody.admin.isActive, true);
    assert.equal(enabledBody.revokedSessions, 0);
    assert.equal(Number((await readAdminRow(editorId)).is_active), 1);

    for (const cookie of [editorCookieA, editorCookieB]) {
      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
      assert.equal(me.status, 401);
    }

    const freshCookie = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const freshMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshCookie } });
    assert.equal(freshMe.status, 200);

    const enabledAgain = await updateStatus(baseUrl, rootCookie, editorId, { isActive: true });
    assert.equal(enabledAgain.status, 200);
    assert.equal(((await enabledAgain.json()) as AdminResponse).revokedSessions, 0);
    const stillValid = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: freshCookie } });
    assert.equal(stillValid.status, 200);

    const rootMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: rootCookie } });
    assert.equal(rootMe.status, 200);
  });
});

test("ADM-03: 重置仅更新目标密码哈希并撤销目标全部会话，旧密码失效、新密码可登录", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root");
  const editorId = await seedAdmin("editor", editorPasswordHash);
  const oldEditorHash = (await readAdminRow(editorId)).password_hash;

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const editorCookieA = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const editorCookieB = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    assert.equal(await countSessions(rootId), 1);
    assert.equal(await countSessions(editorId), 2);

    const reset = await resetPassword(baseUrl, rootCookie, editorId, {
      newPassword: NEW_PASSWORD,
      confirmPassword: NEW_PASSWORD,
    });
    assert.equal(reset.status, 204);
    assert.equal(await reset.text(), "");
    assert.equal(await countSessions(editorId), 0);
    assert.equal(await countSessions(rootId), 1);

    const updatedRow = await readAdminRow(editorId);
    assert.notEqual(updatedRow.password_hash, oldEditorHash);
    assert.notEqual(updatedRow.password_hash, NEW_PASSWORD);
    assert.equal(await verifyPassword(NEW_PASSWORD, updatedRow.password_hash), true);
    assert.equal(await verifyPassword(EDITOR_PASSWORD, updatedRow.password_hash), false);
    assert.equal(updatedRow.role, "subadmin");
    assert.equal(Number(updatedRow.is_active), 1);

    for (const cookie of [editorCookieA, editorCookieB]) {
      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookie } });
      assert.equal(me.status, 401);
    }
    const oldLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ username: "editor", password: EDITOR_PASSWORD }),
    });
    assert.equal(oldLogin.status, 401);

    const rootMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: rootCookie } });
    assert.equal(rootMe.status, 200);
    const newCookie = await loginAs(baseUrl, "editor", NEW_PASSWORD);
    const newMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: newCookie } });
    assert.equal(newMe.status, 200);
  });
});

test("ADM-03: 仅 root 可停用或重置；匿名 401、子管理员 403 且没有副作用", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root");
  const editorId = await seedAdmin("editor", editorPasswordHash);
  const before = await readAdminRow(editorId);

  await withApp(async (baseUrl) => {
    await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const editorCookie = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);

    const calls = [
      {
        path: `/api/admins/${editorId}/status`,
        method: "PATCH",
        body: { isActive: false },
      },
      {
        path: `/api/admins/${editorId}/reset-password`,
        method: "POST",
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      },
    ];
    for (const call of calls) {
      const anonymous = await fetch(`${baseUrl}${call.path}`, {
        method: call.method,
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify(call.body),
      });
      assert.equal(anonymous.status, 401);
      assert.equal(((await anonymous.json()) as ErrorResponse).error.code, "UNAUTHENTICATED");

      const forbidden = await fetch(`${baseUrl}${call.path}`, {
        method: call.method,
        headers: {
          Origin: baseUrl,
          Cookie: editorCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(call.body),
      });
      assert.equal(forbidden.status, 403);
      assert.equal(((await forbidden.json()) as ErrorResponse).error.code, "FORBIDDEN");
    }

    const after = await readAdminRow(editorId);
    assert.equal(after.password_hash, before.password_hash);
    assert.equal(after.is_active, before.is_active);
    assert.equal(await countSessions(editorId), 1);
    const stillMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: editorCookie } });
    assert.equal(stillMe.status, 200);
    assert.equal(Number((await readAdminRow(rootId)).is_active), 1);
  });
});

test("ADM-03: 不存在目标 404、root 目标 403、畸形 ID 400，均不改变数据", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root");
  const editorId = await seedAdmin("editor", editorPasswordHash);
  const rootBefore = await readAdminRow(rootId);

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const missingId = 9_999_999;

    const missingStatus = await updateStatus(baseUrl, rootCookie, missingId, { isActive: false });
    assert.equal(missingStatus.status, 404);
    assert.equal(((await missingStatus.json()) as ErrorResponse).error.code, "ADMIN_NOT_FOUND");
    const missingReset = await resetPassword(baseUrl, rootCookie, missingId, {
      newPassword: NEW_PASSWORD,
      confirmPassword: NEW_PASSWORD,
    });
    assert.equal(missingReset.status, 404);
    assert.equal(((await missingReset.json()) as ErrorResponse).error.code, "ADMIN_NOT_FOUND");

    for (const response of [
      await updateStatus(baseUrl, rootCookie, rootId, { isActive: false }),
      await resetPassword(baseUrl, rootCookie, rootId, {
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }),
    ]) {
      assert.equal(response.status, 403);
      assert.equal(((await response.json()) as ErrorResponse).error.code, "ROOT_ADMIN_PROTECTED");
    }
    const rootAfter = await readAdminRow(rootId);
    assert.equal(rootAfter.password_hash, rootBefore.password_hash);
    assert.equal(Number(rootAfter.is_active), 1);
    assert.equal(await countSessions(rootId), 1);
    const rootMe = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: rootCookie } });
    assert.equal(rootMe.status, 200);

    for (const rawId of ["0", "01", "abc", "1.5", "-1", "1e3", "9007199254740993"]) {
      const invalidUrl = `${baseUrl}/api/admins/${rawId}/status`;
      const badResponse = await fetch(invalidUrl, {
        method: "PATCH",
        headers: { Origin: baseUrl, Cookie: rootCookie, "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(badResponse.status, 400);
      assert.equal(((await badResponse.json()) as ErrorResponse).error.code, "INVALID_ADMIN_ID");
    }
    assert.equal(Number((await readAdminRow(editorId)).is_active), 1);
  });
});

test("ADM-03: 状态与重置输入严格校验，拒绝 role、passwordHash 等字段且无副作用", async () => {
  await seedAdmin("root", rootPasswordHash, "root");
  const editorId = await seedAdmin("editor", editorPasswordHash);
  const before = await readAdminRow(editorId);

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const editorCookie = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);

    const invalidStatusCases: Array<{ body: unknown; code: string }> = [
      { body: [], code: "INVALID_BODY" },
      { body: {}, code: "INVALID_ACTIVE_STATE" },
      { body: { isActive: "false" }, code: "INVALID_ACTIVE_STATE" },
      { body: { isActive: 0 }, code: "INVALID_ACTIVE_STATE" },
      { body: { isActive: false, role: "root" }, code: "ROLE_NOT_ALLOWED" },
      { body: { isActive: false, passwordHash: "x" }, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { isActive: false, password_hash: "x" }, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { isActive: false, is_active: 0 }, code: "UNSUPPORTED_ADMIN_FIELD" },
    ];
    for (const { body, code } of invalidStatusCases) {
      const response = await updateStatus(baseUrl, rootCookie, editorId, body);
      assert.equal(response.status, 400, `status case ${code}`);
      const parsed = (await response.json()) as ErrorResponse;
      assert.equal(parsed.error.code, code);
      assert.ok(parsed.error.message.length > 0);
    }

    const invalidResetCases: Array<{ body: unknown; code: string }> = [
      { body: [], code: "INVALID_BODY" },
      { body: {}, code: "PASSWORD_REQUIRED" },
      { body: { newPassword: "短密码", confirmPassword: "短密码" }, code: "PASSWORD_TOO_SHORT" },
      { body: { newPassword: NEW_PASSWORD }, code: "PASSWORD_MISMATCH" },
      {
        body: { newPassword: NEW_PASSWORD, confirmPassword: "不同的密码 MediaLattice 2026" },
        code: "PASSWORD_MISMATCH",
      },
      {
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD, role: "root" },
        code: "ROLE_NOT_ALLOWED",
      },
      {
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD, passwordHash: "x" },
        code: "UNSUPPORTED_ADMIN_FIELD",
      },
      {
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD, isActive: false },
        code: "UNSUPPORTED_ADMIN_FIELD",
      },
    ];
    for (const { body, code } of invalidResetCases) {
      const response = await resetPassword(baseUrl, rootCookie, editorId, body);
      assert.equal(response.status, 400, `reset case ${code}`);
      const parsed = (await response.json()) as ErrorResponse;
      assert.equal(parsed.error.code, code);
      assert.ok(parsed.error.message.length > 0);
    }

    const after = await readAdminRow(editorId);
    assert.equal(after.password_hash, before.password_hash);
    assert.equal(after.is_active, before.is_active);
    assert.equal(after.role, "subadmin");
    assert.equal(await countSessions(editorId), 1);
    const editorMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(editorMe.status, 200);
  });
});

test("ADM-03: 并发停用与登录结束后目标一定停用且不残留可用会话", async () => {
  await seedAdmin("root", rootPasswordHash, "root");
  const editorId = await seedAdmin("editor", editorPasswordHash);

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const [loginResponse, disableResponse] = await Promise.all([
      fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { Origin: baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify({ username: "editor", password: EDITOR_PASSWORD }),
      }),
      updateStatus(baseUrl, rootCookie, editorId, { isActive: false }),
    ]);
    assert.equal(disableResponse.status, 200);
    assert.ok(loginResponse.status === 200 || loginResponse.status === 401);

    if (loginResponse.status === 200) {
      const setCookie = loginResponse.headers.getSetCookie()[0];
      assert.ok(setCookie);
      const [cookiePair] = setCookie.split(";");
      assert.ok(cookiePair);
      const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: cookiePair } });
      assert.equal(me.status, 401);
    }
    assert.equal(Number((await readAdminRow(editorId)).is_active), 0);
    assert.equal(await countSessions(editorId), 0);
  });
});

function storeWithFailingSessionDelete(): AdminMutationStore {
  return {
    execute: pool.execute.bind(pool) as AdminMutationStore["execute"],
    getConnection: async () => {
      const connection = await pool.getConnection();
      const execute = connection.execute.bind(connection);
      const wrapped = new Proxy(connection, {
        get(target, property) {
          if (property === "execute") {
            return async (sql: string, ...params: unknown[]) => {
              if (typeof sql === "string" && sql.startsWith("DELETE FROM sessions")) {
                throw new Error("模拟会话删除失败");
              }
              return execute(sql as never, ...(params as never[]));
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return wrapped as unknown as PoolConnection;
    },
  };
}

test("ADM-03: 撤销会话失败时状态/密码更新整体回滚，不留半完成账号", async () => {
  const editorId = await seedAdmin("editor", editorPasswordHash);
  await createSession(pool, editorId, { now: FIXED_NOW });
  await createSession(pool, editorId, { now: FIXED_NOW });
  const before = await readAdminRow(editorId);
  assert.equal(await countSessions(editorId), 2);

  const failingStore = storeWithFailingSessionDelete();
  await assert.rejects(() => setSubadminActive(failingStore, editorId, false));
  assert.equal(Number((await readAdminRow(editorId)).is_active), 1);
  assert.equal(await countSessions(editorId), 2);

  await assert.rejects(() => resetSubadminPassword(failingStore, editorId, NEW_PASSWORD));
  const after = await readAdminRow(editorId);
  assert.equal(after.password_hash, before.password_hash);
  assert.equal(Number(after.is_active), 1);
  assert.equal(await countSessions(editorId), 2);
});
