import { lstat, mkdir } from "node:fs/promises";
import path from "node:path";

/** 数据目录下允许由服务创建的固定子目录；不存放数据库文件或静态资源。 */
export const DATA_SUBDIRECTORIES = ["uploads", "chunks"] as const;

function filesystemErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** 把文件系统错误转换成安全的中文说明，不包含绝对路径或原始错误消息。 */
export function describeDataDirectoryError(error: unknown): string {
  switch (filesystemErrorCode(error)) {
    case "EACCES":
    case "EPERM":
      return "没有权限创建或访问数据目录，请检查 DATA_DIR 及其上级目录的权限";
    case "ENOSPC":
    case "EDQUOT":
      return "数据目录所在磁盘空间不足，请清理空间后重试";
    case "EROFS":
      return "DATA_DIR 所在文件系统为只读，无法创建数据目录";
    case "ENOTDIR":
    case "EEXIST":
    case "EISDIR":
      return "DATA_DIR 的 uploads/chunks 路径结构无效，请检查是否与现有文件或符号链接冲突";
    case "ENAMETOOLONG":
      return "DATA_DIR 路径过长，请缩短后重试";
    case "ENOENT":
      return "找不到 DATA_DIR 的上级目录，请检查路径";
    default:
      return "无法准备 DATA_DIR 下的 uploads 和 chunks 目录，请检查路径与读写权限";
  }
}

export class DataDirectoryError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message);
    this.name = "DataDirectoryError";
    this.cause = options.cause;
  }
}

/**
 * BASE-09：启动时在任何数据库连接和端口监听之前创建固定子目录。
 * 只创建 dataDir 下的 uploads 与 chunks，不触碰其他文件；重复调用安全。
 */
export async function prepareDataDirectories(dataDir: string): Promise<void> {
  try {
    await mkdir(dataDir, { recursive: true });
    for (const name of DATA_SUBDIRECTORIES) {
      const target = path.join(dataDir, name);
      await mkdir(target, { recursive: true });
      const info = await lstat(target);
      if (!info.isDirectory() || info.isSymbolicLink()) {
        const error = new Error("data subdirectory is not a real directory") as NodeJS.ErrnoException;
        error.code = "ENOTDIR";
        throw error;
      }
    }
  } catch (error) {
    throw new DataDirectoryError(describeDataDirectoryError(error), { cause: error });
  }
}
