import { apiRequest, isRecord, throwInvalidResponse } from "./client";

export const FILE_TYPES = ["image", "video", "audio", "pdf", "word", "excel", "text", "other"] as const;
export type FileSystemType = (typeof FILE_TYPES)[number];
export type PreviewKind = "image" | "video" | "audio" | "pdf" | "docx" | "excel" | "text" | "none";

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

export interface FilePage {
  readonly files: FileSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface FileListQuery {
  readonly q?: string;
  readonly type?: FileSystemType | "all";
  readonly page?: number;
  readonly pageSize?: number;
}

const PREVIEW_KINDS: readonly PreviewKind[] = ["image", "video", "audio", "pdf", "docx", "excel", "text", "none"];

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseFile(value: unknown): FileSummary {
  if (!isRecord(value)) throwInvalidResponse();
  const {
    id,
    title,
    description,
    originalName,
    extension,
    size,
    mimeType,
    systemType,
    previewKind,
    uploaderName,
    uploadedAt,
  } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) throwInvalidResponse();
  if (typeof title !== "string" || typeof originalName !== "string" || typeof extension !== "string") {
    throwInvalidResponse();
  }
  if (description !== null && typeof description !== "string") throwInvalidResponse();
  if (!isFiniteNonNegative(size) || typeof mimeType !== "string") throwInvalidResponse();
  if (typeof systemType !== "string" || !(FILE_TYPES as readonly string[]).includes(systemType)) {
    throwInvalidResponse();
  }
  if (typeof previewKind !== "string" || !(PREVIEW_KINDS as readonly string[]).includes(previewKind)) {
    throwInvalidResponse();
  }
  if (typeof uploaderName !== "string" || typeof uploadedAt !== "string") throwInvalidResponse();
  return {
    id,
    title,
    description,
    originalName,
    extension,
    size,
    mimeType,
    systemType: systemType as FileSystemType,
    previewKind: previewKind as PreviewKind,
    uploaderName,
    uploadedAt,
  };
}

/** 登录后的资料库列表；只解析白名单字段，绝不接触存储路径。 */
export async function fetchFiles(query: FileListQuery = {}, options: { signal?: AbortSignal } = {}): Promise<FilePage> {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.type && query.type !== "all") params.set("type", query.type);
  if (query.page !== undefined) params.set("page", String(query.page));
  if (query.pageSize !== undefined) params.set("pageSize", String(query.pageSize));
  const suffix = params.toString();
  const data = await apiRequest<unknown>(`/api/files${suffix ? `?${suffix}` : ""}`, { signal: options.signal });
  if (!isRecord(data) || !Array.isArray(data.files)) throwInvalidResponse();
  if (!isFiniteNonNegative(data.total) || !isFiniteNonNegative(data.page) || !isFiniteNonNegative(data.pageSize)) {
    throwInvalidResponse();
  }
  if (!isFiniteNonNegative(data.totalPages)) throwInvalidResponse();
  return {
    files: data.files.map(parseFile),
    total: data.total,
    page: Math.max(1, data.page),
    pageSize: data.pageSize,
    totalPages: data.totalPages,
  };
}

/** 极简版直传单文件；原始文件名显式放在表单字段中，避免 multipart 文件名编码差异。 */
export async function uploadFile(file: File, options: { signal?: AbortSignal } = {}): Promise<FileSummary> {
  const form = new FormData();
  form.append("originalName", file.name);
  form.append("title", file.name);
  form.append("file", file, file.name);
  const data = await apiRequest<unknown>("/api/files", { method: "POST", body: form, signal: options.signal });
  if (!isRecord(data)) throwInvalidResponse();
  return parseFile(data.file);
}

export async function deleteFile(id: number, options: { signal?: AbortSignal } = {}): Promise<void> {
  await apiRequest<void>(`/api/files/${id}`, { method: "DELETE", signal: options.signal });
}

export function fileContentUrl(id: number): string {
  return `/api/files/${id}/content`;
}

export function fileDownloadUrl(id: number): string {
  return `/api/files/${id}/download`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function formatUploadedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
