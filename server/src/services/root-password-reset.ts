import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import { hashPassword, validatePasswordPolicy } from "./password.js";

/** 本机 root 密码重置可用真实连接池或测试中的同形存储替身。 */
export type RootPasswordResetStore = Pick<Pool, "execute" | "getConnection">;

export interface RootPasswordResetResult {
  readonly adminId: number;
  /** 本次重置一并撤销的 root 旧会话数量。 */
  readonly revokedSessions: number;
}

/** 数据库中没有 root 管理员（例如尚未完成首次初始化）。 */
export class RootAdminNotFoundError extends Error {
  constructor() {
    super("未找到 root 管理员，无法重置密码");
    this.name = "RootAdminNotFoundError";
  }
}

interface RootAdminRow extends RowDataPacket {
  id: number | string;
}

/**
 * 仅限服务器本机维护的 root 密码重置：在一个事务中锁定 root 行、更新密码哈希、
 * 撤销全部 root 会话。调用方必须先确认新密码满足策略与二次确认要求。
 * 错误对象中不携带密码或哈希；失败时事务回滚，旧密码与旧会话保持不变。
 */
export async function resetRootPassword(
  store: RootPasswordResetStore,
  newPassword: string,
): Promise<RootPasswordResetResult> {
  if (typeof newPassword !== "string") {
    throw new TypeError("密码必须是字符串");
  }
  validatePasswordPolicy(newPassword);

  // 在事务外完成耗时 scrypt，避免持锁计算；事务内再次验证 root 是否存在。
  const nextPasswordHash = await hashPassword(newPassword);

  return withTransaction(store, async (connection) => {
    const [rows] = await connection.execute<RootAdminRow[]>(
      "SELECT id FROM admins WHERE role = 'root' ORDER BY id LIMIT 1 FOR UPDATE",
    );
    const root = rows[0];
    if (!root) {
      throw new RootAdminNotFoundError();
    }
    const adminId = Number(root.id);

    const [updated] = await connection.execute<ResultSetHeader>(
      "UPDATE admins SET password_hash = ? WHERE id = ? AND role = 'root'",
      [nextPasswordHash, adminId],
    );
    if (updated.affectedRows !== 1) {
      throw new Error("更新 root 密码失败");
    }

    const [deleted] = await connection.execute<ResultSetHeader>(
      "DELETE FROM sessions WHERE admin_id = ?",
      [adminId],
    );
    return { adminId, revokedSessions: deleted.affectedRows };
  });
}
