import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Router } from "express";
import type { Pool, ResultSetHeader } from "mysql2/promise";
import { createApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { startHttpServer } from "../src/http-server.js";
import { createApiAccessGate } from "../src/middleware/api-access.js";
import { createApiRouter } from "../src/routes/api.js";
import { createSetupRouter } from "../src/routes/setup.js";
import type { SetupStore } from "../src/services/setup.js";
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

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withSetupApp(
  run: (baseUrl: string) => Promise<void>,
  options: { store?: SetupStore; router?: Router } = {},
): Promise<void> {
  const app = createApp({
    apiRouter: options.router ?? createApiRouter(options.store ?? pool),
    apiAccessGate: createApiAccessGate({ store: pool }),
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

async function insertAdmin(
  username: string,
  role: "root" | "subadmin",
  isActive: 0 | 1 = 1,
): Promise<number> {
  const [result] = await pool.execute<ResultSetHeader>(
    `INSERT INTO admins (username, display_name, password_hash, role, is_active)
     VALUES (?, ?, ?, ?, ?)`,
    [username, `初始化测试 ${username}`, "$scrypt$setup-test-placeholder", role, isActive],
  );
  return result.insertId;
}

test("AUTH-04: 未初始化库公开状态只返回 initialized:false（含 HEAD 与查询串）", async () => {
  await withSetupApp(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/setup/status`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { initialized: false });

    const head = await fetch(`${baseUrl}/api/setup/status?probe=1`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });
});

test("AUTH-04: 只有 root 的存在才代表已初始化，响应不泄露其他字段", async () => {
  await insertAdmin("setup-subadmin", "subadmin");
  await withSetupApp(async (baseUrl) => {
    const before = await fetch(`${baseUrl}/api/setup/status`);
    assert.equal(before.status, 200);
    assert.deepEqual(await before.json(), { initialized: false });

    await insertAdmin("root", "root");
    const after = await fetch(`${baseUrl}/api/setup/status?source=probe`, {
      headers: { Cookie: "medialattice_session=not-a-valid-session" },
    });
    assert.equal(after.status, 200);
    const json = await after.json();
    assert.deepEqual(json, { initialized: true });
    assert.deepEqual(Object.keys(json), ["initialized"]);
    const raw = JSON.stringify(json);
    assert.equal(raw.includes("setup-subadmin"), false);
    assert.equal(raw.includes("password"), false);
    assert.equal(raw.includes("DB_"), false);
  });
});

test("AUTH-04: root 即使意外被停用仍视为已初始化，防止再次覆盖", async () => {
  await insertAdmin("root", "root", 0);
  await withSetupApp(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/setup/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { initialized: true });
  });
});

test("AUTH-04: 公开白名单精确到方法和路径，其他状态请求变体仍要求认证", async () => {
  await withSetupApp(async (baseUrl) => {
    const query = await fetch(`${baseUrl}/api/setup/status?probe=1`);
    assert.equal(query.status, 200);

    const post = await fetch(`${baseUrl}/api/setup/status`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(post.status, 401);
    assert.equal((await post.json()).error.code, "UNAUTHENTICATED");

    for (const pathname of ["/api/setup/status/", "/api/setup/status/extra", "/api/setup/statusx"]) {
      const response = await fetch(`${baseUrl}${pathname}`);
      assert.equal(response.status, 401, pathname);
      assert.equal((await response.json()).error.code, "UNAUTHENTICATED");
    }
  });
});

test("AUTH-04: 状态查询存储异常时返回统一安全 500，不泄露 SQL、路径或原始错误", async () => {
  const failingStore = {
    execute: async () => {
      throw new Error("SELECT secret_column FROM hidden_table at C:\\private\\database.sql");
    },
  } as unknown as SetupStore;

  await withSetupApp(
    async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/setup/status`);
      assert.equal(response.status, 500);
      const raw = await response.text();
      assert.deepEqual(JSON.parse(raw), {
        error: { code: "INTERNAL_ERROR", message: "服务器内部错误" },
      });
      for (const fragment of ["SELECT", "secret_column", "hidden_table", "private", "database.sql"]) {
        assert.equal(raw.includes(fragment), false, fragment);
      }
    },
    { router: createSetupRouter(failingStore) },
  );
});

test("AUTH-04: 真实生产启动入口已挂载 setup 状态路由", async () => {
  const server = await startHttpServer({ ...config, port: 0 }, pool);
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/setup/status`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { initialized: false });
  } finally {
    await closeServer(server);
  }
});
