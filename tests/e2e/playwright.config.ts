import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(e2eDir, "..", "..");

/**
 * 优先使用完整 Chromium 缓存（部分机器只缓存了 chromium-* 而没有 headless shell）。
 * 其他环境不设置 executablePath，让 Playwright 使用自己安装的默认浏览器。
 */
function findChromiumExecutable(): string | undefined {
  const fromEnvironment = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?.trim();
  if (fromEnvironment) {
    return fromEnvironment;
  }
  const cacheRoot =
    process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "ms-playwright") : undefined);
  if (!cacheRoot || !existsSync(cacheRoot)) {
    return undefined;
  }
  const directories = readdirSync(cacheRoot)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((left, right) => Number(right.split("-")[1]) - Number(left.split("-")[1]));
  for (const directory of directories) {
    for (const relative of [["chrome-win", "chrome.exe"], ["chrome-linux", "chrome"]]) {
      const candidate = path.join(cacheRoot, directory, ...relative);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

const executablePath = findChromiumExecutable();

export default defineConfig({
  testDir: e2eDir,
  testMatch: /.*\.spec\.ts/,
  outputDir: path.join(projectRoot, "test-results", "e2e"),
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    browserName: "chromium",
    headless: true,
    viewport: { width: 1280, height: 800 },
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: executablePath ? { executablePath } : {},
  },
});
