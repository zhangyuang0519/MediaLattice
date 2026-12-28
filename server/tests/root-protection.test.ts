import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { ROOT_REQUIRED_CODE, ROOT_REQUIRED_MESSAGE } from "../src/middleware/auth.js";
import { createApiRouter } from "../src/routes/api.js";
import { deleteSubadmin } from "../src/services/admin-delete.js";
import {
  resetSubadminPassword,
  RootAdminProtectedError,
  setSubadminActive,
} from "../src/services/admin-management.js";
import { hashPassword } from "../src/services/password.js";
import { createSession } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let rootPasswordHash: string;
let subadminPasswordHash: string;

const ROOT_PASSWORD = "MediaLattice immutable root password 2026";
const SUBADMIN_PASSWORD = "MediaLattice subadmin protection password 2026";
const NEW_PASSWORD = "MediaLattice attempted root reset password 2026";
const FIXED_NOW = new Date("2026-12-28T09:00:00.000Z");

before(async () => {
  config = await createTestConfig();
  pool = createDatabasePool(config.db);
  rootPasswordHash = await hashPassword(ROOT_PASSWORD);
  subadminPasswordHash = await hashPassword(SUBADMIN_PASSWORD);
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

function apiRequest(
  baseUrl: string,
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
): Promise<Response> {
  const headers: Record<string, string> = { Origin: baseUrl };
  if (cookie) headers.Cookie = cookie;
  let payload: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  return fetch(`${baseUrl}${path}`, { method, headers, body: payload });
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const response = await apiRequest(baseUrl, "POST", "/api/auth/login", undefined, {
    username,
    password,
  });
  assert.equal(response.status, 200);
  const setCookie = response.headers.getSetCookie()[0];
  assert.ok(setCookie);
  const [cookiePair] = setCookie.split(";");
  assert.ok(cookiePair?.startsWith(`${SESSION_COOKIE_NAME}=`));
  return cookiePair;
}

interface AdminState {
  readonly username: string;
  readonly displayName: string;
  readonly passwordHash: string;
  readonly role: string;
  readonly isActive: number;
}

interface AdminStateRow extends RowDataPacket {
  readonly username: string;
  readonly display_name: string;
  readonly password_hash: string;
  readonly role: string;
  readonly is_active: number | string;
}

async function readAdminState(adminId: number): Promise<AdminState> {
  const [rows] = await pool.execute<AdminStateRow[]>(
    `SELECT username, display_name, password_hash, role, is_active
       FROM admins
      WHERE id = ?`,
    [adminId],
  );
  const row = rows[0];
  assert.ok(row);
  return {
    username: row.username,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
    isActive: Number(row.is_active),
  };
}

async function countAdmins(): Promise<number> {
  const [rows] = await pool.execute<RowDataPacket[]>("SELECT COUNT(*) AS total FROM admins");
  return Number(rows[0]?.total);
}

async function countRoots(): Promise<number> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM admins WHERE role = 'root'",
  );
  return Number(rows[0]?.total);
}

async function countSessions(adminId: number): Promise<number> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
    [adminId],
  );
  return Number(rows[0]?.total);
}

interface ErrorResponse {
  readonly error: { readonly code: string; readonly message: string };
}

function isRootConstraintError(error: unknown): boolean {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === "ER_DUP_ENTRY" || code === "ER_CHECK_CONSTRAINT_VIOLATED") {
    return true;
  }
  const message = error instanceof Error ? error.message : "";
  return /Duplicate entry|Check constraint|chk_admins_root|uq_admins_root_guard/i.test(message);
}

