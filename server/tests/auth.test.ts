import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, beforeEach, test } from "node:test";
import { Router } from "express";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import {
  AUTHENTICATED_REQUIRED_CODE,
  AUTHENTICATED_REQUIRED_MESSAGE,
  ROOT_REQUIRED_CODE,
  ROOT_REQUIRED_MESSAGE,
  createAuthGuards,
  type AuthStore,
} from "../src/middleware/auth.js";
import {
  PUBLIC_API_ROUTES,
  createApiAccessGate,
} from "../src/middleware/api-access.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { createSession, generateSessionToken } from "../src/services/session.js";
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

const fixedNow = new Date("2026-12-26T08:00:00.000Z");

async function insertAdmin(
  username: string,
  role: "root" | "subadmin" = "subadmin",
  isActive: 0 | 1 = 1,
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active)
     VALUES (?, ?, ?, ?, ?)`,
    [username, `测试管理员 ${username}`, "$scrypt$auth-test-placeholder", role, isActive],
  );
  return result.insertId;
}

interface AppTestOptions {
  withGate?: boolean;
  store?: AuthStore;
  now?: () => Date;
}

async function withApiApp(
  router: Router,
  run: (baseUrl: string) => Promise<void>,
  options: AppTestOptions = {},
): Promise<void> {
  const useGate = options.withGate ?? true;
  const app = createApp({
    apiRouter: router,
    requestLog: () => {},
    errorLog: () => {},
    ...(useGate
      ? {
          apiAccessGate: createApiAccessGate({
            store: options.store ?? pool,
            ...(options.now ? { now: options.now } : {}),
          }),
        }
      : {}),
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
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function cookie(token: string): { Cookie: string } {
  return { Cookie: `${SESSION_COOKIE_NAME}=${token}` };
}

function expectUnauthenticated(body: unknown): void {
  assert.deepEqual(body, {
    error: { code: AUTHENTICATED_REQUIRED_CODE, message: AUTHENTICATED_REQUIRED_MESSAGE },
  });
}

test("AUTH-03: 有效会话只注入最小安全身份上下文，不返回密码哈希或令牌", async () => {
  const adminId = await insertAdmin("auth-valid");
  const session = await createSession(pool, adminId, { now: fixedNow });
  const guards = createAuthGuards({ store: pool, now: () => fixedNow });
  const router = Router();
  router.get("/protected/me", guards.requireAuth, (req, res) => {
    res.json({ auth: req.auth });
  });

  await withApiApp(
    router,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/protected/me`, {
        headers: cookie(session.token),
      });
      assert.equal(response.status, 200);
      const raw = await response.text();
      assert.deepEqual(JSON.parse(raw), {
        auth: {
          admin: {
            id: adminId,
            username: "auth-valid",
            displayName: "测试管理员 auth-valid",
            role: "subadmin",
          },
          sessionId: session.id,
          expiresAt: session.expiresAt.toISOString(),
        },
      });
      assert.equal(raw.includes("$scrypt$"), false);
      assert.equal(raw.includes(session.token), false);
      assert.equal(raw.includes("password"), false);
    },
    { withGate: false },
  );
});

test("AUTH-03: root 守卫矩阵——未认证 401、子管理员 403、已认证 root 200", async () => {
  const rootId = await insertAdmin("root", "root");
  const subadminId = await insertAdmin("auth-subadmin");
  const rootSession = await createSession(pool, rootId, { now: fixedNow });
  const subadminSession = await createSession(pool, subadminId, { now: fixedNow });
  const guards = createAuthGuards({ store: pool, now: () => fixedNow });
  let reusedHits = 0;
  let directHits = 0;
  const router = Router();
  router.get("/protected/root-reuse", guards.requireAuth, guards.requireRoot, (_req, res) => {
    reusedHits += 1;
    res.json({ ok: true });
  });
  router.get("/protected/root-direct", guards.requireRoot, (_req, res) => {
    directHits += 1;
    res.json({ ok: true });
  });

  await withApiApp(
    router,
    async (baseUrl) => {
      for (const path of ["/api/protected/root-reuse", "/api/protected/root-direct"]) {
        const unauthenticated = await fetch(`${baseUrl}${path}`);
        assert.equal(unauthenticated.status, 401);
        expectUnauthenticated(await unauthenticated.json());

        const forbidden = await fetch(`${baseUrl}${path}`, {
          headers: cookie(subadminSession.token),
        });
        assert.equal(forbidden.status, 403);
        assert.deepEqual(await forbidden.json(), {
          error: { code: ROOT_REQUIRED_CODE, message: ROOT_REQUIRED_MESSAGE },
        });

        const allowed = await fetch(`${baseUrl}${path}`, {
          headers: cookie(rootSession.token),
        });
        assert.equal(allowed.status, 200);
        assert.deepEqual(await allowed.json(), { ok: true });
      }
      assert.equal(reusedHits, 1);
      assert.equal(directHits, 1);
    },
    { withGate: false },
  );
});

