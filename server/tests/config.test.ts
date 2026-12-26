import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CONFIG_DEFAULTS,
  ConfigError,
  PROJECT_ROOT,
  loadConfig,
  parseConfig,
} from "../src/config.js";

function expectConfigError(env: NodeJS.ProcessEnv, variable: string): ConfigError {
  try {
    parseConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError, `expected ConfigError, got ${String(error)}`);
    assert.equal(error.variable, variable);
    return error;
  }
  assert.fail(`expected ConfigError for ${variable}`);
}

test("parseConfig: 只填写 DB_PASSWORD 时使用全部基线默认值", () => {
  const config = parseConfig({ DB_PASSWORD: "test-only-password" });
  assert.equal(config.host, CONFIG_DEFAULTS.HOST);
  assert.equal(config.port, 8787);
  assert.equal(config.db.host, "127.0.0.1");
  assert.equal(config.db.port, 3306);
  assert.equal(config.db.name, "medialattice");
  assert.equal(config.db.user, "medialattice_app");
  assert.equal(config.db.ssl, false);
  assert.equal(config.db.connectionLimit, 10);
  assert.equal(config.dataDir, path.join(PROJECT_ROOT, "data"));
  assert.equal(config.maxUploadBytes, 10 * 1024 * 1024 * 1024);
  assert.equal(config.chunkSizeBytes, 5 * 1024 * 1024);
  assert.equal(config.uploadSessionTtlHours, 168);
  assert.equal(config.cookieSecure, false);
});

test("parseConfig: 显式值、布尔值和相对/绝对 DATA_DIR", () => {
  const absoluteDataDir = path.resolve(os.tmpdir(), "ml-config-absolute-data");
  const config = parseConfig({
    HOST: "0.0.0.0",
    PORT: "9001",
    DB_HOST: "db.internal",
    DB_PORT: "3307",
    DB_NAME: "media_test_1",
    DB_USER: "media_app",
    DB_PASSWORD: "explicit-password",
    DB_SSL: "TRUE",
    DB_CONNECTION_LIMIT: "25",
    DATA_DIR: "./runtime-data",
    MAX_UPLOAD_BYTES: "1048576",
    CHUNK_SIZE_BYTES: "1048576",
    UPLOAD_SESSION_TTL_HOURS: "72",
    COOKIE_SECURE: "true",
  });
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 9001);
  assert.deepEqual(config.db, {
    host: "db.internal",
    port: 3307,
    name: "media_test_1",
    user: "media_app",
    password: "explicit-password",
    ssl: true,
    connectionLimit: 25,
  });
  assert.equal(config.dataDir, path.join(PROJECT_ROOT, "runtime-data"));
  assert.equal(config.maxUploadBytes, 1048576);
  assert.equal(config.chunkSizeBytes, 1048576);
  assert.equal(config.uploadSessionTtlHours, 72);
  assert.equal(config.cookieSecure, true);

  const absolute = parseConfig({ DB_PASSWORD: "test-only-password", DATA_DIR: absoluteDataDir });
  assert.equal(absolute.dataDir, absoluteDataDir);
});

test("parseConfig: 可选配置显式留空按未设置处理；布尔值不区分大小写", () => {
  const config = parseConfig({
    DB_PASSWORD: "test-only-password",
    PORT: "",
    DB_PORT: "   ",
    DB_CONNECTION_LIMIT: "",
    DB_SSL: "False",
    COOKIE_SECURE: "false",
    DATA_DIR: "",
    MAX_UPLOAD_BYTES: "",
    CHUNK_SIZE_BYTES: "",
    UPLOAD_SESSION_TTL_HOURS: "",
  });
  assert.equal(config.port, 8787);
  assert.equal(config.db.port, 3306);
  assert.equal(config.db.ssl, false);
  assert.equal(config.cookieSecure, false);
  assert.equal(config.dataDir, path.join(PROJECT_ROOT, "data"));
});

test("parseConfig: DB_PASSWORD 缺失或为空必须报错，且不回显其他值", () => {
  expectConfigError({}, "DB_PASSWORD");
  expectConfigError({ DB_PASSWORD: "" }, "DB_PASSWORD");
  expectConfigError({ DB_PASSWORD: "   " }, "DB_PASSWORD");
  const error = expectConfigError({ DB_PASSWORD: "very-secret-password", PORT: "invalid" }, "PORT");
  assert.equal(error.message.includes("very-secret-password"), false);
});

test("parseConfig: 端口与池上限拒绝小数、越界、非数字", () => {
  for (const value of ["0", "65536", "12.5", "1e3", "abc", "-1", " 80 x"]) {
    expectConfigError({ DB_PASSWORD: "test-only-password", PORT: value }, "PORT");
    expectConfigError({ DB_PASSWORD: "test-only-password", DB_PORT: value }, "DB_PORT");
  }
  for (const value of ["0", "101", "2.5", "many"]) {
    expectConfigError(
      { DB_PASSWORD: "test-only-password", DB_CONNECTION_LIMIT: value },
      "DB_CONNECTION_LIMIT",
    );
  }
  assert.equal(parseConfig({ DB_PASSWORD: "p", PORT: "1" }).port, 1);
  assert.equal(parseConfig({ DB_PASSWORD: "p", PORT: "65535" }).port, 65535);
  assert.equal(
    parseConfig({ DB_PASSWORD: "p", DB_CONNECTION_LIMIT: "100" }).db.connectionLimit,
    100,
  );
});

