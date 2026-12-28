import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { AuthE2eRuntime, newApiContext } from "./auth-runtime";

const ROOT_PASSWORD = "Lattice-E2E-AdminNav-Root-2026!";
const SUBADMIN_USERNAME = "nav-subadmin";
const SUBADMIN_PASSWORD = "Lattice-E2E-AdminNav-Sub-2026!";

let runtime: AuthE2eRuntime;
const apiContexts: APIRequestContext[] = [];

async function createApi(): Promise<APIRequestContext> {
  const context = await newApiContext(runtime);
  apiContexts.push(context);
  return context;
}

async function initializeRoot(api: APIRequestContext): Promise<void> {
  const response = await api.post("/api/setup/init", {
    data: {
      password: ROOT_PASSWORD,
      confirmPassword: ROOT_PASSWORD,
      displayName: "导航测试 root",
    },
  });
  expect(response.status()).toBe(201);
}

async function createSubadmin(api: APIRequestContext): Promise<void> {
  const response = await api.post("/api/admins", {
    data: {
      username: SUBADMIN_USERNAME,
      displayName: "导航测试子管理员",
      password: SUBADMIN_PASSWORD,
    },
  });
  expect(response.status()).toBe(201);
}

async function loginThroughUi(page: Page, username: string, password: string): Promise<void> {
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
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

test("ADM-06: 未登录访问 /admin 先去登录；root 侧栏有“管理员”且可进入专属页面", async ({
  page,
}) => {
  const api = await createApi();
  await initializeRoot(api);

  await page.goto(`${runtime.baseUrl}/admin`);
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("用户名", { exact: true })).toBeVisible();
  await expect(page.getByTestId("admin-page")).toHaveCount(0);

  await loginThroughUi(page, "root", ROOT_PASSWORD);
  const sidebar = page.getByTestId("app-sidebar");
  await expect(sidebar.getByRole("link", { name: "资料库" })).toBeVisible();
  const adminLink = sidebar.getByRole("link", { name: "管理员" });
  await expect(adminLink).toBeVisible();

  await adminLink.click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByTestId("admin-page")).toBeVisible();
  await expect(page.getByRole("heading", { name: "管理员", level: 1 })).toBeVisible();
  await expect(adminLink).toHaveAttribute("aria-current", "page");

  await page.reload();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByTestId("admin-page")).toBeVisible();
  await expect(page.getByTestId("app-sidebar").getByRole("link", { name: "管理员" })).toBeVisible();

  await page.setViewportSize({ width: 375, height: 812 });
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    html: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(widths.html).toBeLessThanOrEqual(widths.viewport);
  expect(widths.body).toBeLessThanOrEqual(widths.viewport);
});

test("ADM-06: 子管理员看不到管理员导航，直达 /admin 不请求账号数据且服务端仍返回 403", async ({
  page,
}) => {
  const api = await createApi();
  await initializeRoot(api);
  await createSubadmin(api);

  await page.goto(`${runtime.baseUrl}/login`);
  await loginThroughUi(page, SUBADMIN_USERNAME, SUBADMIN_PASSWORD);

  const sidebar = page.getByTestId("app-sidebar");
  await expect(sidebar.getByRole("link", { name: "资料库" })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: "管理员" })).toHaveCount(0);

  const adminApiRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/admins")) {
      adminApiRequests.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.goto(`${runtime.baseUrl}/admin`);
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByTestId("forbidden-page")).toBeVisible();
  await expect(page.getByText("无权限访问", { exact: true })).toBeVisible();
  await expect(page.getByTestId("admin-page")).toHaveCount(0);
  await expect(page.getByTestId("app-sidebar")).toHaveCount(0);
  expect(adminApiRequests).toEqual([]);

  const serverResult = await page.evaluate(async () => {
    const response = await fetch("/api/admins", { headers: { Accept: "application/json" } });
    return { status: response.status };
  });
  expect(serverResult.status).toBe(403);

  await page.getByRole("link", { name: "返回资料库" }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  await expect(page.getByTestId("app-sidebar").getByRole("link", { name: "管理员" })).toHaveCount(0);
});