test("AUTH-03: 缺失、畸形、未知和恰好到期的会话统一 401 且不进入处理器", async () => {
  const adminId = await insertAdmin("auth-invalid");
  const unknownToken = generateSessionToken();
  const malformedToken = "not-a-session-token";
  const expired = await createSession(pool, adminId, {
    now: new Date(fixedNow.getTime() - 1000),
    ttlMs: 1000,
  });
  assert.equal(expired.expiresAt.getTime(), fixedNow.getTime());
  const guards = createAuthGuards({ store: pool, now: () => fixedNow });
  let handlerHits = 0;
  const router = Router();
  router.get("/protected/me", guards.requireAuth, (_req, res) => {
    handlerHits += 1;
    res.json({ ok: true });
  });

  await withApiApp(
    router,
    async (baseUrl) => {
      const cases: Array<{ label: string; headers?: Record<string, string>; secret?: string }> = [
        { label: "缺失 Cookie" },
        { label: "畸形令牌", headers: cookie(malformedToken), secret: malformedToken },
        { label: "未知令牌", headers: cookie(unknownToken), secret: unknownToken },
        { label: "恰好到期的会话", headers: cookie(expired.token), secret: expired.token },
      ];
      for (const entry of cases) {
        const response = await fetch(`${baseUrl}/api/protected/me`, {
          headers: entry.headers ?? {},
        });
        assert.equal(response.status, 401, entry.label);
        const raw = await response.text();
        expectUnauthenticated(JSON.parse(raw));
        assert.equal(raw.includes("$scrypt$"), false, entry.label);
        if (entry.secret) assert.equal(raw.includes(entry.secret), false, entry.label);
      }
      assert.equal(handlerHits, 0);
    },
    { withGate: false },
  );
});

test("AUTH-03: 停用或删除管理员后旧会话立即失效，响应与其他 401 相同", async () => {
  const adminId = await insertAdmin("auth-disabled");
  const session = await createSession(pool, adminId, { now: fixedNow });
  const guards = createAuthGuards({ store: pool, now: () => fixedNow });
  let handlerHits = 0;
  const router = Router();
  router.get("/protected/me", guards.requireAuth, (_req, res) => {
    handlerHits += 1;
    res.json({ ok: true });
  });

  await withApiApp(
    router,
    async (baseUrl) => {
      const beforeDisable = await fetch(`${baseUrl}/api/protected/me`, {
        headers: cookie(session.token),
      });
      assert.equal(beforeDisable.status, 200);

      await pool.execute("UPDATE admins SET is_active = 0 WHERE id = ?", [adminId]);
      const disabled = await fetch(`${baseUrl}/api/protected/me`, {
        headers: cookie(session.token),
      });
      assert.equal(disabled.status, 401);
      expectUnauthenticated(await disabled.json());

      const [sessionRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
        [adminId],
      );
      assert.equal(Number(sessionRows[0]?.total), 1, "停用不改会话表，由守卫每次实时判定");

      await pool.execute("DELETE FROM admins WHERE id = ?", [adminId]);
      const [cascadeRows] = await pool.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS total FROM sessions WHERE admin_id = ?",
        [adminId],
      );
      assert.equal(Number(cascadeRows[0]?.total), 0, "删除管理员时应由外键级联清理会话");
      const deleted = await fetch(`${baseUrl}/api/protected/me`, {
        headers: cookie(session.token),
      });
      assert.equal(deleted.status, 401);
      expectUnauthenticated(await deleted.json());
      assert.equal(handlerHits, 1);
    },
    { withGate: false },
  );
});