test("parseConfig: 上传配置边界与分块 1–16 MiB 限制", () => {
  for (const value of ["0", "-1", "abc", "1.5"]) {
    expectConfigError({ DB_PASSWORD: "p", MAX_UPLOAD_BYTES: value }, "MAX_UPLOAD_BYTES");
    expectConfigError({ DB_PASSWORD: "p", UPLOAD_SESSION_TTL_HOURS: value }, "UPLOAD_SESSION_TTL_HOURS");
  }
  expectConfigError({ DB_PASSWORD: "p", MAX_UPLOAD_BYTES: "9007199254740992" }, "MAX_UPLOAD_BYTES");
  expectConfigError({ DB_PASSWORD: "p", UPLOAD_SESSION_TTL_HOURS: "8761" }, "UPLOAD_SESSION_TTL_HOURS");
  for (const value of ["0", "1", "1048575"]) {
    expectConfigError({ DB_PASSWORD: "p", CHUNK_SIZE_BYTES: value }, "CHUNK_SIZE_BYTES");
  }
  expectConfigError({ DB_PASSWORD: "p", CHUNK_SIZE_BYTES: "16777217" }, "CHUNK_SIZE_BYTES");
  assert.equal(
    parseConfig({ DB_PASSWORD: "p", CHUNK_SIZE_BYTES: "1048576" }).chunkSizeBytes,
    1024 * 1024,
  );
  assert.equal(
    parseConfig({ DB_PASSWORD: "p", CHUNK_SIZE_BYTES: "16777216" }).chunkSizeBytes,
    16 * 1024 * 1024,
  );
});

test("parseConfig: 布尔值只接受 true/false", () => {
  for (const value of ["yes", "on", "1", "0", "truthy"]) {
    expectConfigError({ DB_PASSWORD: "p", DB_SSL: value }, "DB_SSL");
    expectConfigError({ DB_PASSWORD: "p", COOKIE_SECURE: value }, "COOKIE_SECURE");
  }
});

test("parseConfig: 数据库名、用户、主机与 DATA_DIR 的非法值", () => {
  for (const value of ["bad-name", "a b", "", "x".repeat(65), "a;b"]) {
    expectConfigError({ DB_PASSWORD: "p", DB_NAME: value }, "DB_NAME");
  }
  expectConfigError({ DB_PASSWORD: "p", DB_USER: "bad\nuser" }, "DB_USER");
  expectConfigError({ DB_PASSWORD: "p", HOST: "127.0.0.1:80" }, "HOST");
  expectConfigError({ DB_PASSWORD: "p", DB_HOST: "host name" }, "DB_HOST");
  expectConfigError({ DB_PASSWORD: "p", DATA_DIR: PROJECT_ROOT }, "DATA_DIR");
  expectConfigError({ DB_PASSWORD: "p", DATA_DIR: path.join(PROJECT_ROOT, "web") }, "DATA_DIR");
  expectConfigError({ DB_PASSWORD: "p", DATA_DIR: path.join(PROJECT_ROOT, "web", "dist", "data") }, "DATA_DIR");
  expectConfigError({ DB_PASSWORD: "p", DATA_DIR: path.join(PROJECT_ROOT, "server", "data") }, "DATA_DIR");
  expectConfigError({ DB_PASSWORD: "p", DATA_DIR: path.join(PROJECT_ROOT, "tests", "data") }, "DATA_DIR");
});

test("loadConfig: 读取指定 .env，且已有环境变量优先", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialattice-config-"));
  const envFile = path.join(tempDir, ".env");
  fs.writeFileSync(envFile, ["# test", "PORT=9999", "DB_PASSWORD=from-file-value", "DB_SSL=true"].join("\n"));
  try {
    const fromFile = loadConfig({ envFile, env: {} });
    assert.equal(fromFile.port, 9999);
    assert.equal(fromFile.db.password, "from-file-value");
    assert.equal(fromFile.db.ssl, true);

    const overridden = loadConfig({
      envFile,
      env: { PORT: "8888", DB_PASSWORD: "from-process-value" },
    });
    assert.equal(overridden.port, 8888);
    assert.equal(overridden.db.password, "from-process-value");

    assert.throws(
      () => loadConfig({ envFile: false, env: {} }),
      (error: unknown) => error instanceof ConfigError && error.variable === "DB_PASSWORD",
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("loadConfig: 实际根目录 .env 可用且能区分本地 3307 配置（不打印密码）", () => {
  const config = loadConfig({ env: {} });
  assert.equal(config.db.password.length > 0, true);
  assert.equal(config.db.password.length, 48);
  assert.equal(config.db.port, 3307);
  assert.equal(config.port, 8787);
});
