import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { startHttpServer } from "../src/http-server.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { createApiRouter } from "../src/routes/api.js";
import { verifyPassword } from "../src/services/password.js";
import { hashSessionToken, SESSION_TTL_MS } from "../src/services/session.js";
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;

const VALID_PASSWORD = "MediaLattice root password 2026";
const FIXED_NOW = new Date("2026-12-26T08:00:00.000Z");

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

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

interface SetupAppOptions {
  readonly cookieSecure?: boolean;
  readonly now?: () => Date;
}

async function withSetupApp(
  run: (baseUrl: string) => Promise<void>,
  options: SetupAppOptions = {},
): Promise<void> {
  const router = createApiRouter(pool, {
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

function initRequest(baseUrl: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/setup/init`, {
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

async function countRows(table: "admins" | "sessions"): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM ${table}`);
  return Number(rows[0]?.total ?? 0);
}

interface ErrorBody {
  error: { code: string; message: string };
}

interface RootAdminRow extends RowDataPacket {
  id: number | string;
  username: string;
  display_name: string;
  password_hash: string;
  role: string;
  is_active: number | string;
}

interface SessionRow extends RowDataPacket {
  admin_id: number | string;
  token_hash: string;
  expires_at: Date | string;
  created_at: Date | string;
  last_seen_at: Date | string;
}

test("AUTH-05: 初始化输入校验先于任何写入，所有错误都不回显密码且不设置 Cookie", async () => {
  const tooLongPassword = "长".repeat(129);
  const cases: ReadonlyArray<{ readonly name: string; readonly body: unknown; readonly code: string }> = [
    { name: "数组 body", body: [], code: "INVALID_BODY" },
    { name: "空对象", body: {}, code: "PASSWORD_REQUIRED" },
    { name: "空密码", body: { password: "", confirmPassword: "" }, code: "PASSWORD_REQUIRED" },
    { name: "非字符串密码", body: { password: 123, confirmPassword: 123 }, code: "PASSWORD_REQUIRED" },
    {
      name: "过短密码",
      body: { password: "short", confirmPassword: "short" },
      code: "PASSWORD_TOO_SHORT",
    },
    {
      name: "过长密码",
      body: { password: tooLongPassword, confirmPassword: tooLongPassword },
      code: "PASSWORD_TOO_LONG",
    },
    {
      name: "确认不一致",
      body: { password: VALID_PASSWORD, confirmPassword: `${VALID_PASSWORD}!` },
      code: "PASSWORD_MISMATCH",
    },
    {
      name: "缺少确认",
      body: { password: VALID_PASSWORD },
      code: "PASSWORD_MISMATCH",
    },
    {
      name: "显示名称类型错误",
      body: { password: VALID_PASSWORD, confirmPassword: VALID_PASSWORD, displayName: 42 },
      code: "INVALID_DISPLAY_NAME",
    },
    {
      name: "显示名称过长",
      body: {
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
        displayName: "名".repeat(101),
      },
      code: "DISPLAY_NAME_TOO_LONG",
    },
  ];

  await withSetupApp(async (baseUrl) => {
    for (const item of cases) {
      const response = await initRequest(baseUrl, item.body);
      assert.equal(response.status, 400, item.name);
      assert.equal(response.headers.getSetCookie().length, 0, item.name);
      const raw = await response.text();
      const body = JSON.parse(raw) as ErrorBody;
      assert.equal(body.error.code, item.code, item.name);
      assert.equal(typeof body.error.message, "string", item.name);
      assert.ok(body.error.message.length > 0, item.name);
      for (const secret of [VALID_PASSWORD, tooLongPassword, "short"]) {
        assert.equal(raw.includes(secret), false, `${item.name}: ${secret}`);
      }
    }
    assert.equal(await countRows("admins"), 0);
    assert.equal(await countRows("sessions"), 0);
    const status = await fetch(`${baseUrl}/api/setup/status`);
    assert.deepEqual(await status.json(), { initialized: false });
  });
});

test("AUTH-05: 首次初始化原子创建 root 与登录会话，不回显凭据；已初始化后重复请求 409", async () => {
  await withSetupApp(
    async (baseUrl) => {
      const response = await initRequest(baseUrl, {
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
        displayName: "  资料库管理员  ",
        username: "attacker",
        role: "subadmin",
      });
      assert.equal(response.status, 201);
      const rawBody = await response.text();
      const body = JSON.parse(rawBody) as {
        admin: { id: number; username: string; displayName: string; role: string };
      };
      assert.deepEqual(Object.keys(body), ["admin"]);
      assert.equal(rawBody.includes(VALID_PASSWORD), false);
      assert.equal(rawBody.includes("scrypt$"), false);

      const cookie = readSessionCookie(response);
      const attributes = cookie.raw.split(";").slice(1).map((part) => part.trim());
      assert.ok(attributes.includes("HttpOnly"));
      assert.ok(attributes.includes("SameSite=Lax"));
      assert.ok(attributes.includes("Path=/"));
      assert.ok(attributes.includes("Max-Age=604800"));
      assert.ok(attributes.some((attribute) => attribute.startsWith("Expires=")));
      assert.equal(attributes.some((attribute) => attribute.toLowerCase() === "secure"), false);
      assert.equal(rawBody.includes(cookie.token), false);

      const [adminRows] = await pool.query<RootAdminRow[]>(
        `SELECT id, username, display_name, password_hash, role, is_active
           FROM admins`,
      );
      assert.equal(adminRows.length, 1);
      const admin = adminRows[0]!;
      assert.equal(admin.username, "root");
      assert.equal(admin.display_name, "资料库管理员");
      assert.equal(admin.role, "root");
      assert.equal(Number(admin.is_active), 1);
      assert.equal(admin.password_hash.startsWith("scrypt$"), true);
      assert.equal(admin.password_hash.includes(VALID_PASSWORD), false);
      assert.equal(await verifyPassword(VALID_PASSWORD, admin.password_hash), true);
      assert.equal(await verifyPassword(`${VALID_PASSWORD}!`, admin.password_hash), false);
      assert.deepEqual(body.admin, {
        id: Number(admin.id),
        username: "root",
        displayName: "资料库管理员",
        role: "root",
      });

      const [sessionRows] = await pool.query<SessionRow[]>(
        "SELECT admin_id, token_hash, expires_at, created_at, last_seen_at FROM sessions",
      );
      assert.equal(sessionRows.length, 1);
      const session = sessionRows[0]!;
      assert.equal(Number(session.admin_id), Number(admin.id));
      assert.equal(session.token_hash, hashSessionToken(cookie.token));
      assert.equal(new Date(session.expires_at).getTime(), FIXED_NOW.getTime() + SESSION_TTL_MS);
      assert.equal(new Date(session.created_at).getTime(), FIXED_NOW.getTime());
      assert.equal(new Date(session.last_seen_at).getTime(), FIXED_NOW.getTime());

      const initializedStatus = await fetch(`${baseUrl}/api/setup/status`);
      assert.deepEqual(await initializedStatus.json(), { initialized: true });
      const authenticated404 = await fetch(`${baseUrl}/api/not-there`, {
        headers: { Cookie: cookie.pair },
      });
      assert.equal(authenticated404.status, 404);
      assert.equal((await authenticated404.json()).error.code, "NOT_FOUND");
      const unauthenticated = await fetch(`${baseUrl}/api/not-there`);
      assert.equal(unauthenticated.status, 401);
      assert.equal((await unauthenticated.json()).error.code, "UNAUTHENTICATED");

      const replacementPassword = "A different root password 2026";
      const duplicate = await initRequest(baseUrl, {
        password: replacementPassword,
        confirmPassword: replacementPassword,
        displayName: "替换管理员",
      });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.headers.getSetCookie().length, 0);
      assert.deepEqual(await duplicate.json(), {
        error: {
          code: "ALREADY_INITIALIZED",
          message: "系统已完成初始化，不能再次初始化",
        },
      });
      assert.equal(await countRows("admins"), 1);
      assert.equal(await countRows("sessions"), 1);
      const [afterRows] = await pool.query<RootAdminRow[]>(
        "SELECT id, username, display_name, password_hash, role, is_active FROM admins",
      );
      assert.equal(afterRows[0]?.display_name, "资料库管理员");
      assert.equal(await verifyPassword(VALID_PASSWORD, afterRows[0]!.password_hash), true);
      assert.equal(await verifyPassword(replacementPassword, afterRows[0]!.password_hash), false);
    },
    { now: () => FIXED_NOW },
  );
});

test("AUTH-05: 省略显示名称默认为 root；COOKIE_SECURE 决定初始化 Cookie 的 Secure 属性", async () => {
  await withSetupApp(
    async (baseUrl) => {
      const response = await initRequest(baseUrl, {
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
      });
      assert.equal(response.status, 201);
      const body = (await response.json()) as { admin: { displayName: string; username: string } };
      assert.equal(body.admin.username, "root");
      assert.equal(body.admin.displayName, "root");
      const cookie = readSessionCookie(response);
      const attributes = cookie.raw.split(";").slice(1).map((part) => part.trim());
      assert.ok(attributes.includes("Secure"));
      assert.ok(attributes.includes("HttpOnly"));
      assert.ok(attributes.includes("SameSite=Lax"));
      assert.ok(attributes.includes("Path=/"));
      assert.equal(await countRows("admins"), 1);
      assert.equal(await countRows("sessions"), 1);
    },
    { cookieSecure: true, now: () => FIXED_NOW },
  );
});

test("AUTH-05: 会话写入失败时 root 插入回滚且无 Cookie，故障解除后可以正常初始化", async () => {
  await pool.query("DROP TRIGGER IF EXISTS gate_force_session_fail");
  await pool.query(
    `CREATE TRIGGER gate_force_session_fail BEFORE INSERT ON sessions
     FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'forced session insert failure'`,
  );
  try {
    await withSetupApp(async (baseUrl) => {
      const response = await initRequest(baseUrl, {
        password: VALID_PASSWORD,
        confirmPassword: VALID_PASSWORD,
      });
      assert.equal(response.status, 500);
      assert.equal(response.headers.getSetCookie().length, 0);
      const raw = await response.text();
      assert.deepEqual(JSON.parse(raw), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      for (const fragment of [
        "forced",
        "SQLSTATE",
        "sessions",
        "INSERT",
        "gate_force_session_fail",
        "scrypt",
      ]) {
        assert.equal(raw.includes(fragment), false, fragment);
      }
      assert.equal(await countRows("admins"), 0);
      assert.equal(await countRows("sessions"), 0);
    });
  } finally {
    await pool.query("DROP TRIGGER IF EXISTS gate_force_session_fail");
  }

  await withSetupApp(async (baseUrl) => {
    const response = await initRequest(baseUrl, {
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
    });
    assert.equal(response.status, 201);
    assert.equal(await countRows("admins"), 1);
    assert.equal(await countRows("sessions"), 1);
  });
});

test("AUTH-05: 两个并发初始化真实 HTTP 请求只成功一个，另一个 409，库中只有一个 root 与一个会话", async () => {
  await withSetupApp(
    async (baseUrl) => {
      const passwordA = "Concurrent root password A 2026";
      const passwordB = "Concurrent root password B 2026";
      const [responseA, responseB] = await Promise.all([
        initRequest(baseUrl, { password: passwordA, confirmPassword: passwordA }),
        initRequest(baseUrl, { password: passwordB, confirmPassword: passwordB }),
      ]);
      assert.deepEqual([responseA.status, responseB.status].sort((a, b) => a - b), [201, 409]);
      const winnerIsA = responseA.status === 201;
      const winner = winnerIsA ? responseA : responseB;
      const loser = winnerIsA ? responseB : responseA;
      const winnerBody = (await winner.json()) as { admin: { id: number } };
      const winnerCookie = readSessionCookie(winner);
      assert.equal(loser.headers.getSetCookie().length, 0);
      assert.deepEqual(await loser.json(), {
        error: {
          code: "ALREADY_INITIALIZED",
          message: "系统已完成初始化，不能再次初始化",
        },
      });
      assert.equal(JSON.stringify(winnerBody).includes(passwordA), false);
      assert.equal(JSON.stringify(winnerBody).includes(passwordB), false);

      const [admins] = await pool.query<RootAdminRow[]>(
        "SELECT id, password_hash FROM admins",
      );
      assert.equal(admins.length, 1);
      const admin = admins[0]!;
      assert.equal(Number(admin.id), winnerBody.admin.id);
      assert.equal(await verifyPassword(passwordA, admin.password_hash), winnerIsA);
      assert.equal(await verifyPassword(passwordB, admin.password_hash), !winnerIsA);

      const [sessions] = await pool.query<SessionRow[]>("SELECT admin_id, token_hash FROM sessions");
      assert.equal(sessions.length, 1);
      assert.equal(Number(sessions[0]!.admin_id), Number(admin.id));
      assert.equal(sessions[0]!.token_hash, hashSessionToken(winnerCookie.token));
    },
    { now: () => FIXED_NOW },
  );
});

test("AUTH-05: 生产启动入口挂载初始化路由并让 COOKIE_SECURE 生效", async () => {
  const server = await startHttpServer({ ...config, port: 0, cookieSecure: true }, pool);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const response = await initRequest(baseUrl, {
      password: VALID_PASSWORD,
      confirmPassword: VALID_PASSWORD,
    });
    assert.equal(response.status, 201);
    const cookie = readSessionCookie(response);
    const attributes = cookie.raw.split(";").slice(1).map((part) => part.trim());
    assert.ok(attributes.includes("Secure"));
    assert.ok(attributes.includes("HttpOnly"));
  } finally {
    await closeServer(server);
  }
});
