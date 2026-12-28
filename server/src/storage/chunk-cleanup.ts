import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Pool, RowDataPacket } from "mysql2/promise";

/** 只清理服务端生成的规范 UUID 目录，数据库中的任意字符串都不能直接成为路径。 */
export const CHUNK_DIRECTORY_NAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UnsafeChunkDirectoryError extends Error {
  constructor() {
    super("分块目录不安全，拒绝清理");
    this.name = "UnsafeChunkDirectoryError";
  }
}

export interface ChunkCleanupFailure {
  readonly uploadId: string;
  readonly error: unknown;
}

export interface ChunkCleanupResult {
  readonly removed: readonly string[];
  readonly failed: readonly ChunkCleanupFailure[];
}

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}

/** 校验上传 ID 并在 `DATA_DIR/chunks` 根目录内解析出唯一允许的目录。 */
export function resolveChunkDirectory(dataDir: string, uploadId: string): string {
  if (typeof uploadId !== "string" || !CHUNK_DIRECTORY_NAME_PATTERN.test(uploadId)) {
    throw new UnsafeChunkDirectoryError();
  }
  const chunksRoot = path.resolve(dataDir, "chunks");
  const candidate = path.resolve(chunksRoot, uploadId);
  if (path.dirname(candidate) !== chunksRoot || path.basename(candidate) !== uploadId) {
    throw new UnsafeChunkDirectoryError();
  }
  return candidate;
}

/**
 * 删除单个上传会话的分块目录。目录必须是 chunks 下的真实目录而不是符号链接；
 * 不存在视为已清理成功，便于取消、删除账号和启动清理重复执行。
 */
export async function removeChunkDirectory(dataDir: string, uploadId: string): Promise<void> {
  const directory = resolveChunkDirectory(dataDir, uploadId);
  let info;
  try {
    info = await lstat(directory);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return;
    throw error;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new UnsafeChunkDirectoryError();
  }
  await rm(directory, { recursive: true, force: true });
}

/**
 * 尽力删除一组已从数据库移除的会话目录；单个失败不阻断其余目录，并把失败项交还调用方，
 * 由下一次启动时的孤儿清理继续重试。调用方不得把失败细节直接返回给浏览器。
 */
export async function removeChunkDirectories(
  dataDir: string,
  uploadIds: readonly string[],
): Promise<ChunkCleanupResult> {
  const removed: string[] = [];
  const failed: ChunkCleanupFailure[] = [];
  for (const uploadId of new Set(uploadIds)) {
    try {
      await removeChunkDirectory(dataDir, uploadId);
      removed.push(uploadId);
    } catch (error) {
      failed.push({ uploadId, error });
    }
  }
  return { removed, failed };
}

/**
 * 启动清理兜底：chunks 下不被任何 upload_sessions 引用的真实 UUID 目录视为孤儿。
 * 只处理真实目录和非符号链接；无法识别的名字不碰，单个失败留给下一次启动重试。
 * 必须先完成迁移校验，确保 upload_sessions 存在后再调用。
 */
export async function cleanupOrphanChunkDirectories(
  store: Pick<Pool, "query">,
  dataDir: string,
): Promise<ChunkCleanupResult> {
  const [rows] = await store.query<RowDataPacket[]>("SELECT id FROM upload_sessions");
  const referenced = new Set(rows.map((row) => String(row.id)));
  const chunksRoot = path.resolve(dataDir, "chunks");

  let entries;
  try {
    entries = await readdir(chunksRoot, { withFileTypes: true });
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return { removed: [], failed: [] };
    throw error;
  }

  const removed: string[] = [];
  const failed: ChunkCleanupFailure[] = [];
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      !CHUNK_DIRECTORY_NAME_PATTERN.test(entry.name) ||
      referenced.has(entry.name)
    ) {
      continue;
    }
    try {
      await removeChunkDirectory(dataDir, entry.name);
      removed.push(entry.name);
    } catch (error) {
      failed.push({ uploadId: entry.name, error });
    }
  }
  return { removed, failed };
}
