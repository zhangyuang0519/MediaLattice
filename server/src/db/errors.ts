/** 从 mysql2 错误（可能带 cause）中提取错误码。 */
export function databaseErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * 将数据库错误转成可对用户/运维展示的中文说明。
 * 不拼接原始 message，避免泄露 SQL、连接串、堆栈或绝对路径。
 */
export function describeDatabaseError(error: unknown): string {
  const code = databaseErrorCode(error);
  switch (code) {
    case "ECONNREFUSED":
      return "无法连接 MySQL：连接被拒绝，请确认 MySQL 已启动且 DB_HOST、DB_PORT 正确";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "无法连接 MySQL：找不到数据库主机，请检查 DB_HOST";
    case "ETIMEDOUT":
      return "连接 MySQL 超时，请检查网络与 DB_HOST、DB_PORT";
    case "ECONNRESET":
    case "PROTOCOL_CONNECTION_LOST":
    case "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR":
      return "与 MySQL 的连接已断开，请稍后重试";
    case "ER_ACCESS_DENIED_ERROR":
      return "MySQL 拒绝登录，请检查 DB_USER 与 DB_PASSWORD";
    case "PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED":
      // caching_sha2_password 在非 TLS 连接上要求服务器公钥；认证失败时 mysql2 也会抛这个错误码。
      return "MySQL 登录认证失败，请检查 DB_USER 与 DB_PASSWORD；连接远程 MySQL 时请启用 DB_SSL=true";
    case "ER_BAD_DB_ERROR":
      return "数据库不存在，请确认已创建 DB_NAME 指定的数据库";
    case "ER_DBACCESS_DENIED_ERROR":
      return "MySQL 账号没有访问该数据库的权限，或 DB_NAME 指定的数据库不存在，请检查 DB_NAME 与授权";
    case "ER_NO_SUCH_TABLE":
      return "数据库结构不完整，请先运行 npm run db:migrate";
    case "ER_TABLEACCESS_DENIED_ERROR":
    case "ER_COLUMNACCESS_DENIED_ERROR":
      return "MySQL 账号权限不足，请检查数据库授权";
    case "ER_LOCK_DEADLOCK":
    case "ER_LOCK_WAIT_TIMEOUT":
      return "数据库当前繁忙，请稍后重试";
    case "ER_DUP_ENTRY":
      return "数据已存在，请勿重复提交";
    default:
      return code ? `数据库操作失败（错误码：${code}）` : "数据库操作失败";
  }
}
