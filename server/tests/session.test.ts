import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { after, before, beforeEach, test } from "node:test";
import { Router } from "express";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import {
  clearSessionCookie,
  readSessionTokenFromRequest,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from "../src/services/session-cookie.js";
import {
  createSession,
  deleteExpiredSessions,
  deleteSessionByToken,
  deleteSessionsForAdmin,
  findSessionByToken,
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
  SESSION_LAST_SEEN_UPDATE_INTERVAL_MS,
  SESSION_TOKEN_PATTERN,
  SESSION_TTL_MS,
  startSessionCleanup,
  type SessionCleanupTimers,
  type SessionStore,
} from "../src/services/session.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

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

async function insertAdmin(username: string): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active)
     VALUES (?, ?, ?, 'subadmin', 1)`,
    [username, `测试管理员 ${username}`, "$scrypt$session-test-placeholder"],
  );
  return result.insertId;
}

interface StoredSessionRow extends RowDataPacket {
  admin_id: number | string;
  token_hash: string;
  expires_at: Date;
  created_at: Date;
  last_seen_at: Date;
}

async function readStoredSession(id: number): Promise<StoredSessionRow | undefined> {
  const [rows] = await pool.execute<StoredSessionRow[]>(
    "SELECT admin_id, token_hash, expires_at, created_at, last_seen_at FROM sessions WHERE id = ?",
    [id],
  );
  return rows[0];
}

async function countSessions(): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS total FROM sessions");
  return Number(rows[0]?.total ?? 0);
}

interface FakeInterval {
  callback: () => void;
  intervalMs: number;
  handle: symbol;
  cleared: boolean;
}

function createFakeTimers(): { timers: SessionCleanupTimers; intervals: FakeInterval[] } {
  const intervals: FakeInterval[] = [];
  const timers: SessionCleanupTimers = {
    setInterval(callback, intervalMs) {
      const handle = Symbol("fake-interval");
      intervals.push({ callback, intervalMs, handle, cleared: false });
      return handle;
    },
    clearInterval(handle) {
      const entry = intervals.find((candidate) => candidate.handle === handle);
      if (entry) entry.cleared = true;
    },
  };
  return { timers, intervals };
}

async function withCookieApp(
  token: string,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const router = Router();
  router.get("/cookie/insecure", (_request, response) => {
    setSessionCookie(response, token, false);
    response.status(204).end();
  });
  router.get("/cookie/secure", (_request, response) => {
    setSessionCookie(response, token, true);
    response.status(204).end();
  });
  router.get("/cookie/clear", (_request, response) => {
    clearSessionCookie(response, false);
    response.status(204).end();
  });
  router.get("/cookie/echo", (request, response) => {
    response.json({
      token: readSessionTokenFromRequest(request),
      cookies: request.cookies,
    });
  });

  const app = createApp({
    apiRouter: router,
    requestLog: () => undefined,
    errorLog: () => undefined,
  });
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test("AUTH-02 令牌：256 位随机 base64url，只以 SHA-256 十六进制摘要入库", () => {
  const tokens = Array.from({ length: 64 }, () => generateSessionToken());
  assert.equal(new Set(tokens).size, tokens.length);
  for (const token of tokens) {
    assert.equal(token.length, 43);
    assert.match(token, SESSION_TOKEN_PATTERN);
    assert.equal(Buffer.from(token, "base64url").length, 32);
    const digest = hashSessionToken(token);
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(digest, createHash("sha256").update(token, "utf8").digest("hex"));
    assert.notEqual(digest, token);
    assert.equal(isWellFormedSessionToken(token), true);
  }
  for (const malformed of ["", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)} `, null, 123, { length: 43 }]) {
    assert.equal(isWellFormedSessionToken(malformed), false);
  }
});

