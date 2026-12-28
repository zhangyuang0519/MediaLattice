import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
} from "@playwright/test";
import type { ResultSetHeader } from "mysql2/promise";
import {
  AuthE2eRuntime,
  newApiContext,
  sessionCookieFromResponse,
  type SessionCookieReplay,
} from "./auth-runtime";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PASSWORD_MODULE = path.join(PROJECT_ROOT, "server", "dist", "services", "password.js");
const PASSWORD_MODULE_URL = pathToFileURL(PASSWORD_MODULE).href;

const ROOT_PASSWORD = "Lattice-E2E-Root-2026!";
const CHANGED_ROOT_PASSWORD = "Lattice-E2E-Changed-2026!";
const SUBADMIN_PASSWORD = "Lattice-E2E-Sub-2026!";
const WRONG_PASSWORD = "Wrong-E2E-Password-2026!";

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

interface AdminBody {
  admin: { id: number; username: string; displayName: string; role: "root" | "subadmin" };
}

let runtime: AuthE2eRuntime;
const apiContexts: APIRequestContext[] = [];

async function createApi(cookie?: string): Promise<APIRequestContext> {
  const context = await newApiContext(runtime, cookie);
  apiContexts.push(context);
  return context;
}

async function expectErrorBody(response: APIResponse, status: number, code: string): Promise<ErrorBody> {
  expect(response.status()).toBe(status);
  const body = (await response.json()) as ErrorBody;
  expect(body.error.code).toBe(code);
  expect(body.error.message.length).toBeGreaterThan(0);
  return body;
}

async function initializeRoot(
  api: APIRequestContext,
  password: string,
  displayName?: string,
): Promise<APIResponse> {
  return await api.post("/api/setup/init", {
    data: {
      password,
      confirmPassword: password,
      ...(displayName ? { displayName } : {}),
    },
  });
}

async function login(api: APIRequestContext, username: string, password: string): Promise<APIResponse> {
  return await api.post("/api/auth/login", { data: { username, password } });
}

async function browserSessionCookie(context: BrowserContext): Promise<SessionCookieReplay> {
  const cookie = (await context.cookies()).find((candidate) => candidate.name === "medialattice_session");
  if (!cookie) {
    throw new Error("浏览器上下文中没有 medialattice_session Cookie");
  }
  return { raw: `medialattice_session=${cookie.value}`, value: cookie.value };
}

function runResetCli(): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const command = process.platform === "win32" ? "cmd.exe" : "npm";
    const args =
      process.platform === "win32"
        ? ["/d", "/s", "/c", "npm run reset:root-password"]
        : ["run", "reset:root-password"];
    const child = spawn(command, args, {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        DB_NAME: runtime.config.db.name,
        DATA_DIR: runtime.config.dataDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", reject);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`reset:root-password 超时：\n${output}`));
    }, 60_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
    child.stdin?.write(`${CHANGED_ROOT_PASSWORD}\n${CHANGED_ROOT_PASSWORD}\n`);
    child.stdin?.end();
  });
}

function runNodeScript(script: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script, ...args],
      {
        cwd: PROJECT_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

async function hashPasswordWithServer(password: string): Promise<string> {
  const result = await runNodeScript(
    "const { hashPassword } = await import(process.argv[1]); process.stdout.write(await hashPassword(process.argv[2]));",
    [PASSWORD_MODULE_URL, password],
  );
  if (result.code !== 0) {
    throw new Error(`生成 E2E 子管理员密码哈希失败：\n${result.stderr}`);
  }
  return result.stdout.trim();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  runtime = await AuthE2eRuntime.create();
});

test.beforeEach(async () => {
  await runtime.prepareTest();
});

test.afterEach(async () => {
  while (apiContexts.length > 0) {
    await apiContexts.pop()?.dispose();
  }
  await runtime.stopServer().catch(() => undefined);
});

test.afterAll(async () => {
  if (runtime) {
    await runtime.dispose();
  }
});

