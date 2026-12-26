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
import { hashPassword, verifyPassword } from "../src/services/password.js";
import {
  changeOwnPassword,
  CurrentPasswordIncorrectError,
} from "../src/services/password-change.js";
import { createSession, hashSessionToken } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import type { SetupStore } from "../src/services/setup.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let validPasswordHash: string;

const VALID_PASSWORD = "MediaLattice current password 2026";
const NEW_PASSWORD = "MediaLattice new password 2026";
const OTHER_NEW_PASSWORD = "MediaLattice another password 2026";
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

function passwordRequest(
  baseUrl: string,
  cookiePair?: string,
  body: unknown = {},
  origin: string | null = baseUrl,
): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cookiePair !== undefined) headers.Cookie = cookiePair;
  if (origin !== null) headers.Origin = origin;
  return fetch(`${baseUrl}/api/auth/password`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

function meRequest(baseUrl: string, cookiePair?: string): Promise<Response> {
  return fetch(`${baseUrl}/api/auth/me`, {
    headers: cookiePair === undefined ? {} : { Cookie: cookiePair },
  });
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

function assertClearedSessionCookie(raw: string, secure = false): void {
  assert.equal(raw.split(";", 1)[0], `${SESSION_COOKIE_NAME}=`);
  assert.match(raw, /(?:^|;\s*)HttpOnly(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)Path=\/(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)Expires=Thu, 01 Jan 1970 00:00:00 GMT(?:;|$)/i);
  assert.doesNotMatch(raw, /(?:^|;\s*)Max-Age=/i);
  if (secure) {
    assert.match(raw, /(?:^|;\s*)Secure(?:;|$)/i);
  } else {
    assert.doesNotMatch(raw, /(?:^|;\s*)Secure(?:;|$)/i);
  }
}

async function sessionCount(): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM sessions");
  return Number(rows[0]?.total ?? 0);
}

async function passwordHashOf(adminId: number): Promise<string> {
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT password_hash FROM admins WHERE id = ?",
    [adminId],
  );
  const hash = rows[0]?.password_hash;
  assert.equal(typeof hash, "string");
  return hash as string;
}

