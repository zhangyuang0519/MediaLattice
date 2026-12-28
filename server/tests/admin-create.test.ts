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
import { SESSION_COOKIE_NAME } from "../src/services/session-cookie.js";
import { cleanupTestConfig, createTestConfig, resetTestDatabase } from "./helpers/test-db.js";

let config: AppConfig;
let pool: Pool;
let rootPasswordHash: string;
let editorPasswordHash: string;

const ROOT_PASSWORD = "MediaLattice root create password 2026";
const EDITOR_PASSWORD = "MediaLattice editor create password 2026";
const NEW_PASSWORD = "MediaLattice new subadmin password 2026";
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

async function createAdmin(
  baseUrl: string,
  cookie: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api/admins`, {
    method: "POST",
    headers: {
      Origin: baseUrl,
      Cookie: cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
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
}

interface ErrorResponse {
  readonly error: { readonly code: string; readonly message: string };
}

interface AdminRow extends RowDataPacket {
  readonly username: string;
  readonly display_name: string;
  readonly password_hash: string;
  readonly role: string;
  readonly is_active: number | string;
}

test("ADM-02: root 添加子管理员成功，服务端固定 subadmin/启用、哈希保存且新账号可登录", async () => {
  await seedAdmin("root", rootPasswordHash, "root", "根管理员");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const response = await createAdmin(baseUrl, rootCookie, {
      username: "  editor  ",
      displayName: "  内容编辑  ",
      password: NEW_PASSWORD,
    });
    assert.equal(response.status, 201);
    const text = await response.text();
    const body = JSON.parse(text) as AdminResponse;
    const admin = body.admin;
    assert.ok(Number.isSafeInteger(admin.id) && admin.id > 0);
    assert.deepEqual(admin, {
      id: admin.id,
      username: "editor",
      displayName: "内容编辑",
      role: "subadmin",
      isActive: true,
      createdAt: FIXED_NOW.toISOString(),
      lastLoginAt: null,
    });
    assert.deepEqual(Object.keys(admin).sort(), [
      "createdAt",
      "displayName",
      "id",
      "isActive",
      "lastLoginAt",
      "role",
      "username",
    ]);
    assert.equal(text.includes(NEW_PASSWORD), false);
    assert.equal(text.includes("$scrypt$"), false);
    assert.equal(text.includes("passwordHash"), false);

    const [rows] = await pool.execute<AdminRow[]>(
      `SELECT username, display_name, password_hash, role, is_active
         FROM admins
        WHERE id = ?`,
      [admin.id],
    );
    const row = rows[0];
    assert.ok(row);
    assert.equal(row.username, "editor");
    assert.equal(row.display_name, "内容编辑");
    assert.equal(row.role, "subadmin");
    assert.equal(Number(row.is_active), 1);
    assert.notEqual(row.password_hash, NEW_PASSWORD);
    assert.equal(await verifyPassword(NEW_PASSWORD, row.password_hash), true);
    assert.equal(await verifyPassword("wrong password", row.password_hash), false);

    const editorCookie = await loginAs(baseUrl, "editor", NEW_PASSWORD);
    const meResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(meResponse.status, 200);
    const me = (await meResponse.json()) as AdminResponse;
    assert.deepEqual(me.admin, {
      id: admin.id,
      username: "editor",
      displayName: "内容编辑",
      role: "subadmin",
    });
    const forbidden = await fetch(`${baseUrl}/api/admins`, {
      headers: { Cookie: editorCookie },
    });
    assert.equal(forbidden.status, 403);

    const list = await fetch(`${baseUrl}/api/admins`, {
      headers: { Cookie: rootCookie },
    });
    assert.equal(list.status, 200);
    const listed = (await list.json()) as { admins: Array<{ username: string; lastLoginAt: string | null }> };
    const editor = listed.admins.find((item) => item.username === "editor");
    assert.ok(editor);
    assert.equal(editor.lastLoginAt, FIXED_NOW.toISOString());
  });
});

test("ADM-02: 仅 root 可添加——匿名 401、子管理员 403，均不插入账号", async () => {
  await seedAdmin("root", rootPasswordHash, "root");
  await seedAdmin("editor", editorPasswordHash);

  await withApp(async (baseUrl) => {
    const candidate = {
      username: "intruder",
      displayName: "越权测试",
      password: NEW_PASSWORD,
    };
    const anonymous = await fetch(`${baseUrl}/api/admins`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify(candidate),
    });
    assert.equal(anonymous.status, 401);
    const anonymousText = await anonymous.text();
    assert.equal((JSON.parse(anonymousText) as ErrorResponse).error.code, "UNAUTHENTICATED");
    assert.equal(anonymousText.includes("intruder"), false);

    const editorCookie = await loginAs(baseUrl, "editor", EDITOR_PASSWORD);
    const forbidden = await createAdmin(baseUrl, editorCookie, candidate);
    assert.equal(forbidden.status, 403);
    const forbiddenText = await forbidden.text();
    assert.equal((JSON.parse(forbiddenText) as ErrorResponse).error.code, "FORBIDDEN");
    assert.equal(forbiddenText.includes("intruder"), false);

    const [rows] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM admins WHERE username = ?",
      ["intruder"],
    );
    assert.equal(rows.length, 0);
  });
});

test("ADM-02: 校验非空、用户名/显示名称长度与密码策略，边界值可创建", async () => {
  await seedAdmin("root", rootPasswordHash, "root");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const valid = { username: "valid", displayName: "有效名称", password: NEW_PASSWORD };
    const cases: Array<{ body: unknown; code: string }> = [
      { body: [], code: "INVALID_BODY" },
      { body: { ...valid, username: undefined }, code: "USERNAME_REQUIRED" },
      { body: { ...valid, username: "   " }, code: "USERNAME_REQUIRED" },
      { body: { ...valid, username: "名".repeat(65) }, code: "USERNAME_TOO_LONG" },
      { body: { ...valid, displayName: undefined }, code: "DISPLAY_NAME_REQUIRED" },
      { body: { ...valid, displayName: "   " }, code: "DISPLAY_NAME_REQUIRED" },
      { body: { ...valid, displayName: "名".repeat(101) }, code: "DISPLAY_NAME_TOO_LONG" },
      { body: { ...valid, password: undefined }, code: "PASSWORD_REQUIRED" },
      { body: { ...valid, password: "短密码" }, code: "PASSWORD_TOO_SHORT" },
      { body: { ...valid, password: "密".repeat(129) }, code: "PASSWORD_TOO_LONG" },
    ];
    for (const { body, code } of cases) {
      const response = await createAdmin(baseUrl, rootCookie, body);
      assert.equal(response.status, 400, `expected 400 for ${code}`);
      const error = (await response.json()) as ErrorResponse;
      assert.equal(error.error.code, code);
      assert.ok(error.error.message.length > 0);
    }
    const [beforeRows] = await pool.execute<RowDataPacket[]>(
      "SELECT id FROM admins WHERE role = 'subadmin'",
    );
    assert.equal(beforeRows.length, 0);

    const maxBoundary = await createAdmin(baseUrl, rootCookie, {
      username: "u".repeat(64),
      displayName: "名".repeat(100),
      password: "密".repeat(8),
    });
    assert.equal(maxBoundary.status, 201);
    const created = (await maxBoundary.json()) as AdminResponse;
    assert.equal(created.admin.username.length, 64);
    assert.equal(Array.from(created.admin.displayName).length, 100);
  });
});

test("ADM-02: 拒绝 role 与 mass-assignment 字段，不能创建第二个 root 或改变启用状态", async () => {
  await seedAdmin("root", rootPasswordHash, "root");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const valid = { username: "new-hire", displayName: "新管理员", password: NEW_PASSWORD };
    const cases: Array<{ body: unknown; code: string }> = [
      { body: { ...valid, role: "root" }, code: "ROLE_NOT_ALLOWED" },
      { body: { ...valid, role: "subadmin" }, code: "ROLE_NOT_ALLOWED" },
      { body: { ...valid, isActive: false, passwordHash: "$scrypt$FORGED$HASH" }, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { ...valid, password_hash: "$scrypt$FORGED$HASH" }, code: "UNSUPPORTED_ADMIN_FIELD" },
      { body: { ...valid, id: 1 }, code: "UNSUPPORTED_ADMIN_FIELD" },
    ];
    for (const { body, code } of cases) {
      const response = await createAdmin(baseUrl, rootCookie, body);
      assert.equal(response.status, 400);
      const error = (await response.json()) as ErrorResponse;
      assert.equal(error.error.code, code);
    }

    const [rows] = await pool.execute<RowDataPacket[]>(
      "SELECT id, role, is_active FROM admins ORDER BY id",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.role, "root");
    assert.equal(Number(rows[0]?.is_active), 1);
  });
});

test("ADM-02: 用户名重复（含 root、大小写碰撞）返回 409，原账号与密码哈希保持不变", async () => {
  await seedAdmin("root", rootPasswordHash, "root");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const first = await createAdmin(baseUrl, rootCookie, {
      username: "editor",
      displayName: "内容编辑",
      password: EDITOR_PASSWORD,
    });
    assert.equal(first.status, 201);

    const conflictingPasswords = ["different editor password 2026", NEW_PASSWORD];
    for (const [index, attempt] of [
      { username: "editor", displayName: "重复一", password: conflictingPasswords[0] },
      { username: "EDITOR", displayName: "重复二", password: conflictingPasswords[1] },
      { username: "root", displayName: "冒充根", password: conflictingPasswords[0] },
      { username: "ROOT", displayName: "冒充根二", password: conflictingPasswords[1] },
    ].entries()) {
      const response = await createAdmin(baseUrl, rootCookie, attempt);
      assert.equal(response.status, 409, `duplicate attempt ${index + 1}`);
      const text = await response.text();
      const error = JSON.parse(text) as ErrorResponse;
      assert.equal(error.error.code, "USERNAME_TAKEN");
      assert.equal(error.error.message, "用户名已存在");
      assert.equal(text.includes(conflictingPasswords[index % 2] ?? "<none>"), false);
      assert.equal(text.includes("$scrypt$"), false);
    }

    const [editorRows] = await pool.execute<AdminRow[]>(
      "SELECT username, password_hash, role FROM admins WHERE id > 1",
    );
    assert.equal(editorRows.length, 1);
    assert.equal(editorRows[0]?.username, "editor");
    assert.equal(editorRows[0]?.role, "subadmin");
    assert.equal(await verifyPassword(EDITOR_PASSWORD, editorRows[0]?.password_hash ?? ""), true);
    const [rootRows] = await pool.execute<AdminRow[]>(
      "SELECT password_hash FROM admins WHERE username = 'root'",
    );
    assert.equal(await verifyPassword(ROOT_PASSWORD, rootRows[0]?.password_hash ?? ""), true);
  });
});

test("ADM-02: 两个并发同名创建只有一个 201，另一个 409 且数据库只保留一个账号", async () => {
  await seedAdmin("root", rootPasswordHash, "root");

  await withApp(async (baseUrl) => {
    const rootCookie = await loginAs(baseUrl, "root", ROOT_PASSWORD);
    const firstPassword = "Concurrent first password 2026";
    const secondPassword = "Concurrent second password 2026";
    const responses = await Promise.all([
      createAdmin(baseUrl, rootCookie, {
        username: "parallel",
        displayName: "并发一号",
        password: firstPassword,
      }),
      createAdmin(baseUrl, rootCookie, {
        username: "parallel",
        displayName: "并发二号",
        password: secondPassword,
      }),
    ]);
    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
    const winnerIndex = responses.findIndex((response) => response.status === 201);
    assert.notEqual(winnerIndex, -1);
    const winner = (await responses[winnerIndex]?.json()) as AdminResponse;
    const loserIndex = winnerIndex === 0 ? 1 : 0;
    const loser = (await responses[loserIndex]?.json()) as ErrorResponse;
    assert.equal(loser.error.code, "USERNAME_TAKEN");
    assert.equal(winner.admin.username, "parallel");
    const winningPassword = winnerIndex === 0 ? firstPassword : secondPassword;
    const losingPassword = winnerIndex === 0 ? secondPassword : firstPassword;

    const [rows] = await pool.execute<AdminRow[]>(
      "SELECT id, username, password_hash, role, is_active FROM admins WHERE username = 'parallel'",
    );
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row);
    assert.equal(Number(row.id), winner.admin.id);
    assert.equal(Number(row.is_active), 1);
    assert.equal(row.role, "subadmin");
    assert.equal(await verifyPassword(winningPassword, row.password_hash), true);
    assert.equal(await verifyPassword(losingPassword, row.password_hash), false);
  });
});
