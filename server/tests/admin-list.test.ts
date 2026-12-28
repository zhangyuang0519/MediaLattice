import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, ResultSetHeader } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { createAdminsRouter } from "../src/routes/admins.js";
import { createApiRouter } from "../src/routes/api.js";
import {
  listAdmins,
  type AdminListItem,
  type AdminListStore,
} from "../src/services/admin-list.js";
import { hashPassword } from "../src/services/password.js";
import { createSession } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let validPasswordHash: string;

const VALID_PASSWORD = "MediaLattice admin list password 2026";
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

interface SeedAdminOptions {
  readonly displayName?: string;
  readonly role?: "root" | "subadmin";
  readonly isActive?: boolean;
  readonly createdAt?: Date;
  readonly lastLoginAt?: Date | null;
}

async function seedAdmin(username: string, options: SeedAdminOptions = {}): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins
       (username, display_name, password_hash, role, is_active, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      username,
      options.displayName ?? username,
      validPasswordHash,
      options.role ?? "subadmin",
      options.isActive === false ? 0 : 1,
      options.createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
      options.lastLoginAt ?? null,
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

interface AppOptions {
  /** 只挂管理员路由且不挂全局门禁，用来证明路由自身的 root 守卫。 */
  readonly routerOnly?: boolean;
}

async function withApp(run: (baseUrl: string) => Promise<void>, options: AppOptions = {}): Promise<void> {
  const now = () => FIXED_NOW;
  const apiRouter = options.routerOnly
    ? createAdminsRouter(pool, { now })
    : createApiRouter(pool, { now });
  const app = createApp({
    apiRouter,
    ...(options.routerOnly ? {} : { apiAccessGate: createApiAccessGate({ store: pool, now }) }),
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

async function loginAs(baseUrl: string, username: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({ username, password: VALID_PASSWORD }),
  });
  assert.equal(response.status, 200);
  const setCookie = response.headers.getSetCookie()[0];
  assert.ok(setCookie);
  const [cookiePair] = setCookie.split(";");
  assert.ok(cookiePair?.startsWith(`${SESSION_COOKIE_NAME}=`));
  return cookiePair;
}

test("ADM-01: 返回 root 与全部子管理员，字段完整、顺序稳定且不泄露敏感信息", async () => {
  const earlierSubadmin = await seedAdmin("editor", {
    displayName: "内容编辑",
    createdAt: new Date("2026-01-15T09:00:00.000Z"),
    lastLoginAt: new Date("2026-02-10T10:20:30.123Z"),
  });
  const rootId = await seedAdmin("root", {
    displayName: "内容总管",
    role: "root",
    createdAt: new Date("2026-01-20T11:00:00.000Z"),
  });
  const inactiveSubadmin = await seedAdmin("paused", {
    displayName: "已停用账号",
    isActive: false,
    createdAt: new Date("2026-01-10T08:00:00.000Z"),
  });

  await withApp(async (baseUrl) => {
    const cookie = await loginAs(baseUrl, "root");
    const response = await fetch(`${baseUrl}/api/admins`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const text = await response.text();
    const body = JSON.parse(text) as { admins: AdminListItem[] };
    assert.deepEqual(body.admins, [
      {
        id: rootId,
        username: "root",
        displayName: "内容总管",
        role: "root",
        isActive: true,
        createdAt: "2026-01-20T11:00:00.000Z",
        lastLoginAt: FIXED_NOW.toISOString(),
      },
      {
        id: earlierSubadmin,
        username: "editor",
        displayName: "内容编辑",
        role: "subadmin",
        isActive: true,
        createdAt: "2026-01-15T09:00:00.000Z",
        lastLoginAt: "2026-02-10T10:20:30.123Z",
      },
      {
        id: inactiveSubadmin,
        username: "paused",
        displayName: "已停用账号",
        role: "subadmin",
        isActive: false,
        createdAt: "2026-01-10T08:00:00.000Z",
        lastLoginAt: null,
      },
    ]);
    assert.equal(Object.keys(body.admins[0] ?? {}).includes("passwordHash"), false);
    assert.equal(text.includes("scrypt"), false);
    assert.equal(text.includes(cookie.split("=")[1] ?? "<none>"), false);

    const again = await fetch(`${baseUrl}/api/admins`, { headers: { Cookie: cookie } });
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), body);
  });
});

test("ADM-01: 匿名 401、子管理员 403、root 200；列表数据不会返回给非 root", async () => {
  const rootId = await seedAdmin("root", { role: "root" });
  const subadminId = await seedAdmin("editor");

  await withApp(async (baseUrl) => {
    const anonymous = await fetch(`${baseUrl}/api/admins`);
    assert.equal(anonymous.status, 401);
    const anonymousBody = (await anonymous.json()) as { error: { code: string }; admins?: unknown };
    assert.equal(anonymousBody.error.code, "UNAUTHENTICATED");
    assert.equal(anonymousBody.admins, undefined);

    const subadminCookie = await loginAs(baseUrl, "editor");
    const forbidden = await fetch(`${baseUrl}/api/admins`, {
      headers: { Cookie: subadminCookie },
    });
    assert.equal(forbidden.status, 403);
    const forbiddenText = await forbidden.text();
    const forbiddenBody = JSON.parse(forbiddenText) as {
      error: { code: string };
      admins?: unknown;
    };
    assert.equal(forbiddenBody.error.code, "FORBIDDEN");
    assert.equal(forbiddenBody.admins, undefined);
    assert.equal(forbiddenText.includes("editor"), false);

    const rootCookie = await loginAs(baseUrl, "root");
    const allowed = await fetch(`${baseUrl}/api/admins`, { headers: { Cookie: rootCookie } });
    assert.equal(allowed.status, 200);
    const allowedBody = (await allowed.json()) as { admins: AdminListItem[] };
    assert.deepEqual(
      allowedBody.admins.map((admin) => [admin.id, admin.role]),
      [
        [rootId, "root"],
        [subadminId, "subadmin"],
      ],
    );
  });
});

test("ADM-01: 管理员路由自身也执行 root 守卫（不依赖全局门禁）", async () => {
  const rootId = await seedAdmin("root", { role: "root" });
  const subadminId = await seedAdmin("editor");
  const rootSession = await createSession(pool, rootId, { now: FIXED_NOW });
  const subadminSession = await createSession(pool, subadminId, { now: FIXED_NOW });
  const rootCookie = `${SESSION_COOKIE_NAME}=${rootSession.token}`;
  const subadminCookie = `${SESSION_COOKIE_NAME}=${subadminSession.token}`;

  await withApp(
    async (baseUrl) => {
      const anonymous = await fetch(`${baseUrl}/api/admins`);
      assert.equal(anonymous.status, 401);

      const forbidden = await fetch(`${baseUrl}/api/admins`, {
        headers: { Cookie: subadminCookie },
      });
      assert.equal(forbidden.status, 403);

      const allowed = await fetch(`${baseUrl}/api/admins`, {
        headers: { Cookie: rootCookie },
      });
      assert.equal(allowed.status, 200);
      const body = (await allowed.json()) as { admins: AdminListItem[] };
      assert.equal(body.admins[0]?.id, rootId);
    },
    { routerOnly: true },
  );
});

test("ADM-01: 列表查询不选择也不透传密码哈希、令牌等额外行字段", async () => {
  let seenSql = "";
  const rowWithSecrets = {
    id: 7,
    username: "root",
    display_name: "根用户",
    role: "root",
    is_active: 1,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    last_login_at: null,
    password_hash: "$scrypt$TOP-SECRET-HASH",
    token_hash: "TOP-SECRET-TOKEN",
  };
  const fakeStore = {
    execute: async (sql: string) => {
      seenSql = sql;
      return [[rowWithSecrets], []];
    },
  } as unknown as AdminListStore;

  const admins = await listAdmins(fakeStore);
  assert.equal(seenSql.toLowerCase().includes("password_hash"), false);
  assert.equal(seenSql.toLowerCase().includes("token"), false);
  assert.deepEqual(admins, [
    {
      id: 7,
      username: "root",
      displayName: "根用户",
      role: "root",
      isActive: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      lastLoginAt: null,
    },
  ]);
  const serialized = JSON.stringify(admins);
  assert.equal(serialized.includes("TOP-SECRET"), false);
  assert.equal(serialized.includes("password"), false);
});