test("AUTH-03: 公开白名单精确到方法和路径，未登录只能访问列出的认证入口", async () => {
  assert.deepEqual(
    PUBLIC_API_ROUTES.map((route) => `${route.method} ${route.path}`),
    ["GET /api/setup/status", "POST /api/setup/init", "POST /api/auth/login"],
  );
  const router = Router();
  for (const route of PUBLIC_API_ROUTES) {
    router[route.method.toLowerCase() as "get" | "post"](route.path.slice("/api".length), (_req, res) => {
      res.json({ publicRoute: route.path });
    });
  }
  router.get("/protected/me", (_req, res) => res.json({ ok: true }));

  await withApiApp(router, async (baseUrl) => {
    // 所有 POST 仍须先通过全局同源校验；补上同源 Origin 才能单独验证访问门禁。
    const send = (method: string, path: string): Promise<Response> =>
      fetch(`${baseUrl}${path}`, {
        method,
        headers: method === "POST" ? { Origin: baseUrl } : {},
      });
    const publicRequests: Array<[string, string]> = [
      ["GET", "/api/setup/status"],
      ["GET", "/api/setup/status?probe=1"],
      ["HEAD", "/api/setup/status"],
      ["POST", "/api/setup/init"],
      ["POST", "/api/setup/init?source=test"],
      ["POST", "/api/auth/login"],
      ["POST", "/api/auth/login?next=%2F"],
    ];
    for (const [method, path] of publicRequests) {
      const response = await send(method, path);
      assert.equal(response.status, 200, `${method} ${path}`);
    }

    const denied: Array<[string, string]> = [
      ["POST", "/api/setup/status"],
      ["GET", "/api/setup/init"],
      ["GET", "/api/auth/login"],
      ["GET", "/api/setup/status/"],
      ["GET", "/api/setup/status/extra"],
      ["GET", "/api/auth/loginish"],
      ["GET", "/api/files"],
      ["GET", "/api/folders"],
      ["GET", "/api/uploads"],
      ["GET", "/api/admins"],
    ];
    for (const [method, path] of denied) {
      const response = await send(method, path);
      assert.equal(response.status, 401, `${method} ${path}`);
      expectUnauthenticated(await response.json());
    }
  });
});

test("AUTH-03: /api 默认拒绝未认证请求；/api/admins 前缀对子管理员强制 root 403", async () => {
  const rootId = await insertAdmin("root", "root");
  const subadminId = await insertAdmin("auth-api-subadmin");
  const rootSession = await createSession(pool, rootId, { now: fixedNow });
  const subadminSession = await createSession(pool, subadminId, { now: fixedNow });
  let filesHits = 0;
  let adminsHits = 0;
  const router = Router();
  router.get("/files", (_req, res) => {
    filesHits += 1;
    res.json({ items: [] });
  });
  router.get("/admins", (_req, res) => {
    adminsHits += 1;
    res.json({ items: [] });
  });
  router.get("/admins/:id", (_req, res) => res.json({ ok: true }));

  await withApiApp(router, async (baseUrl) => {
    const unauthFiles = await fetch(`${baseUrl}/api/files`);
    assert.equal(unauthFiles.status, 401);
    expectUnauthenticated(await unauthFiles.json());

    const subFiles = await fetch(`${baseUrl}/api/files?sort=title`, {
      headers: cookie(subadminSession.token),
    });
    assert.equal(subFiles.status, 200);
    assert.equal(filesHits, 1, "被拒绝的请求不能进入业务处理器");

    const unauthAdmins = await fetch(`${baseUrl}/api/admins`);
    assert.equal(unauthAdmins.status, 401);
    expectUnauthenticated(await unauthAdmins.json());

    for (const path of ["/api/admins", "/api/admins/42", "/API/ADMINS"]) {
      const forbidden = await fetch(`${baseUrl}${path}`, {
        headers: cookie(subadminSession.token),
      });
      assert.equal(forbidden.status, 403, path);
      assert.deepEqual(await forbidden.json(), {
        error: { code: ROOT_REQUIRED_CODE, message: ROOT_REQUIRED_MESSAGE },
      });
    }
    assert.equal(adminsHits, 0, "集中在入口的 root 守卫应在业务处理器之前拒绝子管理员");

    const rootAdmins = await fetch(`${baseUrl}/api/admins`, {
      headers: cookie(rootSession.token),
    });
    assert.equal(rootAdmins.status, 200);
    assert.equal(adminsHits, 1);

    const unauthUnknown = await fetch(`${baseUrl}/api/not-there`);
    assert.equal(unauthUnknown.status, 401);
    expectUnauthenticated(await unauthUnknown.json());
    const rootUnknown = await fetch(`${baseUrl}/api/not-there`, {
      headers: cookie(rootSession.token),
    });
    assert.equal(rootUnknown.status, 404);
    assert.equal((await rootUnknown.json() as { error: { code: string } }).error.code, "NOT_FOUND");
  });
});

test("AUTH-03: 会话存储异常返回统一 500，不向客户端泄露 SQL 或原始错误", async () => {
  const failingStore = {
    execute: async () => {
      throw new Error("SELECT token_hash FROM sessions; secret-table");
    },
  } as unknown as AuthStore;
  const router = Router();
  router.get("/protected/me", (_req, res) => res.json({ ok: true }));
  const token = generateSessionToken();

  await withApiApp(
    router,
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/protected/me`, { headers: cookie(token) });
      assert.equal(response.status, 500);
      const raw = await response.text();
      assert.deepEqual(JSON.parse(raw), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      assert.equal(raw.includes("SELECT"), false);
      assert.equal(raw.includes("secret-table"), false);
      assert.equal(raw.includes(token), false);
    },
    { store: failingStore, withGate: true },
  );
});
