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
import { createApiRouter } from "../src/routes/api.js";
import { hashPassword } from "../src/services/password.js";
import {
  createSession,
  deleteSessionById,
  hashSessionToken,
} from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import type { SetupStore } from "../src/services/setup.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let validPasswordHash: string;

const VALID_PASSWORD = "MediaLattice session password 2026";
const FIXED_NOW = new Date("2026-12-26T08:00:00.000Z");

before(async () => {
  config = await createTestConfig();
  pool = createDatabasePool(config.db);
  validPasswordHash = await hashPassword(VALID_PASSWORD);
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

async function createAdmin(
  username: string,
  options: { readonly displayName?: string; readonly role?: "root" | "subadmin" } = {},
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active, created_at)
     VALUES (?, ?, ?, ?, 1, UTC_TIMESTAMP(3))`,
    [
      username,
      options.displayName ?? username,
      validPasswordHash,
      options.role ?? (username === "root" ? "root" : "subadmin"),
    ],
  );
  return Number(result.insertId);
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

interface AuthAppOptions {
  readonly cookieSecure?: boolean;
  readonly now?: () => Date;
}

async function withAuthApp(
  run: (baseUrl: string) => Promise<void>,
  options: AuthAppOptions = {},
  store: SetupStore = pool,
): Promise<void> {
  const router = createApiRouter(store, {
    ...(options.cookieSecure === undefined ? {} : { cookieSecure: options.cookieSecure }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const apiAccessGate = createApiAccessGate({
    store: pool,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const app = createApp({
    apiRouter: router,
    apiAccessGate,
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

function loginRequest(baseUrl: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function meRequest(baseUrl: string, cookiePair?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/me`, {
    headers: cookiePair === undefined ? {} : { Cookie: cookiePair },
  });
}

function logoutRequest(baseUrl: string, cookiePair?: string, origin: string | null = baseUrl): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookiePair !== undefined) headers.Cookie = cookiePair;
  if (origin !== null) headers.Origin = origin;
  return fetch(`${baseUrl}/api/auth/logout`, { method: "POST", headers });
}

interface SessionCookie {
  readonly raw: string;
  readonly pair: string;
  readonly token: string;
}

function readSessionCookie(response: Response): SessionCookie {
  const setCookies = response.headers.getSetCookie();
  assert.equal(setCookies.length, 1);
  const raw = setCookies[0];
  assert.ok(raw);
  const pair = raw.split(";", 1)[0];
  assert.ok(pair);
  const [name, token, ...rest] = pair.split("=");
  assert.equal(name, SESSION_COOKIE_NAME);
  assert.equal(rest.length, 0);
  assert.match(token ?? "", /^[A-Za-z0-9_-]{43}$/);
  return { raw, pair, token: token as string };
}