test("AUTH-02 createSession：只保存令牌哈希和绝对 UTC 过期时间，默认 7 天", async () => {
  const adminId = await insertAdmin("session-create");
  const now = new Date("2026-12-26T10:00:00.123Z");
  const created = await createSession(pool, adminId, { now });
  const stored = await readStoredSession(created.id);
  assert.ok(stored);
  assert.equal(Number(stored.admin_id), adminId);
  assert.equal(stored.token_hash, hashSessionToken(created.token));
  assert.notEqual(stored.token_hash, created.token);
  assert.equal(created.token.length, 43);
  assert.equal(created.expiresAt.toISOString(), new Date(now.getTime() + SESSION_TTL_MS).toISOString());
  assert.equal(stored.expires_at.toISOString(), created.expiresAt.toISOString());
  assert.equal(stored.created_at.toISOString(), now.toISOString());
  assert.equal(stored.last_seen_at.toISOString(), now.toISOString());
  assert.equal(created.createdAt.toISOString(), now.toISOString());
  assert.equal(created.lastSeenAt.toISOString(), now.toISOString());

  await assert.rejects(() => createSession(pool, 0, { now }), /管理员 ID/);
  await assert.rejects(() => createSession(pool, adminId, { now, ttlMs: 0 }), /有效期/);
});

test("AUTH-02 findSessionByToken：有效令牌命中；未知、畸形、恰好到期均拒绝", async () => {
  const adminId = await insertAdmin("session-find");
  const now = new Date("2026-12-26T10:00:00.000Z");
  const created = await createSession(pool, adminId, { now, ttlMs: 60_000 });

  const found = await findSessionByToken(pool, created.token, { now: new Date(now.getTime() + 59_999) });
  assert.ok(found);
  assert.equal(found.id, created.id);
  assert.equal(found.adminId, adminId);
  assert.equal(found.expiresAt.toISOString(), created.expiresAt.toISOString());
  assert.equal(await findSessionByToken(pool, generateSessionToken(), { now }), null);
  assert.equal(await findSessionByToken(pool, "not-a-session-token", { now }), null);
  assert.equal(await findSessionByToken(pool, created.token, { now: new Date(now.getTime() + 60_000) }), null);
});

test("AUTH-02 last_seen_at：每 60 秒最多更新一次，且不延长会话绝对过期时间", async () => {
  const adminId = await insertAdmin("session-seen");
  const now = new Date("2026-12-26T10:00:00.000Z");
  const created = await createSession(pool, adminId, { now, ttlMs: 10 * 60_000 });

  await findSessionByToken(pool, created.token, { now: new Date(now.getTime() + SESSION_LAST_SEEN_UPDATE_INTERVAL_MS - 1) });
  assert.equal((await readStoredSession(created.id))?.last_seen_at.toISOString(), now.toISOString());

  const firstTouch = new Date(now.getTime() + SESSION_LAST_SEEN_UPDATE_INTERVAL_MS);
  const touched = await findSessionByToken(pool, created.token, { now: firstTouch });
  assert.equal(touched?.lastSeenAt.toISOString(), firstTouch.toISOString());
  let stored = await readStoredSession(created.id);
  assert.equal(stored?.last_seen_at.toISOString(), firstTouch.toISOString());
  assert.equal(stored?.expires_at.toISOString(), created.expiresAt.toISOString());

  await findSessionByToken(pool, created.token, {
    now: new Date(firstTouch.getTime() + SESSION_LAST_SEEN_UPDATE_INTERVAL_MS - 1),
  });
  assert.equal((await readStoredSession(created.id))?.last_seen_at.toISOString(), firstTouch.toISOString());

  const secondTouch = new Date(now.getTime() + 2 * SESSION_LAST_SEEN_UPDATE_INTERVAL_MS);
  await findSessionByToken(pool, created.token, { now: secondTouch });
  stored = await readStoredSession(created.id);
  assert.equal(stored?.last_seen_at.toISOString(), secondTouch.toISOString());
  assert.equal(stored?.expires_at.toISOString(), created.expiresAt.toISOString());
  assert.equal(created.expiresAt.toISOString(), new Date(now.getTime() + 10 * 60_000).toISOString());
});