test("AUTH-12: 未初始化时没有默认账号，首次打开只能进入 /setup", async ({ page }) => {
  const api = await createApi();
  const status = await api.get("/api/setup/status");
  expect(status.status()).toBe(200);
  await expect(status).toBeOK();
  expect(await status.json()).toEqual({ initialized: false });

  await expectErrorBody(await api.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await login(api, "root", ROOT_PASSWORD), 401, "INVALID_CREDENTIALS");

  await page.goto(`${runtime.baseUrl}/library`);
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByTestId("setup-page")).toBeVisible();
  await expect(page.getByText("系统尚无管理员", { exact: false })).toBeVisible();
  await expect(page.getByTestId("library-page")).toHaveCount(0);
});

test("AUTH-12: 两个并发初始化只成功一个，只产生一个 root 与一个会话", async () => {
  const first = await createApi();
  const second = await createApi();
  const firstPassword = "Lattice-E2E-Concurrent-A-2026!";
  const secondPassword = "Lattice-E2E-Concurrent-B-2026!";

  const responses = await Promise.all([
    initializeRoot(first, firstPassword, "并发初始化 A"),
    initializeRoot(second, secondPassword, "并发初始化 B"),
  ]);
  expect(responses.map((response) => response.status()).sort()).toEqual([201, 409]);
  const winnerIndex = responses.findIndex((response) => response.status() === 201);
  const loserIndex = winnerIndex === 0 ? 1 : 0;
  const winnerPassword = winnerIndex === 0 ? firstPassword : secondPassword;
  const loserPassword = winnerIndex === 0 ? secondPassword : firstPassword;
  await expectErrorBody(responses[loserIndex]!, 409, "ALREADY_INITIALIZED");

  const [adminRows] = await runtime.pool.query<Array<{ count: number }>>(
    "SELECT COUNT(*) AS count FROM admins WHERE role = 'root' AND username = 'root'",
  );
  const [sessionRows] = await runtime.pool.query<Array<{ count: number }>>(
    "SELECT COUNT(*) AS count FROM sessions",
  );
  expect(Number(adminRows[0]?.count)).toBe(1);
  expect(Number(sessionRows[0]?.count)).toBe(1);

  const loginClient = await createApi();
  await expectErrorBody(await login(loginClient, "root", loserPassword), 401, "INVALID_CREDENTIALS");
  const loggedIn = await login(loginClient, "root", winnerPassword);
  expect(loggedIn.status()).toBe(200);
  expect((await loggedIn.json() as AdminBody).admin.username).toBe("root");
  const afterInitialization = await second.get("/api/setup/status");
  expect(afterInitialization.status()).toBe(200);
  expect(await afterInitialization.json()).toEqual({ initialized: true });
});