function cookiePair(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}`;
}

async function sessionCount(): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM sessions");
  return Number(rows[0]?.total ?? 0);
}

test("AUTH-07: /api/auth/me 仅返回当前启用管理员的最小安全字段，缺失或失效会话统一 401", async () => {
  const rootId = await createAdmin("root", { displayName: "根管理员" });
  const editorId = await createAdmin("editor", { displayName: "编辑员", role: "subadmin" });

  await withAuthApp(
    async (base) => {
      const rootLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(rootLogin.status, 200);
      const rootCookie = readSessionCookie(rootLogin);

      const rootMe = await meRequest(base, rootCookie.pair);
      assert.equal(rootMe.status, 200);
      const rootBody = (await rootMe.json()) as { admin: Record<string, unknown> };
      assert.deepEqual(rootBody, {
        admin: { id: rootId, username: "root", displayName: "根管理员", role: "root" },
      });
      assert.deepEqual(Object.keys(rootBody.admin).sort(), [
        "displayName",
        "id",
        "role",
        "username",
      ]);
      assert.equal(JSON.stringify(rootBody).includes(rootCookie.token), false);
      assert.equal(JSON.stringify(rootBody).includes("password"), false);

      const editorLogin = await loginRequest(base, { username: "editor", password: VALID_PASSWORD });
      assert.equal(editorLogin.status, 200);
      const editorCookie = readSessionCookie(editorLogin);
      const editorMe = await meRequest(base, editorCookie.pair);
      assert.equal(editorMe.status, 200);
      assert.deepEqual(await editorMe.json(), {
        admin: { id: editorId, username: "editor", displayName: "编辑员", role: "subadmin" },
      });

      for (const cookie of [undefined, cookiePair("not-a-valid-token")]) {
        const response = cookie === undefined ? await meRequest(base) : await meRequest(base, cookie);
        assert.equal(response.status, 401);
        assert.equal(response.headers.getSetCookie().length, 0);
        assert.deepEqual(await response.json(), {
          error: { code: "UNAUTHENTICATED", message: "未登录或登录状态已失效，请重新登录" },
        });
      }

      // 恰好到期即失效，不返回任何管理员字段。
      await pool.execute("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", [
        new Date(FIXED_NOW.getTime()),
        hashSessionToken(rootCookie.token),
      ]);
      const expired = await meRequest(base, rootCookie.pair);
      assert.equal(expired.status, 401);
      assert.deepEqual(await expired.json(), {
        error: { code: "UNAUTHENTICATED", message: "未登录或登录状态已失效，请重新登录" },
      });
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-07: 退出仅删除当前会话并清除 Cookie，旧 Cookie 立即失效，其他登录仍可用", async () => {
  const adminId = await createAdmin("root", { displayName: "根管理员" });
  await withAuthApp(
    async (base) => {
      const firstLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(firstLogin.status, 200);
      const first = readSessionCookie(firstLogin);
      const secondLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(secondLogin.status, 200);
      const second = readSessionCookie(secondLogin);
      assert.notEqual(first.token, second.token);
      assert.equal(await sessionCount(), 2);

      const logout = await logoutRequest(base, first.pair);
      assert.equal(logout.status, 204);
      assert.equal(await logout.text(), "");
      const clearedCookies = logout.headers.getSetCookie();
      assert.equal(clearedCookies.length, 1);
      const clearedRaw = clearedCookies[0];
      assert.ok(clearedRaw);
      assert.equal(clearedRaw.split(";", 1)[0], `${SESSION_COOKIE_NAME}=`);
      assert.match(clearedRaw, /(?:^|;\s*)HttpOnly(?:;|$)/i);
      assert.match(clearedRaw, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
      assert.match(clearedRaw, /(?:^|;\s*)Path=\/(?:;|$)/i);
      assert.match(clearedRaw, /(?:^|;\s*)Expires=Thu, 01 Jan 1970 00:00:00 GMT(?:;|$)/i);
      assert.doesNotMatch(clearedRaw, /(?:^|;\s*)Max-Age=/i);
      assert.doesNotMatch(clearedRaw, /(?:^|;\s*)Secure(?:;|$)/i);

      const [rows] = await pool.query<RowDataPacket[]>("SELECT admin_id, token_hash FROM sessions");
      assert.equal(rows.length, 1);
      assert.equal(Number(rows[0]?.admin_id), adminId);
      assert.equal(rows[0]?.token_hash, hashSessionToken(second.token));
      assert.notEqual(rows[0]?.token_hash, hashSessionToken(first.token));

      const firstMe = await meRequest(base, first.pair);
      assert.equal(firstMe.status, 401);
      const firstLogoutAgain = await logoutRequest(base, first.pair);
      assert.equal(firstLogoutAgain.status, 401);
      assert.equal(firstLogoutAgain.headers.getSetCookie().length, 0);
      const secondMe = await meRequest(base, second.pair);
      assert.equal(secondMe.status, 200);

      const thirdLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(thirdLogin.status, 200);
      const third = readSessionCookie(thirdLogin);
      assert.notEqual(third.token, first.token);
      assert.equal((await meRequest(base, third.pair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-07: 退出接口需要有效会话和同源 Origin；拒绝时不删除会话也不清除 Cookie", async () => {
  await createAdmin("root");
  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);

      const missingOrigin = await logoutRequest(base, cookie.pair, null);
      assert.equal(missingOrigin.status, 403);
      assert.equal(missingOrigin.headers.getSetCookie().length, 0);
      assert.deepEqual(await missingOrigin.json(), {
        error: { code: "CROSS_ORIGIN_FORBIDDEN", message: "请求来源校验失败，已拒绝跨站请求" },
      });

      const wrongOrigin = await logoutRequest(base, cookie.pair, "http://evil.example");
      assert.equal(wrongOrigin.status, 403);
      assert.equal(wrongOrigin.headers.getSetCookie().length, 0);

      const anonymous = await logoutRequest(base, undefined);
      assert.equal(anonymous.status, 401);
      assert.equal(anonymous.headers.getSetCookie().length, 0);
      assert.deepEqual(await anonymous.json(), {
        error: { code: "UNAUTHENTICATED", message: "未登录或登录状态已失效，请重新登录" },
      });

      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookie.pair)).status, 200);
      const accepted = await logoutRequest(base, cookie.pair);
      assert.equal(accepted.status, 204);
      assert.equal(await sessionCount(), 0);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-07: cookieSecure=true 时退出 Cookie 的 Secure 属性随配置生效，其余固定属性不变", async () => {
  await createAdmin("root");
  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);
      const logout = await logoutRequest(base, cookie.pair);
      assert.equal(logout.status, 204);
      const cleared = logout.headers.getSetCookie();
      assert.equal(cleared.length, 1);
      const raw = cleared[0];
      assert.ok(raw);
      assert.match(raw, /(?:^|;\s*)Secure(?:;|$)/i);
      assert.match(raw, /(?:^|;\s*)HttpOnly(?:;|$)/i);
      assert.match(raw, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
      assert.match(raw, /(?:^|;\s*)Path=\/(?:;|$)/i);
      assert.match(raw, /(?:^|;\s*)Expires=Thu, 01 Jan 1970 00:00:00 GMT(?:;|$)/i);
    },
    { cookieSecure: true, now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-07: 删除会话失败返回安全 500，不清 Cookie，原会话仍可继续使用", async () => {
  const adminId = await createAdmin("root", { displayName: "根管理员" });
  const created = await createSession(pool, adminId, { now: FIXED_NOW });
  const sensitiveSql = "DELETE FROM sessions WHERE id = 1; password_hash = secret";
  const wrapper = {
    execute: async (sql: string, params?: unknown[]) => {
      if (/^\s*DELETE FROM sessions WHERE id = \?\s*$/.test(sql)) {
        throw new Error(`database exploded: ${sensitiveSql}`);
      }
      return pool.execute(sql, params);
    },
    getConnection: async () => pool.getConnection(),
  } as unknown as SetupStore;

  await withAuthApp(
    async (base) => {
      const response = await logoutRequest(base, cookiePair(created.token));
      assert.equal(response.status, 500);
      assert.equal(response.headers.getSetCookie().length, 0);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      assert.equal(text.includes("database exploded"), false);
      assert.equal(text.includes("DELETE FROM sessions"), false);
      assert.equal(text.includes(sensitiveSql), false);
      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookiePair(created.token))).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
    wrapper,
  );
});

test("AUTH-07: deleteSessionById 只删除指定主键会话、重复删除返回 false 并拒绝非法 ID", async () => {
  const adminId = await createAdmin("root");
  const first = await createSession(pool, adminId, { now: FIXED_NOW });
  const second = await createSession(pool, adminId, { now: FIXED_NOW });
  assert.equal(await deleteSessionById(pool, first.id), true);
  assert.equal(await deleteSessionById(pool, first.id), false);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT id FROM sessions");
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0]?.id), second.id);
  await assert.rejects(() => deleteSessionById(pool, 0), RangeError);
  assert.equal(await sessionCount(), 1);
});
