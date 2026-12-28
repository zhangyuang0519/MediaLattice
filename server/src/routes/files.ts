import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import multer, { MulterError } from "multer";
import type { ResultSetHeader } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import { createAuthGuards } from "../middleware/auth.js";
import { AppError } from "../middleware/errors.js";
import { classifyFileName, isFileSystemType, type FileSystemType } from "../services/file-classification.js";
import {
  FILE_PAGE_SIZE_MAX,
  findFileRecord,
  listFiles,
  publicFileSummary,
  type FileRecord,
} from "../services/files.js";
import type { SetupStore } from "../services/setup.js";
import { prepareDataDirectories } from "../storage/directories.js";

export interface FilesRouterOptions {
  readonly dataDir: string;
  readonly maxUploadBytes: number;
  /** 可注入 UTC 时钟；默认系统时间。 */
  readonly now?: () => Date;
}

const FILE_NOT_FOUND_MESSAGE = "文件不存在或已被删除";
const INVALID_FILE_ID_CODE = "INVALID_FILE_ID";
const STORED_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TITLE_MAX_CHARACTERS = 255;
const DESCRIPTION_MAX_CHARACTERS = 2000;
const SEARCH_MAX_CHARACTERS = 100;

function notFound(): AppError {
  return new AppError(404, "FILE_NOT_FOUND", FILE_NOT_FOUND_MESSAGE);
}

function parseFileId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new AppError(400, INVALID_FILE_ID_CODE, "文件 ID 无效");
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AppError(400, INVALID_FILE_ID_CODE, "文件 ID 无效");
  }
  return id;
}

function parsePositiveInteger(value: unknown, label: string, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new AppError(400, "INVALID_QUERY", `${label}必须是正整数`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > max) {
    throw new AppError(400, "INVALID_QUERY", `${label}超出允许范围`);
  }
  return parsed;
}

function queryString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 ** 3 && bytes % 1024 ** 3 === 0) return `${bytes / 1024 ** 3} GiB`;
  if (bytes >= 1024 ** 2 && bytes % 1024 ** 2 === 0) return `${bytes / 1024 ** 2} MiB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KiB`;
  return `${bytes} 字节`;
}

function sanitizeOriginalName(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const withoutControl = base.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (withoutControl.length === 0) {
    throw new AppError(400, "INVALID_FILE_NAME", "文件名无效");
  }
  return Array.from(withoutControl).slice(0, 255).join("");
}

/** 兼容部分浏览器/库对 multipart 文件名采用 latin1 解码的情况。 */
function recoverUploadedName(name: string): string {
  if (/[^\u0000-\u00ff]/.test(name)) return name;
  try {
    const decoded = Buffer.from(name, "latin1").toString("utf8");
    return decoded.includes("\uFFFD") ? name : decoded;
  } catch {
    return name;
  }
}

function fieldValue(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new AppError(400, "INVALID_UPLOAD_FIELD", "上传信息格式无效");
  }
  return value;
}

function resolveStoredPath(dataDir: string, storageKey: string): string {
  if (!STORED_KEY_PATTERN.test(storageKey)) throw notFound();
  const root = path.resolve(dataDir, "uploads");
  const candidate = path.resolve(root, storageKey);
  const relative = path.relative(root, candidate);
  if (relative.length === 0 || relative.startsWith("..") || path.isAbsolute(relative)) throw notFound();
  return candidate;
}