test("ADM-05: root 不能被管理员管理接口停用、删除或重置，原会话和密码保持可用", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const baseline = await readAdminState(rootId);
    const sessionsBefore = await countSessions(rootId);

    for (const alias of [`0${rootId}`, `+${rootId}`, ` ${rootId}`, `${rootId}.0`, `${rootId}e0`]) {
      const response = await apiRequest(
        baseUrl,
        "PATCH",
        `/api/admins/${encodeURIComponent(alias)}/status`,
        rootCookie,
        { isActive: false },
      );
      assert.equal(response.status, 400, `non-canonical id ${JSON.stringify(alias)}`);
      const payload = (await response.json()) as ErrorResponse;
      assert.equal(payload.error.code, "INVALID_ADMIN_ID");
    }

    const attempts: Array<{ label: string; message: string; send: () => Promise<Response> }> = [
      {
        label: "停用 root",
        message: "不能修改 root 管理员",
        send: () =>
          apiRequest(baseUrl, "PATCH", `/api/admins/${rootId}/status`, rootCookie, {
            isActive: false,
          }),
      },
      {
        label: "启用 root",
        message: "不能修改 root 管理员",
        send: () =>
          apiRequest(baseUrl, "PATCH", `/api/admins/${rootId}/status`, rootCookie, {
            isActive: true,
          }),
      },
      {
        label: "重置 root 密码",
        message: "不能修改 root 管理员",
        send: () =>
          apiRequest(baseUrl, "POST", `/api/admins/${rootId}/reset-password`, rootCookie, {
            newPassword: NEW_PASSWORD,
            confirmPassword: NEW_PASSWORD,
          }),
      },
      {
        label: "删除 root",
        message: "不能删除 root 管理员",
        send: () => apiRequest(baseUrl, "DELETE", `/api/admins/${rootId}`, rootCookie),
      },
    ];

    for (const attempt of attempts) {
      const response = await attempt.send();
      assert.equal(response.status, 403, attempt.label);
      const payload = (await response.json()) as ErrorResponse;
      assert.deepEqual(
        payload,
        { error: { code: "ROOT_ADMIN_PROTECTED", message: attempt.message } },
        attempt.label,
      );
    }

    assert.deepEqual(await readAdminState(rootId), baseline);
    assert.equal(await countSessions(rootId), sessionsBefore);
    assert.equal(await countRoots(), 1);

    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: rootCookie } });
    assert.equal(me.status, 200, "root's existing session must survive every rejected attempt");
    const mePayload = (await me.json()) as { admin: { id: number; username: string; role: string } };
    assert.equal(mePayload.admin.id, rootId);
    assert.equal(mePayload.admin.username, "root");
    assert.equal(mePayload.admin.role, "root");

    await loginAs(baseUrl, "root", ROOT_PASSWORD);
  });
});

test("ADM-05: 直接调用管理员服务同样拒绝对 root 的写操作，不依赖路由守卫", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  await createSession(pool, rootId, { now: FIXED_NOW });
  const baseline = await readAdminState(rootId);
  const sessionsBefore = await countSessions(rootId);

  await assert.rejects(() => setSubadminActive(pool, rootId, false), RootAdminProtectedError);
  await assert.rejects(
    () => resetSubadminPassword(pool, rootId, NEW_PASSWORD),
    RootAdminProtectedError,
  );
  await assert.rejects(() => deleteSubadmin(pool, rootId), RootAdminProtectedError);

  assert.deepEqual(await readAdminState(rootId), baseline);
  assert.equal(await countSessions(rootId), sessionsBefore);
  assert.equal(await countRoots(), 1);
});

test("ADM-05: 数据库约束也保证无法新增或提升出第二个 root 行", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const subadminId = await seedAdmin("editor", subadminPasswordHash, "subadmin", "内容编辑");
  const baseline = await readAdminState(rootId);

  await assert.rejects(
    () =>
      pool.execute(
        `INSERT INTO admins
           (username, display_name, password_hash, role, is_active, created_at)
         VALUES (?, ?, ?, 'root', 1, ?)`,
        ["second-root", "第二个根", rootPasswordHash, FIXED_NOW],
      ),
    isRootConstraintError,
  );
  await assert.rejects(
    () => pool.execute("UPDATE admins SET role = 'root' WHERE id = ?", [subadminId]),
    isRootConstraintError,
  );

  assert.equal(await countRoots(), 1);
  assert.equal(await countAdmins(), 2);
  assert.deepEqual(await readAdminState(rootId), baseline);
  assert.equal((await readAdminState(subadminId)).role, "subadmin");
});

