import assert from "node:assert/strict";
import { lstat, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import type { Pool } from "mysql2/promise";
import type { AppConfig, DatabaseConfig } from "../src/config.js";
import { MigrationError, migrateDatabase } from "../src/db/migrate.js";
import { createDatabasePool } from "../src/db/pool.js";
import { StartupError, startApplication } from "../src/startup.js";
import {
  DATA_SUBDIRECTORIES,
  DataDirectoryError,
  prepareDataDirectories,
} from "../src/storage/directories.js";
import {
  cleanupTestConfig,
  createTestConfig,
  resetTestDatabase,
} from "./helpers/test-db.js";

let config: AppConfig;
let adminPool: Pool;

before(async () => {
  config = await createTestConfig();
  adminPool = createDatabasePool(config.db);
});

after(async () => {
  try {
    await resetTestDatabase(adminPool);
  } finally {
    await adminPool.end();
    await cleanupTestConfig(config);
  }
});

beforeEach(async () => {
  await resetTestDatabase(adminPool);
  await migrateDatabase(adminPool);
});

async function makeTempRoot(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "medialattice-startup-test-"));
}

async function removeTempRoot(root: string): Promise<void> {
  const tempRoot = path.resolve(os.tmpdir());
  const target = path.resolve(root);
  if (!target.startsWith(tempRoot + path.sep) || !path.basename(target).startsWith("medialattice-startup-test-")) {
    throw new Error("拒绝清理非测试临时目录");
  }
  await rm(target, { recursive: true, force: true });
}

async function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function makeFakePool(onEnd: () => void): Pool {
  return {
    end: async () => {
      onEnd();
    },
  } as unknown as Pool;
}

test("BASE-09: prepareDataDirectories 创建 uploads/chunks 且重复调用安全", async () => {
  const root = await makeTempRoot();
  try {
    await prepareDataDirectories(root);
    for (const name of DATA_SUBDIRECTORIES) {
      const info = await lstat(path.join(root, name));
      assert.equal(info.isDirectory(), true);
      assert.equal(info.isSymbolicLink(), false);
    }
    assert.deepEqual((await readdir(root)).sort(), ["chunks", "uploads"]);

    await prepareDataDirectories(root);
    assert.deepEqual((await readdir(root)).sort(), ["chunks", "uploads"]);
  } finally {
    await removeTempRoot(root);
  }
});

test("BASE-09: 目录位置是文件时在启动阶段安全失败，不泄露绝对路径", async () => {
  const root = await makeTempRoot();
  try {
    await writeFile(path.join(root, "uploads"), "not a directory");
    await assert.rejects(
      prepareDataDirectories(root),
      (error: unknown) => {
        assert.ok(error instanceof DataDirectoryError);
        assert.match(error.message, /路径结构无效/);
        assert.equal(error.message.includes(root), false);
        assert.equal(error.message.includes("not a directory"), false);
        return true;
      },
    );
  } finally {
    await removeTempRoot(root);
  }
});

test("BASE-09: 启动顺序固定为目录 → 建池 → 校验迁移 → 监听", async () => {
  const calls: string[] = [];
  let ended = 0;
  const fakePool = makeFakePool(() => {
    ended += 1;
  });
  const fakeServer = {} as Server;

  const running = await startApplication(
    { ...config, port: 0 },
    {
      prepareDataDirectories: async () => {
        calls.push("directories");
      },
      createPool: (_db: DatabaseConfig) => {
        calls.push("createPool");
        return fakePool;
      },
      verifyMigrations: async (pool: Pool) => {
        assert.equal(pool, fakePool);
        calls.push("verifyMigrations");
      },
      startHttpServer: async (_config, pool: Pool) => {
        assert.equal(pool, fakePool);
        calls.push("listen");
        return fakeServer;
      },
    },
  );

  assert.deepEqual(calls, ["directories", "createPool", "verifyMigrations", "listen"]);
  assert.equal(running.pool, fakePool);
  assert.equal(running.server, fakeServer);
  assert.equal(ended, 0);
});

