import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { test } from "node:test";
import { Router } from "express";
import { createApp, JSON_BODY_LIMIT_BYTES, type CreateAppOptions } from "../src/app.js";
import { AppError, type ErrorLogEntry } from "../src/middleware/errors.js";
import type { RequestLogEntry } from "../src/middleware/request-logger.js";
import { describeListenFailure, formatListenUrl } from "../src/server.js";

interface TestContext {
  baseUrl: string;
  requestLogs: RequestLogEntry[];
  errorLogs: ErrorLogEntry[];
}

async function withApp(run: (context: TestContext) => Promise<void>, options: CreateAppOptions = {}): Promise<void> {
  const requestLogs: RequestLogEntry[] = [];
  const errorLogs: ErrorLogEntry[] = [];
  const app = createApp({
    ...options,
    requestLog: (entry) => requestLogs.push(entry),
    errorLog: (entry) => errorLogs.push(entry),
  });
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) {
    await once(server, "listening");
  }
  const address = server.address();
  assert.ok(address && typeof address === "object", "server should have a TCP address");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await run({ baseUrl, requestLogs, errorLogs });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function expectJsonError(body: unknown, code: string, message: string, details?: unknown): void {
  const expected: { code: string; message: string; details?: unknown } = { code, message };
  if (details !== undefined) {
    expected.details = details;
  }
  assert.deepEqual(body, { error: expected });
}

function headerMap(policy: string): Map<string, string> {
  return new Map(
    policy
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .map((part) => {
        const separator = part.indexOf(" ");
        return separator === -1 ? [part, ""] : [part.slice(0, separator), part.slice(separator + 1)];
      }),
  );
}

test("BASE-06: 未知 API 返回统一 JSON 404、基础安全响应头与请求日志", async () => {
  await withApp(async ({ baseUrl, requestLogs }) => {
    const response = await fetch(`${baseUrl}/api/not-there`);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("x-powered-by"), null);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/);

    const csp = headerMap(response.headers.get("content-security-policy") ?? "");
    assert.equal(csp.get("default-src"), "'self'");
    assert.equal(csp.get("script-src"), "'self'");
    assert.equal(csp.get("object-src"), "'none'");
    assert.equal(csp.get("frame-ancestors"), "'self'");
    assert.equal(csp.get("base-uri"), "'self'");
    assert.equal(csp.get("form-action"), "'self'");
    assert.ok(csp.has("img-src"));
    assert.ok(csp.has("media-src"));

    const body: unknown = await response.json();
    expectJsonError(body, "NOT_FOUND", "请求的资源不存在");

    const requestId = response.headers.get("x-request-id");
    assert.match(requestId ?? "", /^[0-9a-f-]{36}$/);
    assert.equal(requestLogs.length, 1);
    assert.deepEqual(
      { ...requestLogs[0], durationMs: 0 },
      { requestId, method: "GET", path: "/api/not-there", status: 404, durationMs: 0 },
    );
    assert.ok((requestLogs[0]?.durationMs ?? -1) >= 0);
  });
});

test("BASE-06: /api 挂载的 JSON 路由能收到解析后的请求体", async () => {
  const apiRouter = Router();
  apiRouter.post("/echo", (req, res) => {
    res.status(201).json({ received: req.body });
  });

  await withApp(
    async ({ baseUrl }) => {
      const payload = { title: "中文标题", nested: { tags: ["一", "二"] } };
      const response = await fetch(`${baseUrl}/api/echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify(payload),
      });
      assert.equal(response.status, 201);
      assert.deepEqual(await response.json(), { received: payload });
    },
    { apiRouter },
  );
});

test("BASE-06: 非法 JSON 返回 400 统一错误且不回显解析器原文", async () => {
  await withApp(async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/api/anything`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: "{\"title\": ",
    });
    assert.equal(response.status, 400);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
    const text = await response.text();
    expectJsonError(JSON.parse(text), "INVALID_JSON", "请求体不是合法的 JSON");
    assert.doesNotMatch(text, /SyntaxError|Unexpected|position|at\s/i);
    assert.doesNotMatch(text, /D:\\|server\\src/i);
  });
});

test("BASE-06: 超过 1 MiB 的 JSON 请求体返回 413 且不进入业务处理器", async () => {
  let reached = 0;
  const apiRouter = Router();
  apiRouter.post("/echo", (_req, res) => {
    reached += 1;
    res.json({ ok: true });
  });

  await withApp(
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/api/echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({ data: "x".repeat(JSON_BODY_LIMIT_BYTES) }),
      });
      assert.equal(response.status, 413);
      assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
      expectJsonError(await response.json(), "PAYLOAD_TOO_LARGE", "请求体超过大小限制");
      assert.equal(reached, 0);
    },
    { apiRouter },
  );
});

