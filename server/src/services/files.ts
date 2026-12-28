import type { Pool, RowDataPacket } from "mysql2/promise";
import {
  FILE_SYSTEM_TYPES,
  classifyFileName,
  isFileSystemType,
  type FileSystemType,
  type PreviewKind,
} from "./file-classification.js";

/** 资料库列表和预览页可安全展示的文件元数据。 */
export interface FileSummary {
  readonly id: number;
  readonly title: string;
  readonly description: string | null;
  readonly originalName: string;
  readonly extension: string;
  readonly size: number;
  readonly mimeType: string;
  readonly systemType: FileSystemType;
  readonly previewKind: PreviewKind;
  readonly uploaderName: string;
  readonly uploadedAt: string;
}

/** 服务端内部使用；storageKey 绝不出现在 API 响应中。 */
export interface FileRecord extends FileSummary {
  readonly storageKey: string;
}

export interface ListFilesOptions {
  readonly q?: string;
  readonly type?: FileSystemType;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface FilePage {
  readonly files: readonly FileSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export type FileQueryStore = Pick<Pool, "execute">;

interface FileRow extends RowDataPacket {
  id: number | string;
  title: string;
  description: string | null;
  original_name: string;
  storage_key: string;
  extension: string;
  size: number | string;
  mime_type: string;
  system_type: string;
  uploader_name: string;
  uploaded_at: Date | string;
}

interface CountRow extends RowDataPacket {
  total: number | string;
}

const FILE_COLUMNS = [
  "id",
  "title",
  "description",
  "original_name",
  "storage_key",
  "extension",
  "size",
  "mime_type",
  "system_type",
  "uploader_name",
  "uploaded_at",
].join(", ");

function toIsoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function mapFileRow(row: FileRow): FileRecord {
  const systemType = isFileSystemType(row.system_type) ? row.system_type : "other";
  const fallback = classifyFileName(row.original_name);
  // MIME 与预览方式按原始文件名的后缀计算，避免信任任何客户端输入或旧数据。
  const mimeType = row.mime_type === fallback.mimeType ? row.mime_type : fallback.mimeType;
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    originalName: row.original_name,
    storageKey: row.storage_key,
    extension: row.extension,
    size: Number(row.size),
    mimeType,
    systemType: systemType === fallback.systemType ? systemType : fallback.systemType,
    previewKind: fallback.previewKind,
    uploaderName: row.uploader_name,
    uploadedAt: toIsoDate(row.uploaded_at),
  };
}

function toSummary(record: FileRecord): FileSummary {
  const { storageKey: _storageKey, ...summary } = record;
  return summary;
}

export const FILE_PAGE_SIZE_MAX = 100;
export const FILE_PAGE_SIZE_DEFAULT = 24;

export async function listFiles(store: FileQueryStore, options: ListFilesOptions = {}): Promise<FilePage> {
  const q = options.q?.trim() ?? "";
  const pageSize = Math.min(
    Math.max(1, Math.trunc(options.pageSize ?? FILE_PAGE_SIZE_DEFAULT)),
    FILE_PAGE_SIZE_MAX,
  );
  const page = Math.max(1, Math.trunc(options.page ?? 1));
  const conditions: string[] = [];
  const filterParams: Array<string | number> = [];

  if (options.type && isFileSystemType(options.type)) {
    conditions.push("system_type = ?");
    filterParams.push(options.type);
  }
  if (q.length > 0) {
    conditions.push(
      "(LOCATE(?, title) > 0 OR LOCATE(?, original_name) > 0 OR LOCATE(?, COALESCE(description, '')) > 0)",
    );
    filterParams.push(q, q, q);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRows] = await store.execute<CountRow[]>(
    `SELECT COUNT(*) AS total FROM files ${where}`,
    filterParams,
  );
  const total = Number(countRows[0]?.total ?? 0);
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const safePage = totalPages > 0 ? Math.min(page, totalPages) : 1;
  const [rows] = await store.execute<FileRow[]>(
    `SELECT ${FILE_COLUMNS} FROM files ${where} ORDER BY uploaded_at DESC, id DESC LIMIT ? OFFSET ?`,
    [...filterParams, pageSize, (safePage - 1) * pageSize],
  );

  return {
    files: rows.map((row) => toSummary(mapFileRow(row))),
    total,
    page: safePage,
    pageSize,
    totalPages,
  };
}

export async function findFileRecord(
  store: FileQueryStore,
  id: number,
): Promise<FileRecord | null> {
  const [rows] = await store.execute<FileRow[]>(
    `SELECT ${FILE_COLUMNS} FROM files WHERE id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ? mapFileRow(rows[0]) : null;
}

export function publicFileSummary(record: FileRecord): FileSummary {
  return toSummary(record);
}

export const FILE_SYSTEM_TYPE_VALUES = FILE_SYSTEM_TYPES;
