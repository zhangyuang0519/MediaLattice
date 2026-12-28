import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { AuthE2eRuntime, newApiContext } from "./auth-runtime";

const ROOT_PASSWORD = "Lattice-E2E-Files-2026!";
const DISPLAY_NAME = "极简验收管理员";
const TEXT_CONTENT = "MediaLattice 真实内容预览：中文、符号 & <script>alert(1)</script>\n第二行。";

let runtime: AuthE2eRuntime;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  runtime = await AuthE2eRuntime.create();
});

test.beforeEach(async () => {
  await runtime.prepareTest();
});

test.afterEach(async () => {
  await runtime.stopServer().catch(() => undefined);
});

test.afterAll(async () => {
  if (runtime) await runtime.dispose();
});

async function initializeRoot(): Promise<void> {
  const api = await newApiContext(runtime);
  try {
    const response = await api.post("/api/setup/init", {
      data: {
        password: ROOT_PASSWORD,
        confirmPassword: ROOT_PASSWORD,
        displayName: DISPLAY_NAME,
      },
    });
    expect(response.status()).toBe(201);
  } finally {
    await api.dispose();
  }
}

async function login(page: Page): Promise<void> {
  await page.goto(`${runtime.baseUrl}/login`);
  await page.getByLabel("用户名").fill("root");
  await page.getByLabel("密码").fill(ROOT_PASSWORD);
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByTestId("library-page")).toBeVisible();
  await expect(page.getByText("欢迎，" + DISPLAY_NAME + "。")).toBeVisible();
}

async function upload(page: Page, files: Array<{ name: string; mimeType: string; buffer: Buffer }>): Promise<void> {
  await page.getByTestId("file-input").setInputFiles(files);
  await expect(page.getByText(`已上传 ${files.length} 个文件。`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("file-card")).toHaveCount(files.length);
}

function cardFor(page: Page, title: string) {
  return page.getByTestId("file-card").filter({ hasText: title });
}

async function openPreview(page: Page, title: string) {
  await cardFor(page, title).getByRole("button", { name: "预览", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: title })).toBeVisible();
  return dialog;
}