test("BASE-06: 同步与异步未知异常统一 500，不泄露内部文本、路径或堆栈", async () => {
  const secret = "DB_PASSWORD=super-secret C:\\Users\\owner\\secret.sql";
  const apiRouter = Router();
  apiRouter.get("/sync-fail", () => {
    throw new Error(secret);
  });
  apiRouter.get("/async-fail", async () => {
    throw new Error(secret);
  });
  apiRouter.get("/object-fail", () => {
    throw { status: 418, message: secret, stack: "at secret" };
  });

  await withApp(
    async ({ baseUrl, errorLogs }) => {
      for (const route of ["/sync-fail", "/async-fail", "/object-fail"]) {
        const response = await fetch(`${baseUrl}/api${route}`);
        assert.equal(response.status, 500, route);
        const text = await response.text();
        expectJsonError(JSON.parse(text), "INTERNAL_ERROR", "服务器内部错误");
        assert.doesNotMatch(text, /super-secret|secret\.sql|Users|stack|password/i, route);
      }

      assert.equal(errorLogs.length, 3);
      for (const entry of errorLogs) {
        assert.equal(entry.status, 500);
        assert.equal(entry.requestId.length, 36);
        assert.equal(entry.method, "GET");
      }
      assert.equal(errorLogs[0]?.name, "Error");
      assert.equal(errorLogs[0]?.code, null);
      assert.equal(errorLogs[1]?.name, "Error");
      assert.equal(errorLogs[2]?.name, "UnknownError");
      const serializedLogs = JSON.stringify(errorLogs);
      assert.doesNotMatch(serializedLogs, /super-secret|secret\.sql|Users|C:\\/i);
    },
    { apiRouter },
  );
});

test("BASE-06: AppError 只返回显式字段，details 可选，4xx 不写错误日志", async () => {
  const apiRouter = Router();
  apiRouter.get("/conflict", () => {
    throw new AppError(409, "UPLOAD_INCOMPLETE", "上传尚未完成", { missing: [1, 3] });
  });
  apiRouter.get("/bad", () => {
    throw new AppError(400, "BAD_INPUT", "输入有误");
  });

  await withApp(
    async ({ baseUrl, errorLogs }) => {
      const conflict = await fetch(`${baseUrl}/api/conflict`);
      assert.equal(conflict.status, 409);
      expectJsonError(await conflict.json(), "UPLOAD_INCOMPLETE", "上传尚未完成", { missing: [1, 3] });

      const bad = await fetch(`${baseUrl}/api/bad`);
      assert.equal(bad.status, 400);
      const badBody = await bad.json();
      expectJsonError(badBody, "BAD_INPUT", "输入有误");
      assert.deepEqual(Object.keys((badBody as { error: object }).error).sort(), ["code", "message"]);
      assert.equal(errorLogs.length, 0);
    },
    { apiRouter },
  );
});

test("BASE-06: 请求日志不含查询串、Cookie、Authorization 或请求体", async () => {
  await withApp(async ({ baseUrl, requestLogs }) => {
    const response = await fetch(`${baseUrl}/api/missing?token=QUERY_SECRET`, {
      method: "POST",
      headers: {
        Cookie: "ml_session=COOKIE_SECRET",
        Authorization: "Bearer AUTH_SECRET",
        "X-Api-Key": "HEADER_SECRET",
        "Content-Type": "application/json",
        Origin: baseUrl,
      },
      body: JSON.stringify({ password: "BODY_SECRET" }),
    });
    assert.equal(response.status, 404);
    await response.arrayBuffer();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(requestLogs.length, 1);
    assert.equal(requestLogs[0]?.path, "/api/missing");
    assert.equal(requestLogs[0]?.method, "POST");
    const serialized = JSON.stringify(requestLogs);
    assert.doesNotMatch(serialized, /QUERY_SECRET|COOKIE_SECRET|AUTH_SECRET|HEADER_SECRET|BODY_SECRET/);
    assert.equal(Object.keys(requestLogs[0] ?? {}).sort().join(","), "durationMs,method,path,requestId,status");
  });
});

test("BASE-06: 非 API 路径也返回 JSON 404 与安全头", async () => {
  await withApp(async ({ baseUrl }) => {
    const response = await fetch(`${baseUrl}/some/page`);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    expectJsonError(await response.json(), "NOT_FOUND", "请求的资源不存在");
  });
});

test("BASE-06: 监听地址格式化与常见监听错误中文提示", () => {
  assert.equal(formatListenUrl("127.0.0.1", 8787), "http://127.0.0.1:8787");
  assert.equal(formatListenUrl("::1", 8787), "http://[::1]:8787");
  assert.match(describeListenFailure({ code: "EADDRINUSE" }), /端口已被占用/);
  assert.match(describeListenFailure({ code: "EACCES" }), /没有权限/);
  assert.match(describeListenFailure({ code: "EADDRNOTAVAIL" }), /监听地址不可用/);
  assert.match(describeListenFailure(new Error("secret path")), /监听失败/);
  assert.doesNotMatch(describeListenFailure(new Error("secret path")), /secret path/);
});
