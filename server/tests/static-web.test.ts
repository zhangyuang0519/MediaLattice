import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.js";

const INDEX_MARKER = "fixture-index-marker";
const ASSET_MARKER = "fixture-asset-marker";
const DATA_MARKER = "fixture-data-secret";
const OUTSIDE_MARKER = "fixture-outside-secret";
const STATIC_DOTFILE_SECRET = "fixture-static-dotfile-secret";

interface StaticContext {
  baseUrl: string;
}

interface StaticFixtureOptions {
  withIndex?: boolean;
}

async function withStaticWeb(
  run: (context: StaticContext) => Promise<void>,
  fixtureOptions: StaticFixtureOptions = {},
): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "medialattice-static-"));
  const distDir = path.join(tempDir, "dist");
  const assetsDir = path.join(distDir, "assets");
  const dataDir = path.join(tempDir, "data");
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    path.join(distDir, "assets", "app.js"),
    `window.__fixture = "${ASSET_MARKER}";\n`,
  );
  fs.writeFileSync(path.join(distDir, "assets", "app.css"), "body { color: #123456; }\n");
  fs.writeFileSync(path.join(distDir, ".env"), `STATIC_DOTFILE=${STATIC_DOTFILE_SECRET}\n`);
  fs.writeFileSync(path.join(dataDir, "secret.txt"), DATA_MARKER);
  fs.writeFileSync(path.join(tempDir, "outside.txt"), OUTSIDE_MARKER);
  if (fixtureOptions.withIndex !== false) {
    fs.writeFileSync(
      path.join(distDir, "index.html"),
      `<!doctype html><html lang="zh-CN"><body><div id="root">${INDEX_MARKER}</div></body></html>`,
    );
  }

  const app = createApp({
    webDistDir: distDir,
    requestLog: () => {},
    errorLog: () => {},
  });
  const server = app.listen(0, "127.0.0.1");
  if (!server.listening) {
    await once(server, "listening");
  }
  const address = server.address();
  assert.ok(address && typeof address === "object", "server should have a TCP address");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await run({ baseUrl });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function assertJsonNotFound(response: Response): Promise<void> {
  assert.equal(response.status, 404);
  assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
  assert.deepEqual(await response.json(), {
    error: { code: "NOT_FOUND", message: "请求的资源不存在" },
  });
}

interface RawGetResult {
  status: number;
  body: string;
}

/** fetch 会先规范化 URL 中的路径段；安全检查要用原始请求路径验证编码绕过。 */
function rawGet(baseUrl: string, rawPath: string): Promise<RawGetResult> {
  const target = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port),
        method: "GET",
        path: rawPath,
        headers: { accept: "*/*" },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    request.on("error", reject);
    request.end();
  });
}