test("AUTH-02 撤销：删除单个令牌会话或某管理员的全部会话，不影响其他管理员", async () => {
  const firstAdmin = await insertAdmin("session-revoke-a");
  const secondAdmin = await insertAdmin("session-revoke-b");
  const now = new Date("2026-12-26T10:00:00.000Z");
  const first = await createSession(pool, firstAdmin, { now });
  const second = await createSession(pool, firstAdmin, { now });
  const other = await createSession(pool, secondAdmin, { now });

  assert.equal(await deleteSessionByToken(pool, "bad"), false);
  assert.equal(await deleteSessionByToken(pool, first.token), true);
  assert.equal(await deleteSessionByToken(pool, first.token), false);
  assert.equal(await findSessionByToken(pool, first.token, { now }), null);
  assert.ok(await findSessionByToken(pool, second.token, { now }));

  assert.equal(await deleteSessionsForAdmin(pool, firstAdmin), 1);
  assert.equal(await deleteSessionsForAdmin(pool, firstAdmin), 0);
  assert.equal(await findSessionByToken(pool, second.token, { now }), null);
  assert.ok(await findSessionByToken(pool, other.token, { now }));
});

test("AUTH-02 deleteExpiredSessions：到期即清理，仅清理过期会话", async () => {
  const adminId = await insertAdmin("session-expired");
  const now = new Date("2026-12-26T10:00:00.000Z");
  const expired = await createSession(pool, adminId, { now, ttlMs: 1_000 });
  const active = await createSession(pool, adminId, { now, ttlMs: 60_000 });

  assert.equal(await deleteExpiredSessions(pool, new Date(now.getTime() + 999)), 0);
  assert.equal(await deleteExpiredSessions(pool, new Date(now.getTime() + 1_000)), 1);
  assert.equal(await findSessionByToken(pool, expired.token, { now }), null);
  assert.ok(await findSessionByToken(pool, active.token, { now }));
});

test("AUTH-02 会话 Cookie：HttpOnly、SameSite=Lax、Path=/，Secure 只跟随 COOKIE_SECURE", async () => {
  const token = generateSessionToken();
  await withCookieApp(token, async (baseUrl) => {
    const insecure = await fetch(`${baseUrl}/api/cookie/insecure`);
    assert.equal(insecure.status, 204);
    const insecureCookies = insecure.headers.getSetCookie();
    assert.equal(insecureCookies.length, 1);
    const unsafeCookie = insecureCookies[0]!;
    assert.ok(unsafeCookie.startsWith(`${SESSION_COOKIE_NAME}=${token};`));
    assert.match(unsafeCookie, /;\s*Max-Age=604800(?:;|$)/);
    assert.match(unsafeCookie, /;\s*Path=\/(?:;|$)/);
    assert.match(unsafeCookie, /;\s*HttpOnly(?:;|$)/);
    assert.match(unsafeCookie, /;\s*SameSite=Lax(?:;|$)/);
    assert.doesNotMatch(unsafeCookie, /;\s*Secure(?:;|$)/i);

    const secure = await fetch(`${baseUrl}/api/cookie/secure`);
    assert.equal(secure.status, 204);
    const secureCookies = secure.headers.getSetCookie();
    assert.equal(secureCookies.length, 1);
    assert.match(secureCookies[0]!, /;\s*Secure(?:;|$)/);
    assert.match(secureCookies[0]!, /;\s*HttpOnly(?:;|$)/);

    const cleared = await fetch(`${baseUrl}/api/cookie/clear`);
    assert.equal(cleared.status, 204);
    const clearedCookies = cleared.headers.getSetCookie();
    assert.equal(clearedCookies.length, 1);
    const clearedCookie = clearedCookies[0]!;
    assert.ok(clearedCookie.startsWith(`${SESSION_COOKIE_NAME}=;`));
    assert.match(clearedCookie, /;\s*Expires=Thu, 01 Jan 1970 00:00:00 GMT(?:;|$)/i);
    assert.match(clearedCookie, /;\s*Path=\/(?:;|$)/);
    assert.match(clearedCookie, /;\s*HttpOnly(?:;|$)/);
    assert.match(clearedCookie, /;\s*SameSite=Lax(?:;|$)/);
    assert.ok(!clearedCookie.includes(token));
  });
});