async function regularStoredFile(filePath: string): Promise<{ readonly size: number } | null> {
  try {
    const info = await lstat(filePath);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    return { size: info.size };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
  const safeName = fileName.replace(/[\r\n\u0000]/g, "");
  const fallback = safeName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").slice(0, 120) || "download";
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeRfc5987(safeName)}`;
}

type ParsedRange = { readonly start: number; readonly end: number } | "invalid";

/** 只接受单段 bytes Range；其余情况按 416 处理。 */
export function parseSingleRange(value: string, size: number): ParsedRange {
  if (!value.startsWith("bytes=")) return "invalid";
  const spec = value.slice("bytes=".length).trim();
  if (spec.length === 0 || spec.includes(",")) return "invalid";
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return "invalid";
  const startText = match[1] ?? "";
  const endText = match[2] ?? "";
  if (startText.length === 0 && endText.length === 0) return "invalid";
  if (size <= 0) return "invalid";

  if (startText.length === 0) {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    return { start: Math.max(size - suffix, 0), end: size - 1 };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return "invalid";
  const end = endText.length > 0 ? Number(endText) : size - 1;
  if (!Number.isSafeInteger(end) || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

function uploadError(error: unknown, maxUploadBytes: number): AppError | null {
  if (!(error instanceof MulterError)) return null;
  if (error.code === "LIMIT_FILE_SIZE") {
    return new AppError(413, "FILE_TOO_LARGE", `单个文件不能超过 ${formatByteLimit(maxUploadBytes)}`);
  }
  if (error.code === "LIMIT_UNEXPECTED_FILE" || error.code === "LIMIT_FILE_COUNT") {
    return new AppError(400, "UNEXPECTED_UPLOAD_FIELD", "一次只能上传一个文件，文件字段名必须是 file");
  }
  return new AppError(400, "INVALID_UPLOAD", "上传请求无效，请重试");
}

/**
 * 最小可用资料库 API：简单直传、列表、真实内容预览、原始下载和永久删除。
 * 后续断点续传会在保留现有表与认证能力的基础上替换直传入口。
 */
export function createFilesRouter(store: SetupStore, options: FilesRouterOptions): Router {
  const router = Router();
  const dataDir = options.dataDir;
  const maxUploadBytes = options.maxUploadBytes;
  const now = options.now ?? (() => new Date());
  const { requireAuth } = createAuthGuards({ store, now });
  const tempFiles = new WeakMap<Request, string>();

  async function cleanupTemp(req: Request): Promise<void> {
    const tempPath = tempFiles.get(req);
    if (!tempPath) return;
    tempFiles.delete(req);
    await rm(tempPath, { force: true }).catch(() => undefined);
  }

  const multerUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => callback(null, path.join(dataDir, "chunks")),
      filename: (req, _file, callback) => {
        const name = `direct-${randomUUID()}.upload`;
        tempFiles.set(req, path.join(dataDir, "chunks", name));
        callback(null, name);
      },
    }),
    limits: {
      fileSize: maxUploadBytes,
      files: 1,
      fields: 8,
      parts: 12,
      fieldSize: 16 * 1024,
      fieldNameSize: 100,
    },
  });

  const singleUpload: RequestHandler = (req, res, next) => {
    void prepareDataDirectories(dataDir).then(
      () => {
        multerUpload.single("file")(req, res, (error: unknown) => {
          if (!error) {
            next();
            return;
          }
          void cleanupTemp(req).finally(() => {
            next(uploadError(error, maxUploadBytes) ?? error);
          });
        });
      },
      (error: unknown) => next(error),
    );
  };

  router.use("/files", requireAuth);

  router.get("/files", async (req, res) => {
    const q = queryString(req.query.q)?.trim();
    if (q && Array.from(q).length > SEARCH_MAX_CHARACTERS) {
      throw new AppError(400, "INVALID_QUERY", `搜索词不能超过 ${SEARCH_MAX_CHARACTERS} 个字符`);
    }
    const rawType = queryString(req.query.type);
    let type: FileSystemType | undefined;
    if (rawType !== undefined && rawType !== "" && rawType !== "all") {
      if (!isFileSystemType(rawType)) throw new AppError(400, "INVALID_QUERY", "文件类型筛选项无效");
      type = rawType;
    }
    const page = parsePositiveInteger(req.query.page, "页码", 1_000_000);
    const pageSize = parsePositiveInteger(req.query.pageSize, "每页数量", FILE_PAGE_SIZE_MAX);
    const result = await listFiles(store, {
      ...(q ? { q } : {}),
      ...(type ? { type } : {}),
      ...(page === undefined ? {} : { page }),
      ...(pageSize === undefined ? {} : { pageSize }),
    });
    res.json(result);
  });

  router.get("/files/:id", async (req, res) => {
    const id = parseFileId(req.params.id);
    const record = await findFileRecord(store, id);
    if (!record) throw notFound();
    res.json({ file: publicFileSummary(record) });
  });

  router.post("/files", singleUpload, async (req, res) => {
    const uploaded = req.file;
    const tempPath = tempFiles.get(req);
    if (!uploaded || !tempPath) {
      await cleanupTemp(req);
      throw new AppError(400, "FILE_REQUIRED", "请选择要上传的文件");
    }

    let finalPath: string | undefined;
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const suppliedName = fieldValue(body, "originalName");
      const originalName = sanitizeOriginalName(
        suppliedName && suppliedName.trim().length > 0
          ? suppliedName
          : recoverUploadedName(uploaded.originalname),
      );

      const rawTitle = (fieldValue(body, "title") ?? "").trim();
      if (Array.from(rawTitle).length > TITLE_MAX_CHARACTERS) {
        throw new AppError(400, "TITLE_TOO_LONG", `标题不能超过 ${TITLE_MAX_CHARACTERS} 个字符`);
      }
      const title = rawTitle.length > 0 ? rawTitle : originalName;

      const rawDescription = fieldValue(body, "description");
      const description = rawDescription?.trim() ?? "";
      if (Array.from(description).length > DESCRIPTION_MAX_CHARACTERS) {
        throw new AppError(400, "DESCRIPTION_TOO_LONG", `描述不能超过 ${DESCRIPTION_MAX_CHARACTERS} 个字符`);
      }

      const info = await lstat(tempPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("upload temp file is invalid");
      const classification = classifyFileName(originalName);
      const checksum = await sha256File(tempPath);
      const storageKey = randomUUID();
      finalPath = resolveStoredPath(dataDir, storageKey);
      await rename(tempPath, finalPath);
      tempFiles.delete(req);

      const uploadedAt = now();
      let result: ResultSetHeader;
      try {
        const [inserted] = await store.execute<ResultSetHeader>(
          `INSERT INTO files
             (title, description, original_name, storage_key, extension, size, mime_type,
              checksum_sha256, system_type, folder_id, uploader_id, uploader_name, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
          [
            title,
            description.length > 0 ? description : null,
            originalName,
            storageKey,
            classification.extension,
            info.size,
            classification.mimeType,
            checksum,
            classification.systemType,
            req.auth!.admin.id,
            req.auth!.admin.displayName,
            uploadedAt,
          ],
        );
        result = inserted;
      } catch (error) {
        await rm(finalPath, { force: true }).catch(() => undefined);
        finalPath = undefined;
        throw error;
      }
      // 数据库记录已经提交到文件元数据表，正式文件不再属于临时清理范围。
      finalPath = undefined;

      const record: FileRecord = {
        id: result.insertId,
        title,
        description: description.length > 0 ? description : null,
        originalName,
        storageKey,
        extension: classification.extension,
        size: info.size,
        mimeType: classification.mimeType,
        systemType: classification.systemType,
        previewKind: classification.previewKind,
        uploaderName: req.auth!.admin.displayName,
        uploadedAt: uploadedAt.toISOString(),
      };
      res.status(201).json({ file: publicFileSummary(record) });
    } finally {
      await cleanupTemp(req);
      // 改名后、写库前发生失败时，外层 finally 也必须清掉正式文件。
      if (finalPath !== undefined) await rm(finalPath, { force: true }).catch(() => undefined);
    }
  });

  async function sendFile(
    req: Request,
    res: Response,
    next: NextFunction,
    disposition: "inline" | "attachment",
  ): Promise<void> {
    try {
      const id = parseFileId(req.params.id);
      const record = await findFileRecord(store, id);
      if (!record) throw notFound();
      const filePath = resolveStoredPath(dataDir, record.storageKey);
      const info = await regularStoredFile(filePath);
      if (!info) throw notFound();

      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Type", record.mimeType);
      res.setHeader("Content-Disposition", contentDisposition(disposition, record.originalName));
      if (record.mimeType === "image/svg+xml") {
        res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      }

      const rangeHeader = req.headers.range;
      let rangeStart: number | undefined;
      let rangeEnd: number | undefined;
      if (rangeHeader !== undefined) {
        const parsedRange = parseSingleRange(rangeHeader, info.size);
        if (parsedRange === "invalid") {
          res.setHeader("Content-Range", `bytes */${info.size}`);
          res.status(416).end();
          return;
        }
        rangeStart = parsedRange.start;
        rangeEnd = parsedRange.end;
      }

      const hasRange = rangeStart !== undefined && rangeEnd !== undefined;
      const start = rangeStart ?? 0;
      const end = rangeEnd ?? info.size - 1;
      res.status(hasRange ? 206 : 200);
      res.setHeader("Content-Length", String(info.size === 0 ? 0 : end - start + 1));
      if (hasRange) res.setHeader("Content-Range", `bytes ${start}-${end}/${info.size}`);
      if (req.method === "HEAD" || info.size === 0) {
        res.end();
        return;
      }

      const stream = createReadStream(filePath, { start, end });
      stream.on("error", (error: unknown) => next(error));
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      next(error);
    }
  }

  router.get("/files/:id/content", (req, res, next) => void sendFile(req, res, next, "inline"));
  router.get("/files/:id/download", (req, res, next) => void sendFile(req, res, next, "attachment"));

  router.delete("/files/:id", async (req, res) => {
    const id = parseFileId(req.params.id);
    await withTransaction(store, async (connection) => {
      await connection.execute("SELECT id FROM files WHERE id = ? FOR UPDATE", [id]);
      const record = await findFileRecord(connection, id);
      if (!record) throw notFound();
      const filePath = resolveStoredPath(dataDir, record.storageKey);
      await connection.execute("DELETE FROM files WHERE id = ?", [id]);
      // 和数据库删除放在同一事务里：磁盘删除失败则回滚，不留下“还看得到但打不开”的记录。
      await rm(filePath, { force: true });
    });
    res.status(204).end();
  });

  return router;
}