test("AUTH-08: root 改密成功后旧密码、旧会话与旧 Cookie 失效，新密码可登录", async () => {
  const rootId = await createAdmin("root", { displayName: "根管理员" });
  const oldHash = await passwordHashOf(rootId);

  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);
      assert.equal((await meRequest(base, cookie.pair)).status, 200);

      const wrong = await passwordRequest(base, cookie.pair, {
        currentPassword: "definitely not the current password",
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(wrong.status, 400);
      assert.deepEqual(await wrong.json(), {
        error: { code: "CURRENT_PASSWORD_INCORRECT", message: "当前密码不正确" },
      });
      assert.equal(wrong.headers.getSetCookie().length, 0);
      assert.equal(await passwordHashOf(rootId), oldHash);
      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookie.pair)).status, 200);

      const changed = await passwordRequest(base, cookie.pair, {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(changed.status, 204);
      assert.equal(await changed.text(), "");
      const cleared = changed.headers.getSetCookie();
      assert.equal(cleared.length, 1);
      assert.ok(cleared[0]);
      assertClearedSessionCookie(cleared[0]);

      const newHash = await passwordHashOf(rootId);
      assert.notEqual(newHash, oldHash);
      assert.equal(newHash === NEW_PASSWORD || newHash.includes(NEW_PASSWORD), false);
      assert.equal(await verifyPassword(NEW_PASSWORD, newHash), true);
      assert.equal(await verifyPassword(VALID_PASSWORD, newHash), false);
      assert.equal(await sessionCount(), 0);

      assert.equal((await meRequest(base, cookie.pair)).status, 401);
      const oldLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(oldLogin.status, 401);
      const newLogin = await loginRequest(base, { username: "root", password: NEW_PASSWORD });
      assert.equal(newLogin.status, 200);
      const newCookie = readSessionCookie(newLogin);
      assert.equal((await meRequest(base, newCookie.pair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-08: 子管理员可修改自己的密码，只撤销该账号全部会话，不影响 root", async () => {
  const rootId = await createAdmin("root", { displayName: "根管理员" });
  const editorId = await createAdmin("editor", { displayName: "编辑员", role: "subadmin" });
  const rootHashBefore = await passwordHashOf(rootId);

  await withAuthApp(
    async (base) => {
      const rootLogin = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(rootLogin.status, 200);
      const rootCookie = readSessionCookie(rootLogin);
      const editorLoginOne = await loginRequest(base, {
        username: "editor",
        password: VALID_PASSWORD,
      });
      const editorLoginTwo = await loginRequest(base, {
        username: "editor",
        password: VALID_PASSWORD,
      });
      assert.equal(editorLoginOne.status, 200);
      assert.equal(editorLoginTwo.status, 200);
      const editorCookieOne = readSessionCookie(editorLoginOne);
      const editorCookieTwo = readSessionCookie(editorLoginTwo);
      assert.equal(await sessionCount(), 3);

      const changed = await passwordRequest(base, editorCookieOne.pair, {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(changed.status, 204);
      assert.equal(changed.headers.getSetCookie().length, 1);
      assert.equal(await sessionCount(), 1);
      const [rows] = await pool.query<RowDataPacket[]>("SELECT admin_id FROM sessions");
      assert.equal(Number(rows[0]?.admin_id), rootId);

      assert.equal((await meRequest(base, editorCookieOne.pair)).status, 401);
      assert.equal((await meRequest(base, editorCookieTwo.pair)).status, 401);
      assert.equal((await meRequest(base, rootCookie.pair)).status, 200);
      assert.equal(await passwordHashOf(rootId), rootHashBefore);
      assert.equal(await verifyPassword(NEW_PASSWORD, await passwordHashOf(editorId)), true);

      const oldLogin = await loginRequest(base, { username: "editor", password: VALID_PASSWORD });
      assert.equal(oldLogin.status, 401);
      const newLogin = await loginRequest(base, { username: "editor", password: NEW_PASSWORD });
      assert.equal(newLogin.status, 200);
      assert.equal((await meRequest(base, readSessionCookie(newLogin).pair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-08: 改密输入校验在写库前完成，失败不改变哈希、会话或 Cookie", async () => {
  const rootId = await createAdmin("root");
  const hashBefore = await passwordHashOf(rootId);

  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);

      const cases: ReadonlyArray<readonly [string, unknown, string]> = [
        ["非对象请求体", [], "INVALID_BODY"],
        ["缺少当前密码", {}, "CURRENT_PASSWORD_REQUIRED"],
        ["新密码过短", {
          currentPassword: VALID_PASSWORD,
          newPassword: "short",
          confirmPassword: "short",
        }, "PASSWORD_TOO_SHORT"],
        ["新密码过长", {
          currentPassword: VALID_PASSWORD,
          newPassword: "x".repeat(129),
          confirmPassword: "x".repeat(129),
        }, "PASSWORD_TOO_LONG"],
        ["新密码不是字符串", {
          currentPassword: VALID_PASSWORD,
          newPassword: 42,
          confirmPassword: 42,
        }, "PASSWORD_REQUIRED"],
        ["确认密码不一致", {
          currentPassword: VALID_PASSWORD,
          newPassword: NEW_PASSWORD,
          confirmPassword: "MediaLattice different 2026",
        }, "PASSWORD_MISMATCH"],
        ["缺少确认密码", {
          currentPassword: VALID_PASSWORD,
          newPassword: NEW_PASSWORD,
        }, "PASSWORD_MISMATCH"],
        ["当前密码过长", {
          currentPassword: "y".repeat(129),
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        }, "CURRENT_PASSWORD_INCORRECT"],
      ];

      for (const [label, body, expectedCode] of cases) {
        const response = await passwordRequest(base, cookie.pair, body);
        assert.equal(response.status, 400, label);
        const responseBody = (await response.json()) as {
          error?: { code?: string; message?: string };
        };
        assert.equal(responseBody.error?.code, expectedCode, label);
        assert.equal(response.headers.getSetCookie().length, 0, label);
      }

      assert.equal(await passwordHashOf(rootId), hashBefore);
      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookie.pair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-08: 改密要求已认证会话与同源 Origin，被拒时旧会话与密码都不变", async () => {
  const rootId = await createAdmin("root");
  const hashBefore = await passwordHashOf(rootId);

  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);
      const body = {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      };

      const missingOrigin = await passwordRequest(base, cookie.pair, body, null);
      assert.equal(missingOrigin.status, 403);
      assert.deepEqual(await missingOrigin.json(), {
        error: { code: "CROSS_ORIGIN_FORBIDDEN", message: "请求来源校验失败，已拒绝跨站请求" },
      });
      assert.equal(missingOrigin.headers.getSetCookie().length, 0);

      const wrongOrigin = await passwordRequest(
        base,
        cookie.pair,
        body,
        "http://evil.example",
      );
      assert.equal(wrongOrigin.status, 403);
      assert.equal(wrongOrigin.headers.getSetCookie().length, 0);

      const anonymous = await passwordRequest(base, undefined, body);
      assert.equal(anonymous.status, 401);
      assert.deepEqual(await anonymous.json(), {
        error: { code: "UNAUTHENTICATED", message: "未登录或登录状态已失效，请重新登录" },
      });
      assert.equal(anonymous.headers.getSetCookie().length, 0);

      assert.equal(await passwordHashOf(rootId), hashBefore);
      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookie.pair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-08: cookieSecure=true 时改密成功清除 Cookie 的 Secure 属性随配置生效", async () => {
  await createAdmin("root");
  await withAuthApp(
    async (base) => {
      const login = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(login.status, 200);
      const cookie = readSessionCookie(login);
      assert.match(cookie.raw, /(?:^|;\s*)Secure(?:;|$)/i);

      const changed = await passwordRequest(base, cookie.pair, {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(changed.status, 204);
      const cleared = changed.headers.getSetCookie();
      assert.equal(cleared.length, 1);
      assert.ok(cleared[0]);
      assertClearedSessionCookie(cleared[0], true);
    },
    { cookieSecure: true, now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-08: 同一旧密码的两个并发改密只有一个成功，后到者提交前发现哈希已变化", async () => {
  const rootId = await createAdmin("root");
  const firstSession = await createSession(pool, rootId, { now: FIXED_NOW });
  const secondSession = await createSession(pool, rootId, { now: FIXED_NOW });
  assert.notEqual(firstSession.id, secondSession.id);

  const results = await Promise.allSettled([
    changeOwnPassword(pool, rootId, VALID_PASSWORD, NEW_PASSWORD),
    changeOwnPassword(pool, rootId, VALID_PASSWORD, OTHER_NEW_PASSWORD),
  ]);
  const fulfilled = results.filter(
    (result): result is PromiseFulfilledResult<{ revokedSessions: number }> =>
      result.status === "fulfilled",
  );
  const rejected = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.ok(rejected[0]?.reason instanceof CurrentPasswordIncorrectError);
  assert.equal(fulfilled[0]?.value.revokedSessions, 2);

  const winnerPassword = results[0]?.status === "fulfilled" ? NEW_PASSWORD : OTHER_NEW_PASSWORD;
  const loserPassword = results[0]?.status === "fulfilled" ? OTHER_NEW_PASSWORD : NEW_PASSWORD;
  const newHash = await passwordHashOf(rootId);
  assert.equal(await verifyPassword(winnerPassword, newHash), true);
  assert.equal(await verifyPassword(loserPassword, newHash), false);
  assert.equal(await verifyPassword(VALID_PASSWORD, newHash), false);
  assert.equal(await sessionCount(), 0);
});

test("AUTH-08: 会话撤销失败时事务回滚，密码保持原哈希且旧会话仍可用", async () => {
  const rootId = await createAdmin("root");
  const oldHash = await passwordHashOf(rootId);
  const created = await createSession(pool, rootId, { now: FIXED_NOW });
  const cookiePair = `${SESSION_COOKIE_NAME}=${created.token}`;
  const sensitiveSql = "DELETE FROM sessions WHERE admin_id = 1; password_hash = secret";
  const wrapper = {
    execute: async (sql: string, params?: unknown[]) => pool.execute(sql, params),
    getConnection: async () => {
      const connection = await pool.getConnection();
      return new Proxy(connection, {
        get(target, property, receiver) {
          if (property === "execute") {
            return async (sql: string, params?: unknown[]) => {
              if (/^\s*DELETE FROM sessions WHERE admin_id = \?\s*$/.test(sql)) {
                throw new Error(`database exploded: ${sensitiveSql}`);
              }
              return target.execute(sql, params);
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  } as unknown as SetupStore;

  await withAuthApp(
    async (base) => {
      const response = await passwordRequest(base, cookiePair, {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(response.status, 500);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      assert.equal(text.includes("database exploded"), false);
      assert.equal(text.includes("DELETE FROM sessions"), false);
      assert.equal(text.includes(sensitiveSql), false);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal(await passwordHashOf(rootId), oldHash);
      assert.equal(await verifyPassword(VALID_PASSWORD, oldHash), true);
      assert.equal(await sessionCount(), 1);
      assert.equal((await meRequest(base, cookiePair)).status, 200);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
    wrapper,
  );
  assert.equal(hashSessionToken(created.token).length, 64);
});

test("AUTH-08: 认证后被停用的账号无法改密，服务映射为统一 401 且不泄密", async () => {
  const rootId = await createAdmin("root");
  const oldHash = await passwordHashOf(rootId);
  const created = await createSession(pool, rootId, { now: FIXED_NOW });
  const cookiePair = `${SESSION_COOKIE_NAME}=${created.token}`;
  const wrapper = {
    execute: async (sql: string, params?: unknown[]) => {
      if (/^\s*SELECT password_hash, is_active FROM admins WHERE id = \? LIMIT 1\s*$/.test(sql)) {
        return [[{ password_hash: oldHash, is_active: 0 }], []];
      }
      return pool.execute(sql, params);
    },
    getConnection: async () => pool.getConnection(),
  } as unknown as SetupStore;

  await withAuthApp(
    async (base) => {
      const response = await passwordRequest(base, cookiePair, {
        currentPassword: VALID_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), {
        error: { code: "UNAUTHENTICATED", message: "未登录或登录状态已失效，请重新登录" },
      });
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.equal(await passwordHashOf(rootId), oldHash);
      assert.equal(await sessionCount(), 1);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
    wrapper,
  );
});