test("BASE-09: 目录准备失败时不会创建连接池或监听", async () => {
  const root = await makeTempRoot();
  try {
    await writeFile(path.join(root, "chunks"), "not a directory");
    let poolCalls = 0;
    let listenCalls = 0;
    await assert.rejects(
      startApplication(
        { ...config, port: 0, dataDir: root },
        {
          createPool: () => {
            poolCalls += 1;
            throw new Error("createPool should not be called");
          },
          startHttpServer: async () => {
            listenCalls += 1;
            throw new Error("listen should not be called");
          },
        },
      ),
      (error: unknown) => {
        assert.ok(error instanceof StartupError);
        assert.equal(error.stage, "directories");
        assert.match(error.message, /路径结构无效/);
        assert.equal(error.message.includes(root), false);
        assert.equal(error.message.includes("should not be called"), false);
        return true;
      },
    );
    assert.equal(poolCalls, 0);
    assert.equal(listenCalls, 0);
  } finally {
    await removeTempRoot(root);
  }
});

test("BASE-09: 迁移不完整时关闭连接池、不监听并提示运行迁移", async () => {
  let ended = 0;
  let listenCalls = 0;
  const fakePool = makeFakePool(() => {
    ended += 1;
  });
  await assert.rejects(
    startApplication(
      { ...config, port: 0 },
      {
        createPool: () => fakePool,
        verifyMigrations: async () => {
          throw new MigrationError("数据库迁移不完整（缺少版本 1）；请先运行 npm run db:migrate 再启动服务");
        },
        startHttpServer: async () => {
          listenCalls += 1;
          throw new Error("listen should not be called");
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StartupError);
      assert.equal(error.stage, "migrations");
      assert.match(error.message, /npm run db:migrate/);
      return true;
    },
  );
  assert.equal(ended, 1);
  assert.equal(listenCalls, 0);
});

test("BASE-09: 数据库连接错误映射为中文提示、关闭连接池且不监听", async () => {
  let ended = 0;
  let listenCalls = 0;
  const fakePool = makeFakePool(() => {
    ended += 1;
  });
  const connectionError = Object.assign(new Error("connect ECONNREFUSED C:\\secret\\path"), {
    code: "ECONNREFUSED",
  });
  await assert.rejects(
    startApplication(
      { ...config, port: 0 },
      {
        createPool: () => fakePool,
        verifyMigrations: async () => {
          throw connectionError;
        },
        startHttpServer: async () => {
          listenCalls += 1;
          throw new Error("listen should not be called");
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StartupError);
      assert.equal(error.stage, "database");
      assert.match(error.message, /无法连接 MySQL/);
      assert.doesNotMatch(error.message, /secret|ECONNREFUSED/);
      return true;
    },
  );
  assert.equal(ended, 1);
  assert.equal(listenCalls, 0);
});

test("BASE-09: 监听失败时关闭已创建的连接池并给出安全中文提示", async () => {
  let ended = 0;
  const fakePool = makeFakePool(() => {
    ended += 1;
  });
  await assert.rejects(
    startApplication(
      { ...config, port: 0 },
      {
        createPool: () => fakePool,
        verifyMigrations: async () => undefined,
        startHttpServer: async () => {
          throw Object.assign(new Error("listen EADDRINUSE 127.0.0.1:8787"), { code: "EADDRINUSE" });
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StartupError);
      assert.equal(error.stage, "listen");
      assert.match(error.message, /端口已被占用/);
      return true;
    },
  );
  assert.equal(ended, 1);
});

test("BASE-09: 真实目录 + 测试 MySQL 的完整启动后监听可用，缺少迁移时不会监听", async () => {
  const runConfig: AppConfig = { ...config, port: 0 };
  const running = await startApplication(runConfig);
  try {
    for (const name of DATA_SUBDIRECTORIES) {
      const info = await lstat(path.join(config.dataDir, name));
      assert.equal(info.isDirectory(), true);
    }
    const address = running.server.address();
    assert.ok(address && typeof address === "object");
    // 生产入口默认启用 `/api` 访问门禁：未登录访问未知 API 也必须先被认证拦截。
    const response = await fetch(`http://127.0.0.1:${address.port}/api/not-there`);
    assert.equal(response.status, 401);
    assert.equal(
      (await response.json() as { error: { code: string } }).error.code,
      "UNAUTHENTICATED",
    );
  } finally {
    await closeServer(running.server);
    await running.pool.end();
  }

  await resetTestDatabase(adminPool);
  let listenCalls = 0;
  await assert.rejects(
    startApplication(runConfig, {
      startHttpServer: async () => {
        listenCalls += 1;
        throw new Error("listen should not be called");
      },
    }),
    (error: unknown) => {
      assert.ok(error instanceof StartupError);
      assert.equal(error.stage, "migrations");
      assert.match(error.message, /npm run db:migrate/);
      return true;
    },
  );
  assert.equal(listenCalls, 0);
});