test("AUTH-02 Cookie 解析：cookie-parser 提取会话名，缺失或畸形值返回 null", async () => {
  const token = generateSessionToken();
  await withCookieApp(token, async (baseUrl) => {
    const valid = await fetch(`${baseUrl}/api/cookie/echo`, {
      headers: { cookie: `theme=dark; ${SESSION_COOKIE_NAME}=${token}` },
    });
    assert.deepEqual(await valid.json(), {
      token,
      cookies: { theme: "dark", [SESSION_COOKIE_NAME]: token },
    });

    const invalid = await fetch(`${baseUrl}/api/cookie/echo`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=short` },
    });
    assert.equal((await invalid.json() as { token: unknown }).token, null);

    const missing = await fetch(`${baseUrl}/api/cookie/echo`);
    assert.equal((await missing.json() as { token: unknown }).token, null);
  });
});

test("AUTH-02 过期清理任务：启动立即清理、按周期再次清理、stop 幂等并清除定时器", async () => {
  const adminId = await insertAdmin("session-cleanup");
  const now = new Date("2026-12-26T10:00:00.000Z");
  const expired = await createSession(pool, adminId, { now: new Date(now.getTime() - 2_000), ttlMs: 1_000 });
  const active = await createSession(pool, adminId, { now, ttlMs: 60_000 });
  let currentNow = now;
  const { timers, intervals } = createFakeTimers();
  const logs: string[] = [];
  const task = startSessionCleanup(pool, {
    intervalMs: 123_456,
    now: () => currentNow,
    log: (message) => logs.push(message),
    timers,
  });

  assert.equal(intervals.length, 1);
  assert.equal(intervals[0]!.intervalMs, 123_456);
  assert.equal(task.intervalMs, 123_456);
  await task.runNow();
  assert.equal(await countSessions(), 1);
  assert.equal(await findSessionByToken(pool, expired.token, { now }), null);
  assert.ok(await findSessionByToken(pool, active.token, { now }));

  currentNow = new Date(now.getTime() + 60_000);
  intervals[0]!.callback();
  await task.runNow();
  assert.equal(await countSessions(), 0);

  await task.stop();
  await task.stop();
  assert.equal(intervals[0]!.cleared, true);
  intervals[0]!.callback();
  await task.runNow();
  assert.deepEqual(logs, []);
});

test("AUTH-02 过期清理任务：合并并发触发、失败只记录固定安全提示、stop 等待在途执行", async () => {
  let executeCalls = 0;
  let releaseExecution: (() => void) | undefined;
  const blockedStore = {
    execute: () => {
      executeCalls += 1;
      return new Promise((resolve) => {
        releaseExecution = () => resolve([{ affectedRows: 0 }, []]);
      });
    },
  } as unknown as SessionStore;
  const { timers, intervals } = createFakeTimers();
  const task = startSessionCleanup(blockedStore, { timers, log: () => undefined });

  assert.equal(executeCalls, 1);
  const first = task.runNow();
  const second = task.runNow();
  assert.strictEqual(first, second);
  assert.equal(executeCalls, 1);
  const stopping = task.stop();
  assert.equal(intervals[0]!.cleared, true);
  releaseExecution?.();
  await Promise.all([first, stopping]);
  await task.stop();
  assert.equal(executeCalls, 1);

  const failingStore = {
    execute: async () => {
      throw new Error("database is unavailable");
    },
  } as unknown as SessionStore;
  const failingTimers = createFakeTimers();
  const logs: string[] = [];
  const failingTask = startSessionCleanup(failingStore, {
    timers: failingTimers.timers,
    log: (message) => logs.push(message),
  });
  await failingTask.runNow();
  await failingTask.stop();
  assert.deepEqual(logs, ["清理过期会话失败"]);
  assert.equal(failingTimers.intervals[0]!.cleared, true);
});
