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
import { hashSessionToken, SESSION_TTL_MS } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import type { LoginRateLimiterOptions } from "../src/services/login-rate-limit.js";
import type { SetupStore } from "../src/services/setup.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let validPasswordHash: string;

const VALID_PASSWORD = "MediaLattice login password 2026";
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
  options: { readonly displayName?: string; readonly role?: "root" | "subadmin"; readonly active?: boolean } = {},
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [
      username,
      options.displayName ?? username,
      validPasswordHash,
      options.role ?? (username === "root" ? "root" : "subadmin"),
      options.active === false ? 0 : 1,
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

interface LoginAppOptions {
  readonly cookieSecure?: boolean;
  readonly now?: () => Date;
  readonly loginRateLimit?: Omit<LoginRateLimiterOptions, "now">;
}

async function withLoginApp(
  run: (baseUrl: string) => Promise<void>,
  options: LoginAppOptions = {},
  store: SetupStore = pool,
): Promise<void> {
  const router = createApiRouter(store, {
    ...(options.cookieSecure === undefined ? {} : { cookieSecure: options.cookieSecure }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.loginRateLimit === undefined ? {} : { loginRateLimit: options.loginRateLimit }),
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

function assertFixedSessionCookieAttributes(raw: string): void {
  assert.match(raw, /(?:^|;\s*)HttpOnly(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)Path=\/(?:;|$)/i);
  assert.match(raw, /(?:^|;\s*)Max-Age=604800(?:;|$)/i);
}

interface ErrorBody {
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown };
}

interface AdminRow extends RowDataPacket {
  last_login_at: Date | string | null;
}

interface SessionRow extends RowDataPacket {
  admin_id: number | string;
  token_hash: string;
  expires_at: Date | string;
  created_at: Date | string;
  last_seen_at: Date | string;
}

async function countRows(table: "sessions"): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM ${table}`);
  return Number(rows[0]?.total ?? 0);
}

test("AUTH-06: 成功登录返回安全管理员资料、设置会话 Cookie、更新 last_login_at 且数据库只存令牌摘要", async () => {
  const adminId = await createAdmin("root", { displayName: "根管理员" });
  let baseUrl = "";
  await withLoginApp(
    async (base) => {
      baseUrl = base;
      const response = await loginRequest(base, { username: "  root  ", password: VALID_PASSWORD });
      assert.equal(response.status, 200);
      const cookie = readSessionCookie(response);
      assertFixedSessionCookieAttributes(cookie.raw);
      assert.doesNotMatch(cookie.raw, /(?:^|;\s*)Secure(?:;|$)/i);

      const body = (await response.json()) as { admin: Record<string, unknown> };
      assert.deepEqual(body, {
        admin: { id: adminId, username: "root", displayName: "根管理员", role: "root" },
      });
      const bodyText = JSON.stringify(body);
      assert.equal(bodyText.includes(VALID_PASSWORD), false);
      assert.equal(bodyText.includes("passwordHash"), false);
      assert.equal(bodyText.includes(cookie.token), false);

      const [admins] = await pool.execute<AdminRow[]>(
        "SELECT last_login_at FROM admins WHERE id = ?",
        [adminId],
      );
      assert.ok(admins[0]?.last_login_at);
      assert.equal(new Date(admins[0].last_login_at).getTime(), FIXED_NOW.getTime());

      const [sessions] = await pool.execute<SessionRow[]>(
        "SELECT admin_id, token_hash, expires_at, created_at, last_seen_at FROM sessions",
      );
      assert.equal(sessions.length, 1);
      const session = sessions[0];
      assert.ok(session);
      assert.equal(Number(session.admin_id), adminId);
      assert.equal(session.token_hash, hashSessionToken(cookie.token));
      assert.notEqual(session.token_hash, cookie.token);
      assert.equal(new Date(session.expires_at).getTime(), FIXED_NOW.getTime() + SESSION_TTL_MS);
      assert.equal(new Date(session.created_at).getTime(), FIXED_NOW.getTime());
      assert.equal(new Date(session.last_seen_at).getTime(), FIXED_NOW.getTime());

      const authenticatedProbe = await fetch(`${base}/api/not-there`, {
        headers: { Cookie: cookie.pair },
      });
      assert.equal(authenticatedProbe.status, 404);
      const anonymousProbe = await fetch(`${base}/api/not-there`);
      assert.equal(anonymousProbe.status, 401);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
  );
  assert.notEqual(baseUrl, "");
});

test("AUTH-06: 登录输入缺失、类型错误或超长统一 400，不查询账号、不写登录时间也不创建会话", async () => {
  const adminId = await createAdmin("root");
  await withLoginApp(async (base) => {
    const invalidBodies: readonly unknown[] = [
      [],
      {},
      { username: "", password: VALID_PASSWORD },
      { username: "   ", password: VALID_PASSWORD },
      { username: "root", password: "" },
      { username: "root", password: 123 },
      { username: 123, password: VALID_PASSWORD },
      { username: "u".repeat(65), password: VALID_PASSWORD },
      { username: "root", password: "p".repeat(129) },
    ];
    for (const body of invalidBodies) {
      const response = await loginRequest(base, body);
      assert.equal(response.status, 400);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.deepEqual(await response.json(), {
        error: { code: "INVALID_LOGIN_INPUT", message: "请输入有效的用户名和密码" },
      });
    }
  });
  const [admins] = await pool.execute<AdminRow[]>(
    "SELECT last_login_at FROM admins WHERE id = ?",
    [adminId],
  );
  assert.equal(admins[0]?.last_login_at ?? null, null);
  assert.equal(await countRows("sessions"), 0);
});

test("AUTH-06: 不存在的用户名、错误密码与停用账号返回同一种 401，不设置 Cookie 且不更新登录时间", async () => {
  const activeId = await createAdmin("root");
  const inactiveId = await createAdmin("dormant", { active: false });
  const attempts = [
    { username: "root", password: "wrong but valid-looking password" },
    { username: "nobody", password: "wrong but valid-looking password" },
    { username: "dormant", password: VALID_PASSWORD },
  ];

  await withLoginApp(async (base) => {
    for (const attempt of attempts) {
      const response = await loginRequest(base, attempt);
      assert.equal(response.status, 401);
      assert.equal(response.headers.getSetCookie().length, 0);
      assert.deepEqual(await response.json(), {
        error: { code: "INVALID_CREDENTIALS", message: "用户名或密码错误" },
      });
    }
  }, { now: () => new Date(FIXED_NOW.getTime()) });

  const [admins] = await pool.execute<AdminRow[]>(
    "SELECT id, last_login_at FROM admins WHERE id IN (?, ?) ORDER BY id",
    [activeId, inactiveId],
  );
  assert.equal(admins.length, 2);
  assert.equal(admins[0]?.last_login_at ?? null, null);
  assert.equal(admins[1]?.last_login_at ?? null, null);
  assert.equal(await countRows("sessions"), 0);
});

test("AUTH-06: 同一 IP+用户名 15 分钟内最多失败 5 次，第 6 次正确密码也 429，其他用户名不受影响且窗口到期恢复", async () => {
  await createAdmin("root");
  const otherId = await createAdmin("viewer", { role: "subadmin" });
  const startMs = FIXED_NOW.getTime();
  let currentNow = new Date(startMs);

  await withLoginApp(
    async (base) => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const response = await loginRequest(base, {
          username: "root",
          password: "wrong but valid-looking password",
        });
        assert.equal(response.status, 401);
      }

      currentNow = new Date(startMs + 60_000);
      const blocked = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(blocked.status, 429);
      assert.equal(blocked.headers.get("retry-after"), "840");
      assert.equal(blocked.headers.getSetCookie().length, 0);
      const blockedBody = (await blocked.json()) as ErrorBody;
      assert.equal(blockedBody.error.code, "LOGIN_RATE_LIMITED");
      assert.equal(blockedBody.error.message, "登录失败次数过多，请稍后再试");
      assert.deepEqual(blockedBody.error.details, { retryAfterSeconds: 840 });

      const other = await loginRequest(base, { username: "viewer", password: VALID_PASSWORD });
      assert.equal(other.status, 200);
      const otherBody = (await other.json()) as { admin: Record<string, unknown> };
      assert.deepEqual(otherBody, {
        admin: { id: otherId, username: "viewer", displayName: "viewer", role: "subadmin" },
      });
      assert.equal(other.headers.getSetCookie().length, 1);

      // 同一用户名仅大小写/首尾空白不同仍是同一个限流键。
      const sameKeyVariant = await loginRequest(base, { username: "  ROOT  ", password: VALID_PASSWORD });
      assert.equal(sameKeyVariant.status, 429);
      assert.equal(sameKeyVariant.headers.getSetCookie().length, 0);

      const [sessions] = await pool.execute<SessionRow[]>("SELECT admin_id FROM sessions");
      assert.equal(sessions.length, 1);
      assert.equal(Number(sessions[0]?.admin_id), otherId);

      // 恰好到 15 分钟边界时旧失败记录失效，可以重新尝试并成功登录。
      currentNow = new Date(startMs + 15 * 60 * 1000);
      const recovered = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(recovered.status, 200);
      assert.equal(recovered.headers.getSetCookie().length, 1);
    },
    { now: () => new Date(currentNow.getTime()) },
  );
});

test("AUTH-06: 成功登录清除该键失败计数；阈值和窗口可集中覆盖且默认值仍为 5 次/15 分钟", async () => {
  await createAdmin("root");
  const startMs = FIXED_NOW.getTime();
  let currentNow = new Date(startMs);

  await withLoginApp(
    async (base) => {
      const wrong = () =>
        loginRequest(base, { username: "root", password: "wrong but valid-looking password" });

      let response = await wrong();
      assert.equal(response.status, 401);
      currentNow = new Date(startMs + 1_000);
      response = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(response.status, 200);

      // 若成功登录没有清零，下面第二次失败就会达到旧计数上限而被 429。
      response = await wrong();
      assert.equal(response.status, 401);
      response = await wrong();
      assert.equal(response.status, 401);
      response = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(response.status, 429);

      currentNow = new Date(currentNow.getTime() + 10_000);
      response = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(response.status, 200);
    },
    {
      now: () => new Date(currentNow.getTime()),
      loginRateLimit: { maxFailures: 2, windowMs: 10_000 },
    },
  );
});

test("AUTH-06: cookieSecure=true 时登录 Cookie 带 Secure，其余固定属性保持一致", async () => {
  await createAdmin("root");
  await withLoginApp(
    async (base) => {
      const response = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(response.status, 200);
      const cookie = readSessionCookie(response);
      assertFixedSessionCookieAttributes(cookie.raw);
      assert.match(cookie.raw, /(?:^|;\s*)Secure(?:;|$)/i);
    },
    { cookieSecure: true, now: () => new Date(FIXED_NOW.getTime()) },
  );
});

test("AUTH-06: 登录存储异常返回统一安全 500，不设置 Cookie 也不泄露 SQL 或底层错误", async () => {
  const sensitiveSql = "SELECT password_hash FROM admins WHERE username = 'root'";
  const brokenStore = {
    execute: async () => {
      throw new Error(`database exploded: ${sensitiveSql}`);
    },
    getConnection: async () => {
      throw new Error(`database exploded: ${sensitiveSql}`);
    },
  } as unknown as SetupStore;

  await withLoginApp(
    async (base) => {
      const response = await loginRequest(base, { username: "root", password: VALID_PASSWORD });
      assert.equal(response.status, 500);
      assert.equal(response.headers.getSetCookie().length, 0);
      const text = await response.text();
      assert.deepEqual(JSON.parse(text), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      assert.equal(text.includes("database exploded"), false);
      assert.equal(text.includes(sensitiveSql), false);
      assert.equal(text.includes(VALID_PASSWORD), false);
    },
    { now: () => new Date(FIXED_NOW.getTime()) },
    brokenStore,
  );
});
