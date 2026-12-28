/** 资料库支持的文件分类与浏览器内预览方式。 */
export const FILE_SYSTEM_TYPES = [
  "image",
  "video",
  "audio",
  "pdf",
  "word",
  "excel",
  "text",
  "other",
] as const;

export type FileSystemType = (typeof FILE_SYSTEM_TYPES)[number];
export type PreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "docx"
  | "excel"
  | "text"
  | "none";

export interface FileClassification {
  readonly extension: string;
  readonly systemType: FileSystemType;
  readonly previewKind: PreviewKind;
  readonly mimeType: string;
}

type FileRule = Omit<FileClassification, "extension">;

function rule(
  systemType: FileSystemType,
  previewKind: PreviewKind,
  mimeType: string,
): FileRule {
  return { systemType, previewKind, mimeType };
}

const RULES: Readonly<Record<string, FileRule>> = Object.freeze({
  jpg: rule("image", "image", "image/jpeg"),
  jpeg: rule("image", "image", "image/jpeg"),
  png: rule("image", "image", "image/png"),
  gif: rule("image", "image", "image/gif"),
  webp: rule("image", "image", "image/webp"),
  bmp: rule("image", "image", "image/bmp"),
  svg: rule("image", "image", "image/svg+xml"),
  avif: rule("image", "image", "image/avif"),

  mp4: rule("video", "video", "video/mp4"),
  m4v: rule("video", "video", "video/mp4"),
  webm: rule("video", "video", "video/webm"),
  ogv: rule("video", "video", "video/ogg"),
  mov: rule("video", "video", "video/quicktime"),

  mp3: rule("audio", "audio", "audio/mpeg"),
  wav: rule("audio", "audio", "audio/wav"),
  ogg: rule("audio", "audio", "audio/ogg"),
  oga: rule("audio", "audio", "audio/ogg"),
  m4a: rule("audio", "audio", "audio/mp4"),
  aac: rule("audio", "audio", "audio/aac"),
  flac: rule("audio", "audio", "audio/flac"),
  opus: rule("audio", "audio", "audio/ogg"),

  pdf: rule("pdf", "pdf", "application/pdf"),

  docx: rule(
    "word",
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ),
  doc: rule("word", "none", "application/msword"),

  xlsx: rule("excel", "excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
  xls: rule("excel", "excel", "application/vnd.ms-excel"),
  csv: rule("excel", "excel", "text/csv"),

  txt: rule("text", "text", "text/plain; charset=utf-8"),
  md: rule("text", "text", "text/plain; charset=utf-8"),
  markdown: rule("text", "text", "text/plain; charset=utf-8"),
  log: rule("text", "text", "text/plain; charset=utf-8"),
  json: rule("text", "text", "text/plain; charset=utf-8"),
  xml: rule("text", "text", "text/plain; charset=utf-8"),
  yaml: rule("text", "text", "text/plain; charset=utf-8"),
  yml: rule("text", "text", "text/plain; charset=utf-8"),
  ini: rule("text", "text", "text/plain; charset=utf-8"),
  conf: rule("text", "text", "text/plain; charset=utf-8"),
  toml: rule("text", "text", "text/plain; charset=utf-8"),
  js: rule("text", "text", "text/plain; charset=utf-8"),
  mjs: rule("text", "text", "text/plain; charset=utf-8"),
  cjs: rule("text", "text", "text/plain; charset=utf-8"),
  ts: rule("text", "text", "text/plain; charset=utf-8"),
  tsx: rule("text", "text", "text/plain; charset=utf-8"),
  jsx: rule("text", "text", "text/plain; charset=utf-8"),
  css: rule("text", "text", "text/plain; charset=utf-8"),
  html: rule("text", "text", "text/plain; charset=utf-8"),
  htm: rule("text", "text", "text/plain; charset=utf-8"),
  sql: rule("text", "text", "text/plain; charset=utf-8"),
  sh: rule("text", "text", "text/plain; charset=utf-8"),
  ps1: rule("text", "text", "text/plain; charset=utf-8"),
  env: rule("text", "text", "text/plain; charset=utf-8"),
  gitignore: rule("text", "text", "text/plain; charset=utf-8"),
});

export const UNSUPPORTED_MIME_TYPE = "application/octet-stream";

export function isFileSystemType(value: string): value is FileSystemType {
  return (FILE_SYSTEM_TYPES as readonly string[]).includes(value);
}

/** 只按文件名后缀分类，绝不信任客户端声明的 MIME。 */
export function classifyFileName(originalName: string): FileClassification {
  const cleanName = originalName.replace(/\\/g, "/").split("/").pop() ?? "";
  const dot = cleanName.lastIndexOf(".");
  let extension = dot >= 0 ? cleanName.slice(dot + 1).toLowerCase() : "";
  if (!/^[a-z0-9]{1,32}$/.test(extension)) extension = "";
  const found = extension.length > 0 ? RULES[extension] : undefined;
  if (found) return { extension, ...found };
  return {
    extension,
    systemType: "other",
    previewKind: "none",
    mimeType: UNSUPPORTED_MIME_TYPE,
  };
}