async function closePreview(page: Page): Promise<void> {
  await page.getByRole("button", { name: "关闭预览" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

function makePdf(): Buffer {
  const content = "BT /F1 18 Tf 24 120 Td (MediaLattice PDF preview) Tj ET";
  const bodies = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < bodies.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${bodies[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

async function makeDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      "</Types>",
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      "</Relationships>",
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>MediaLattice 文档预览</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>这是 Word 正文内容。</w:t></w:r></w:p></w:body></w:document>',
  );
  return await zip.generateAsync({ type: "nodebuffer" });
}

async function makeWorkbook(): Promise<Buffer> {
  const workbook = XLSX.utils.book_new();
  const first = XLSX.utils.aoa_to_sheet([
    ["部门", "数量"],
    ["研发部", 42],
    ["设计部", 7],
  ]);
  const second = XLSX.utils.aoa_to_sheet([["备注"], ["第二个工作表"]]);
  XLSX.utils.book_append_sheet(workbook, first, "项目");
  XLSX.utils.book_append_sheet(workbook, second, "备注");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

const PNG_PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR42mP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==",
  "base64",
);

test("资料库闭环：上传后能查看、预览文本/图片/Excel/Word/PDF，并能下载原文件", async ({ page }) => {
  await initializeRoot();
  await login(page);
  await expect(page.getByText("资料库还是空的")).toBeVisible();

  const docx = await makeDocx();
  const xlsx = await makeWorkbook();
  const files = [
    { name: "验收笔记.txt", mimeType: "text/plain", buffer: Buffer.from(TEXT_CONTENT, "utf8") },
    { name: "验收图片.png", mimeType: "image/png", buffer: PNG_PIXEL },
    { name: "季度表.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx },
    { name: "方案.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: docx },
    { name: "样本.pdf", mimeType: "application/pdf", buffer: makePdf() },
    { name: "暂不支持.zip", mimeType: "application/zip", buffer: Buffer.from("PK\u0003\u0004placeholder", "latin1") },
  ];
  await upload(page, files);

  let dialog = await openPreview(page, "验收笔记.txt");
  await expect(dialog.locator("pre.preview-text")).toHaveText(TEXT_CONTENT);
  await page.screenshot({ path: "test-results/e2e/files-text-preview.png", fullPage: true });
  await closePreview(page);

  dialog = await openPreview(page, "验收图片.png");
  await expect.poll(
    async () => await dialog.locator("img.preview-image").evaluate((element: HTMLImageElement) => element.naturalWidth),
  ).toBeGreaterThan(0);
  await closePreview(page);

  dialog = await openPreview(page, "季度表.xlsx");
  await expect(dialog.locator("table.preview-table")).toContainText("研发部");
  await expect(dialog.locator("table.preview-table td")).toContainText(["42", "7"]);
  await dialog.getByRole("button", { name: "备注", exact: true }).click();
  await expect(dialog.locator("table.preview-table")).toContainText("第二个工作表");
  await closePreview(page);

  dialog = await openPreview(page, "方案.docx");
  await expect(dialog.locator(".preview-docx-render")).toContainText("MediaLattice 文档预览", { timeout: 15_000 });
  await expect(dialog.locator(".preview-docx-render")).toContainText("这是 Word 正文内容。");
  await closePreview(page);

  dialog = await openPreview(page, "样本.pdf");
  const pdfFrame = dialog.locator("iframe.preview-pdf");
  await expect(pdfFrame).toHaveAttribute("src", /\/api\/files\/\d+\/content$/);
  const pdfResponse = await page.request.get(`${runtime.baseUrl}${await pdfFrame.getAttribute("src")}`);
  expect(pdfResponse.status()).toBe(200);
  expect(pdfResponse.headers()["content-type"]).toContain("application/pdf");
  expect(Buffer.compare(await pdfResponse.body(), makePdf())).toBe(0);
  await closePreview(page);

  dialog = await openPreview(page, "暂不支持.zip");
  await expect(dialog.getByText("暂不支持在线预览")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "下载原文件" }).first()).toBeVisible();
  await closePreview(page);

  const downloadPromise = page.waitForEvent("download");
  await cardFor(page, "验收笔记.txt").getByRole("link", { name: "下载", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("验收笔记.txt");
  const savedPath = await download.path();
  expect(savedPath).not.toBeNull();
  expect(await readFile(savedPath!, "utf8")).toBe(TEXT_CONTENT);

  await page.screenshot({ path: "test-results/e2e/files-library.png", fullPage: true });
});

test("永久删除：先二次确认，取消不删；确认后列表与磁盘清除，原地址立即失效", async ({ page }) => {
  await initializeRoot();
  await login(page);
  const files = [
    { name: "待删除 资料.txt", mimeType: "text/plain", buffer: Buffer.from("delete me", "utf8") },
    { name: "保留资料.txt", mimeType: "text/plain", buffer: Buffer.from("keep me", "utf8") },
  ];
  await upload(page, files);

  const listBefore = (await (await page.request.get(`${runtime.baseUrl}/api/files`)).json()) as {
    files: Array<{ id: number; title: string }>;
  };
  const target = listBefore.files.find((file) => file.title === "待删除 资料.txt");
  expect(target).toBeDefined();
  const uploadsDir = path.join(runtime.config.dataDir, "uploads");
  expect((await readdir(uploadsDir)).length).toBe(2);

  const targetCard = cardFor(page, "待删除 资料.txt");
  await targetCard.getByRole("button", { name: "删除", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("待删除 资料.txt");
  await expect(confirm).toContainText("删除后无法恢复");
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(targetCard).toBeVisible();

  await targetCard.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "永久删除" }).click();
  await expect(page.getByText("已永久删除“待删除 资料.txt”。")).toBeVisible();
  await expect(page.getByTestId("file-card")).toHaveCount(1);
  await expect(targetCard).toHaveCount(0);
  await expect(cardFor(page, "保留资料.txt")).toBeVisible();

  expect((await page.request.get(`${runtime.baseUrl}/api/files/${target!.id}/content`)).status()).toBe(404);
  expect((await page.request.get(`${runtime.baseUrl}/api/files/${target!.id}/download`)).status()).toBe(404);
  expect((await readdir(uploadsDir)).length).toBe(1);

  await page.reload();
  await expect(page.getByTestId("file-card")).toHaveCount(1);
  await expect(cardFor(page, "保留资料.txt")).toBeVisible();
  await expect(cardFor(page, "待删除 资料.txt")).toHaveCount(0);
});

test("接口保护：未登录不能读取；登录后 Range 预览返回正确片段，越界返回 416", async () => {
  const anonymous = await newApiContext(runtime);
  try {
    expect((await anonymous.get("/api/files")).status()).toBe(401);
    expect((await anonymous.get("/api/files/1/content")).status()).toBe(401);
    expect((await anonymous.delete("/api/files/1")).status()).toBe(401);
  } finally {
    await anonymous.dispose();
  }
  await initializeRoot();
  const api = await newApiContext(runtime);
  try {
    const loginResponse = await api.post("/api/auth/login", {
      data: { username: "root", password: ROOT_PASSWORD },
    });
    expect(loginResponse.status()).toBe(200);
    const uploadResponse = await api.post("/api/files", {
      multipart: {
        originalName: "分段读取.txt",
        title: "分段读取",
        file: { name: "range.txt", mimeType: "text/plain", buffer: Buffer.from("0123456789", "utf8") },
      },
    });
    expect(uploadResponse.status()).toBe(201);
    const uploaded = (await uploadResponse.json()) as { file: { id: number; originalName: string } };
    expect(uploaded.file.originalName).toBe("分段读取.txt");

    const partial = await api.get(`/api/files/${uploaded.file.id}/content`, {
      headers: { Range: "bytes=2-5" },
    });
    expect(partial.status()).toBe(206);
    expect(partial.headers()["content-range"]).toBe("bytes 2-5/10");
    expect(await partial.text()).toBe("2345");

    const invalid = await api.get(`/api/files/${uploaded.file.id}/content`, {
      headers: { Range: "bytes=20-30" },
    });
    expect(invalid.status()).toBe(416);
    expect(invalid.headers()["content-range"]).toBe("bytes */10");
  } finally {
    await api.dispose();
  }
});

test("手机打开：375px 窄屏能查看资料列表和预览，不出现横向溢出", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await initializeRoot();
  await login(page);
  const files = [
    { name: "手机查看笔记.txt", mimeType: "text/plain", buffer: Buffer.from("在窄屏上也能阅读的正文内容。\n第二行。", "utf8") },
    { name: "手机查看图片.png", mimeType: "image/png", buffer: PNG_PIXEL },
  ];
  await upload(page, files);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);

  const dialog = await openPreview(page, "手机查看笔记.txt");
  await expect(dialog.locator("pre.preview-text")).toContainText("在窄屏上也能阅读的正文内容。");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
  ).toBe(true);
  await expect(dialog.getByRole("button", { name: "关闭预览" })).toBeVisible();
  await page.screenshot({ path: "test-results/e2e/files-mobile-preview.png", fullPage: true });
  await closePreview(page);

  const imageDialog = await openPreview(page, "手机查看图片.png");
  await expect.poll(
    async () => await imageDialog.locator("img.preview-image").evaluate((element: HTMLImageElement) => element.naturalWidth),
  ).toBeGreaterThan(0);
  await closePreview(page);
  await page.screenshot({ path: "test-results/e2e/files-mobile-library.png", fullPage: true });
});
