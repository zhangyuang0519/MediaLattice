import assert from "node:assert/strict";
import { once } from "node:events";
import type { Server } from "node:http";
import { test } from "node:test";
import { Router } from "express";
import { createApp } from "../src/app.js";
import {
  CROSS_ORIGIN_ERROR_CODE,
  CROSS_ORIGIN_ERROR_MESSAGE,
  isSameOriginRequest,
} from "../src/middleware/same-origin.js";

interface TestContext {
  baseUrl: string;
  reached: () => number;
}

async function withProbeApp(run: (context: TestContext) => Promise<void>): Promise<void> {
  let reachedCount = 0;
  const apiRouter = Router();
  apiRouter.all("/probe", (req, res) => {
    reachedCount += 1;
    res.json({ ok: true, method: req.method });
  });
  apiRouter.post("/probe-json", (req, res) => {
    reachedCount += 1;
    res.json({ received: req.body });
  });

  const app = createApp({ apiRouter, requestLog: () => undefined });
  const server: Server = app.listen(0, "127.0.0.1");
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run({ baseUrl, reached: () => reachedCount });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

function assertOriginRejected(status: number, body: unknown, headers: Headers): void {
  assert.equal(status, 403);
  assert.match(headers.get("content-type") ?? "", /^application\/json/);
  assert.equal(headers.get("access-control-allow-origin"), null);
  assert.deepEqual(body, {
    error: { code: CROSS_ORIGIN_ERROR_CODE, message: CROSS_ORIGIN_ERROR_MESSAGE },
  });
}

test("SEC-01: GET 与 HEAD 不需要 Origin", async () => {
  await withProbeApp(async ({ baseUrl }) => {
    const get = await fetch(`${baseUrl}/api/probe`);
    assert.equal(get.status, 200);
    assert.deepEqual(await get.json(), { ok: true, method: "GET" });

    const head = await fetch(`${baseUrl}/api/probe`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });
});

test("SEC-01: 同源 Origin 允许 POST/PUT/PATCH/DELETE 到达业务处理器", async () => {
  await withProbeApp(async ({ baseUrl, reached }) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const hasBody = method !== "DELETE";
      const response = await fetch(`${baseUrl}/api/probe`, {
        method,
        headers: {
          Origin: baseUrl,
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
        },
        ...(hasBody ? { body: "{}" } : {}),
      });
      assert.equal(response.status, 200, method);
      assert.deepEqual(await response.json(), { ok: true, method });
    }
    assert.equal(reached(), 4);
  });
});

test("SEC-01: 所有非 GET/HEAD 方法缺失 Origin 都返回统一 403 且不进入处理器", async () => {
  await withProbeApp(async ({ baseUrl, reached }) => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const response = await fetch(`${baseUrl}/api/probe`, { method });
      assertOriginRejected(response.status, await response.json(), response.headers);
    }
    assert.equal(reached(), 0);
  });
});

test("SEC-01: 跨主机、跨端口、跨协议、null 与畸形 Origin 一律拒绝", async () => {
  await withProbeApp(async ({ baseUrl, reached }) => {
    const url = new URL(baseUrl);
    const rejectedOrigins = [
      `http://localhost:${url.port}`,
      `http://127.0.0.1:${Number(url.port) + 1}`,
      `https://127.0.0.1:${url.port}`,
      `http://127.0.0.1:${url.port}.evil.example`,
      `http://127.0.0.1.evil.example:${url.port}`,
      "null",
      "not a url",
      `${baseUrl}/path`,
    ];
    for (const origin of rejectedOrigins) {
      const response = await fetch(`${baseUrl}/api/probe`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: "{}",
      });
      assertOriginRejected(response.status, await response.json(), response.headers);
    }
    assert.equal(reached(), 0);
  });
});

test("SEC-01: 同源校验先于 JSON 解析；同源但非法 JSON 仍走统一 400", async () => {
  await withProbeApp(async ({ baseUrl, reached }) => {
    const crossOriginBadJson = await fetch(`${baseUrl}/api/probe-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{",
    });
    assertOriginRejected(crossOriginBadJson.status, await crossOriginBadJson.json(), crossOriginBadJson.headers);

    const sameOriginBadJson = await fetch(`${baseUrl}/api/probe-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: "{",
    });
    assert.equal(sameOriginBadJson.status, 400);
    assert.deepEqual(await sameOriginBadJson.json(), {
      error: { code: "INVALID_JSON", message: "请求体不是合法的 JSON" },
    });
    assert.equal(reached(), 0);
  });
});

test("SEC-01: 同源且合法 JSON 正常解析；跨站响应不附加 CORS 允许头", async () => {
  await withProbeApp(async ({ baseUrl }) => {
    const payload = { title: "同源写入" };
    const valid = await fetch(`${baseUrl}/api/probe-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify(payload),
    });
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { received: payload });

    const crossSite = await fetch(`${baseUrl}/api/probe-json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      body: "{}",
    });
    assert.equal(crossSite.status, 403);
    assert.equal(crossSite.headers.get("access-control-allow-origin"), null);
    assert.equal(crossSite.headers.get("access-control-allow-credentials"), null);
  });
});

test("SEC-01: 来源比较按 scheme + Host（含端口）规范化，不信任伪造的代理协议头", async () => {
  const baseHeaders = { host: "127.0.0.1:8787" };
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { ...baseHeaders, origin: "http://127.0.0.1:8787" } }),
    true,
  );
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { host: "localhost:5173", origin: "http://localhost:5173" } }),
    true,
  );
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { host: "[::1]:8787", origin: "http://[::1]:8787" } }),
    true,
  );
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { ...baseHeaders, origin: "https://127.0.0.1:8787" } }),
    false,
  );
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { ...baseHeaders, origin: "http://127.0.0.1:8787.evil.test" } }),
    false,
  );
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { ...baseHeaders, origin: "http://user@127.0.0.1:8787" } }),
    false,
  );
  assert.equal(isSameOriginRequest({ method: "POST", protocol: "http", headers: { origin: "http://127.0.0.1:8787" } }), false);
  assert.equal(
    isSameOriginRequest({ method: "POST", protocol: "http", headers: { host: "127.0.0.1:8787/bad", origin: "http://127.0.0.1:8787" } }),
    false,
  );
  assert.equal(isSameOriginRequest({ method: "GET", protocol: "http", headers: { host: "bad host" } }), true);
});