test("AUTH-GATE: 空库真浏览器初始化、退出、统一凭据错误、登录、刷新保持会话", async ({
  page,
  context,
}) => {
  await page.goto(`${runtime.baseUrl}/library`);
  await expect(page).toHaveURL(/\/setup$/);

  await page.getByLabel("密码", { exact: true }).fill(ROOT_PASSWORD);
  await page.getByLabel("确认密码", { exact: true }).fill(ROOT_PASSWORD);
  await page.getByLabel(/显示名称/).fill("验收 root");
  await page.getByRole("button", { name: "创建管理员并进入资料库" }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  await expect(page.locator(".library-shell")).toContainText("验收 root");
  const firstCookie = await browserSessionCookie(context);

  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expectErrorBody(await (await createApi(firstCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");

  const formError = page.locator(".auth-form-error");
  await page.getByLabel("用户名", { exact: true }).fill("no-such-e2e-user");
  await page.getByLabel("密码", { exact: true }).fill(WRONG_PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(formError).toHaveText("用户名或密码错误");
  const unknownUserMessage = await formError.innerText();

  await page.getByLabel("用户名", { exact: true }).fill("root");
  await page.getByLabel("密码", { exact: true }).fill(WRONG_PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(formError).toHaveText(unknownUserMessage);
  await expect(page.getByLabel("密码", { exact: true })).toHaveValue("");

  await page.getByLabel("密码", { exact: true }).fill(ROOT_PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  expect(
    await page.evaluate(() => ({ local: window.localStorage.length, session: window.sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });

  const secondCookie = await browserSessionCookie(context);
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expectErrorBody(await (await createApi(secondCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
});

test("AUTH-12: 登录失败限流在成功后清零，连续 5 次失败后返回 429 与 Retry-After", async () => {
  const api = await createApi();
  const initialized = await initializeRoot(api, ROOT_PASSWORD, "限流测试 root");
  expect(initialized.status()).toBe(201);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await expectErrorBody(await login(api, "root", WRONG_PASSWORD), 401, "INVALID_CREDENTIALS");
  }
  expect((await login(api, "root", ROOT_PASSWORD)).status()).toBe(200);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await expectErrorBody(await login(api, "root", WRONG_PASSWORD), 401, "INVALID_CREDENTIALS");
  }
  const limited = await login(api, "root", ROOT_PASSWORD);
  expect(limited.status()).toBe(429);
  const body = (await limited.json()) as ErrorBody;
  expect(body.error.code).toBe("LOGIN_RATE_LIMITED");
  const retryAfter = Number(limited.headers()["retry-after"]);
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(900);
  expect(body.error.details?.retryAfterSeconds).toBe(retryAfter);
});

test("AUTH-12: 退出只撤销当前会话，其他管理员会话仍有效", async () => {
  const first = await createApi();
  const init = await initializeRoot(first, ROOT_PASSWORD, "多会话 root");
  expect(init.status()).toBe(201);
  const firstCookie = sessionCookieFromResponse(init, "root 初始化");
  const second = await createApi();
  const secondLogin = await login(second, "root", ROOT_PASSWORD);
  expect(secondLogin.status()).toBe(200);
  const secondCookie = sessionCookieFromResponse(secondLogin, "root 第二会话");

  expect((await first.get("/api/auth/me")).status()).toBe(200);
  expect((await second.get("/api/auth/me")).status()).toBe(200);

  expect((await first.post("/api/auth/logout")).status()).toBe(204);
  await expectErrorBody(await first.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(firstCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
  expect((await second.get("/api/auth/me")).status()).toBe(200);

  expect((await second.post("/api/auth/logout")).status()).toBe(204);
  await expectErrorBody(await (await createApi(secondCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
});

test("AUTH-12: 刷新与服务重启保持未过期会话，过期会话回登录页", async ({ page, context }) => {
  await page.goto(`${runtime.baseUrl}/setup`);
  await page.getByLabel("密码", { exact: true }).fill(ROOT_PASSWORD);
  await page.getByLabel("确认密码", { exact: true }).fill(ROOT_PASSWORD);
  await page.getByRole("button", { name: "创建管理员并进入资料库" }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  const cookie = await browserSessionCookie(context);

  await runtime.restartServer();
  await page.reload();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  expect((await (await createApi(cookie.raw)).get("/api/auth/me")).status()).toBe(200);

  await runtime.pool.execute(
    "UPDATE sessions SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE expires_at > UTC_TIMESTAMP()",
  );
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);
  await expectErrorBody(await (await createApi(cookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
});

test("AUTH-12: 修改自己的密码后旧密码和全部旧会话立即失效", async () => {
  const first = await createApi();
  const init = await initializeRoot(first, ROOT_PASSWORD, "改密 root");
  expect(init.status()).toBe(201);
  const firstCookie = sessionCookieFromResponse(init, "改密前第一会话");
  const second = await createApi();
  const secondLogin = await login(second, "root", ROOT_PASSWORD);
  expect(secondLogin.status()).toBe(200);
  const secondCookie = sessionCookieFromResponse(secondLogin, "改密前第二会话");

  const changed = await first.patch("/api/auth/password", {
    data: {
      currentPassword: ROOT_PASSWORD,
      newPassword: CHANGED_ROOT_PASSWORD,
      confirmPassword: CHANGED_ROOT_PASSWORD,
    },
  });
  expect(changed.status()).toBe(204);
  await expectErrorBody(await first.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await second.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(firstCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(secondCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");

  const fresh = await createApi();
  await expectErrorBody(await login(fresh, "root", ROOT_PASSWORD), 401, "INVALID_CREDENTIALS");
  expect((await login(fresh, "root", CHANGED_ROOT_PASSWORD)).status()).toBe(200);
});

test("AUTH-12: 停用或删除管理员后旧会话立即 401，重新启用后可以重新登录", async () => {
  const root = await createApi();
  expect((await initializeRoot(root, ROOT_PASSWORD, "管理员状态 root")).status()).toBe(201);

  const subadminHash = await hashPasswordWithServer(SUBADMIN_PASSWORD);
  const [inserted] = await runtime.pool.execute<ResultSetHeader>(
    "INSERT INTO admins (username, display_name, password_hash, role, is_active) VALUES (?, ?, ?, 'subadmin', 1)",
    ["e2e-subadmin", "E2E 子管理员", subadminHash],
  );
  const subadminId = inserted.insertId;

  const subadmin = await createApi();
  const subLogin = await login(subadmin, "e2e-subadmin", SUBADMIN_PASSWORD);
  expect(subLogin.status()).toBe(200);
  const subCookie = sessionCookieFromResponse(subLogin, "子管理员登录");
  expect((await subadmin.get("/api/auth/me")).status()).toBe(200);

  await runtime.pool.execute("UPDATE admins SET is_active = 0 WHERE id = ?", [subadminId]);
  await expectErrorBody(await subadmin.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(subCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await login(await createApi(), "e2e-subadmin", SUBADMIN_PASSWORD), 401, "INVALID_CREDENTIALS");

  await runtime.pool.execute("UPDATE admins SET is_active = 1 WHERE id = ?", [subadminId]);
  const subadminAgain = await createApi();
  expect((await login(subadminAgain, "e2e-subadmin", SUBADMIN_PASSWORD)).status()).toBe(200);
  await runtime.pool.execute("DELETE FROM admins WHERE id = ?", [subadminId]);
  await expectErrorBody(await subadminAgain.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await login(await createApi(), "e2e-subadmin", SUBADMIN_PASSWORD), 401, "INVALID_CREDENTIALS");
});

test("AUTH-12: 本机 npm run reset:root-password 撤销 root 全部会话且保留子管理员会话", async () => {
  const rootFirst = await createApi();
  const init = await initializeRoot(rootFirst, ROOT_PASSWORD, "CLI 重置 root");
  expect(init.status()).toBe(201);
  const rootFirstCookie = sessionCookieFromResponse(init, "CLI 重置前根会话 1");
  const rootSecond = await createApi();
  const secondLogin = await login(rootSecond, "root", ROOT_PASSWORD);
  expect(secondLogin.status()).toBe(200);
  const rootSecondCookie = sessionCookieFromResponse(secondLogin, "CLI 重置前根会话 2");

  const subadminHash = await hashPasswordWithServer(SUBADMIN_PASSWORD);
  await runtime.pool.execute(
    "INSERT INTO admins (username, display_name, password_hash, role, is_active) VALUES (?, ?, ?, 'subadmin', 1)",
    ["e2e-cli-subadmin", "CLI 子管理员", subadminHash],
  );
  const subadmin = await createApi();
  expect((await login(subadmin, "e2e-cli-subadmin", SUBADMIN_PASSWORD)).status()).toBe(200);

  const result = await runResetCli();
  expect(result.code).toBe(0);
  expect(result.output).toContain("root 密码已重置");
  expect(result.output).toContain("共撤销 2 个");
  expect(result.output).not.toContain(CHANGED_ROOT_PASSWORD);

  expect((await rootFirst.get("/api/auth/me")).status()).toBe(401);
  await expectErrorBody(await rootSecond.get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(rootFirstCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
  await expectErrorBody(await (await createApi(rootSecondCookie.raw)).get("/api/auth/me"), 401, "UNAUTHENTICATED");
  expect((await subadmin.get("/api/auth/me")).status()).toBe(200);

  const fresh = await createApi();
  await expectErrorBody(await login(fresh, "root", ROOT_PASSWORD), 401, "INVALID_CREDENTIALS");
  const newLogin = await login(fresh, "root", CHANGED_ROOT_PASSWORD);
  expect(newLogin.status()).toBe(200);
  expect((await fresh.get("/api/auth/me")).status()).toBe(200);
});