test("ADM-05: 创建接口拒收 role/额外字段与 root 重名，不能制造第二个 root", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const valid = { username: "second-root", displayName: "第二个根", password: NEW_PASSWORD };
    const cases: Array<{ body: unknown; status: number; code: string }> = [
      { body: { ...valid, role: "root" }, status: 400, code: "ROLE_NOT_ALLOWED" },
      { body: { ...valid, role: "subadmin" }, status: 400, code: "ROLE_NOT_ALLOWED" },
      { body: { ...valid, isActive: false }, status: 400, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { ...valid, passwordHash: rootPasswordHash }, status: 400, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { ...valid, username: "root" }, status: 409, code: "USERNAME_TAKEN" },
      { body: { ...valid, username: "ROOT" }, status: 409, code: "USERNAME_TAKEN" },
      { body: { ...valid, username: "  root  " }, status: 409, code: "USERNAME_TAKEN" },
    ];

    for (const attempt of cases) {
      const response = await apiRequest(baseUrl, "POST", "/api/admins", rootCookie, attempt.body);
      assert.equal(response.status, attempt.status, attempt.code);
      const payload = (await response.json()) as ErrorResponse;
      assert.equal(payload.error.code, attempt.code);
    }

    assert.equal(await countAdmins(), 1);
    assert.equal(await countRoots(), 1);
    assert.deepEqual(await readAdminState(rootId), {
      username: "root",
      displayName: "根管理员",
      passwordHash: rootPasswordHash,
      role: "root",
      isActive: 1,
    });
  });
});

test("ADM-05: 子管理员直接调用所有 /api/admins* 接口均 403 且无任何副作用", async () => {
  const rootId = await seedAdmin("root", rootPasswordHash, "root", "根管理员");
  const subadminId = await seedAdmin("editor", subadminPasswordHash, "subadmin", "内容编辑");

  await withApp(async (baseUrl) => {
    const subadminCookie = await loginAs(baseUrl, "editor", SUBADMIN_PASSWORD);
    const rootBefore = await readAdminState(rootId);
    const subadminBefore = await readAdminState(subadminId);
    const rootSessionsBefore = await countSessions(rootId);
    const subadminSessionsBefore = await countSessions(subadminId);

    const attempts: Array<{ method: string; path: string; body?: unknown }> = [
      { method: "GET", path: "/api/admins" },
      { method: "GET", path: "/api/admins?view=all" },
      { method: "GET", path: "/api/admins/" },
      { method: "GET", path: "/api/admins/unknown" },
      { method: "GET", path: "/API/ADMINS" },
      {
        method: "POST",
        path: "/api/admins",
        body: { username: "planted", displayName: "植入账号", password: NEW_PASSWORD },
      },
      {
        method: "PATCH",
        path: `/api/admins/${rootId}/status`,
        body: { isActive: false },
      },
      {
        method: "PATCH",
        path: `/api/admins/${subadminId}/status`,
        body: { isActive: false },
      },
      {
        method: "PATCH",
        path: `/api/admins/${subadminId}/status`,
        body: { isActive: true, role: "root" },
      },
      {
        method: "POST",
        path: `/api/admins/${rootId}/reset-password`,
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      },
      {
        method: "POST",
        path: `/api/admins/${subadminId}/reset-password`,
        body: { newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD },
      },
      { method: "DELETE", path: `/api/admins/${rootId}` },
      { method: "DELETE", path: `/api/admins/${subadminId}` },
      { method: "POST", path: "/api/admins/unknown", body: {} },
    ];

    for (const attempt of attempts) {
      const response = await apiRequest(
        baseUrl,
        attempt.method,
        attempt.path,
        subadminCookie,
        attempt.body,
      );
      assert.equal(response.status, 403, `${attempt.method} ${attempt.path}`);
      const payload = (await response.json()) as ErrorResponse;
      assert.deepEqual(payload, {
        error: { code: ROOT_REQUIRED_CODE, message: ROOT_REQUIRED_MESSAGE },
      });
    }

    assert.deepEqual(await readAdminState(rootId), rootBefore);
    assert.deepEqual(await readAdminState(subadminId), subadminBefore);
    assert.equal(await countAdmins(), 2);
    assert.equal(await countRoots(), 1);
    assert.equal(await countSessions(rootId), rootSessionsBefore);
    assert.equal(await countSessions(subadminId), subadminSessionsBefore);

    const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Cookie: subadminCookie } });
    assert.equal(me.status, 200, "the denied calls must not revoke the subadmin's own session");

    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const allowed = await fetch(`${baseUrl}/api/admins`, { headers: { Cookie: rootCookie } });
    assert.equal(allowed.status, 200, "root must remain able to manage accounts");
    const payload = (await allowed.json()) as { admins: Array<{ role: string }> };
    assert.equal(payload.admins.filter((admin) => admin.role === "root").length, 1);
  });
});