test("BASE-07: 生产静态资源与页面导航 SPA 回退可用并保留安全头", async () => {
  await withStaticWeb(async ({ baseUrl }) => {
    const home = await fetch(`${baseUrl}/`, { headers: { accept: "text/html" } });
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await home.text(), new RegExp(INDEX_MARKER));
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    assert.ok(home.headers.get("content-security-policy"));
    assert.equal(home.headers.get("cache-control"), "no-cache");

    const asset = await fetch(`${baseUrl}/assets/app.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type") ?? "", /javascript/);
    assert.match(await asset.text(), new RegExp(ASSET_MARKER));

    const style = await fetch(`${baseUrl}/assets/app.css`);
    assert.equal(style.status, 200);
    assert.match(style.headers.get("content-type") ?? "", /^text\/css/);

    const deepLink = await fetch(`${baseUrl}/library/section/item?view=detail`, {
      headers: { accept: "text/html,application/xhtml+xml;q=0.9" },
    });
    assert.equal(deepLink.status, 200);
    assert.match(deepLink.headers.get("content-type") ?? "", /^text\/html/);
    assert.match(await deepLink.text(), new RegExp(INDEX_MARKER));
    assert.equal(deepLink.headers.get("cache-control"), "no-cache");
    assert.ok(deepLink.headers.get("content-security-policy"));

    const head = await fetch(`${baseUrl}/library/section/item`, {
      method: "HEAD",
      headers: { accept: "text/html" },
    });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  });
});

test("BASE-07: 非页面请求、缺失静态资源与非 GET 请求不回退 SPA", async () => {
  await withStaticWeb(async ({ baseUrl }) => {
    const missingAsset = await fetch(`${baseUrl}/assets/missing.js`, { headers: { accept: "*/*" } });
    await assertJsonNotFound(missingAsset);

    const apiAccept = await fetch(`${baseUrl}/library/section/item`, {
      headers: { accept: "application/json" },
    });
    await assertJsonNotFound(apiAccept);

    const post = await fetch(`${baseUrl}/library/section/item`, {
      method: "POST",
      headers: { accept: "text/html", Origin: baseUrl },
    });
    await assertJsonNotFound(post);
  });
});

test("BASE-07: /api 下未知路由即使接受 HTML 也始终返回 JSON 404", async () => {
  await withStaticWeb(async ({ baseUrl }) => {
    for (const pathname of ["/api", "/api/", "/api/not-there", "/api/files/missing", "/api/uploads/123"]) {
      const response = await fetch(`${baseUrl}${pathname}`, { headers: { accept: "text/html" } });
      await assertJsonNotFound(response);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }

    const post = await fetch(`${baseUrl}/api/not-there`, {
      method: "POST",
      headers: { accept: "text/html", "content-type": "application/json", Origin: baseUrl },
      body: "{}",
    });
    await assertJsonNotFound(post);
    assert.equal(post.headers.get("cache-control"), "no-store");
  });
});

test("BASE-07: 只托管 web/dist，data、点文件、上级文件与编码穿越都不可读取", async () => {
  await withStaticWeb(async ({ baseUrl }) => {
    for (const pathname of ["/data/secret.txt", "/secret.txt", "/outside.txt", "/package.json", "/.env"]) {
      const response = await fetch(`${baseUrl}${pathname}`, { headers: { accept: "*/*" } });
      const body = await response.clone().text();
      await assertJsonNotFound(response);
      assert.doesNotMatch(body, new RegExp(`${DATA_MARKER}|${OUTSIDE_MARKER}|${STATIC_DOTFILE_SECRET}`));
    }

    const htmlDotfile = await fetch(`${baseUrl}/.env`, { headers: { accept: "text/html" } });
    const htmlDotfileBody = await htmlDotfile.clone().text();
    await assertJsonNotFound(htmlDotfile);
    assert.doesNotMatch(htmlDotfileBody, new RegExp(STATIC_DOTFILE_SECRET));

    for (const rawPath of [
      "/../outside.txt",
      "/..%2foutside.txt",
      "/%2e%2e%2foutside.txt",
      "/assets/..%2f..%2foutside.txt",
      "/assets/%2e%2e%5c%2e%2e%5coutside.txt",
    ]) {
      const response = await rawGet(baseUrl, rawPath);
      assert.ok([400, 403, 404].includes(response.status), `unexpected status for ${rawPath}: ${response.status}`);
      assert.doesNotMatch(response.body, new RegExp(`${OUTSIDE_MARKER}|${DATA_MARKER}`));
    }
  });
});

test("BASE-07: 缺少 index.html 时页面导航回退返回 JSON 404 而不是 500", async () => {
  await withStaticWeb(
    async ({ baseUrl }) => {
      const page = await fetch(`${baseUrl}/library/section/item`, { headers: { accept: "text/html" } });
      await assertJsonNotFound(page);
      const home = await fetch(`${baseUrl}/`, { headers: { accept: "text/html" } });
      await assertJsonNotFound(home);
      const asset = await fetch(`${baseUrl}/assets/app.js`);
      assert.equal(asset.status, 200);
    },
    { withIndex: false },
  );
});
