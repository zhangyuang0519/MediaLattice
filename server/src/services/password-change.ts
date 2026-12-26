import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import { hashPassword, validatePasswordPolicy, verifyPassword } from "./password.js";

/** 修改密码服务可用真实连接池或测试中的同形存储替身。 */
export type PasswordChangeStore = Pick<Pool, "execute" | "getConnection">;

export interface PasswordChangeResult {
  /** 本次改密一并撤销的旧会话数量。 */
  readonly revokedSessions: number;
}

/** 当前密码不匹配，或校验后已被另一个并发改密请求更新。 */
export class CurrentPasswordIncorrectError extends Error {
  constructor() {
    super("当前密码不正确");
    this.name = "CurrentPasswordIncorrectError";
  }
}

/** 认证之后管理员被停用或删除；由路由转换为统一的 401。 */
export class PasswordChangeAccountUnavailableError extends Error {
  constructor() {
    super("账号当前不可用");
    this.name = "PasswordChangeAccountUnavailableError";
  }
}

interface AdminPasswordRow extends RowDataPacket {
  password_hash: string;
  is_active: number | string;
}

/**
 * 为当前登录管理员修改自己的密码：
 * 1. 用当前哈希校验当前密码；不通过时不写库、不撤销任何会话；
 * 2. 新密码在事务外完成 scrypt 哈希，缩短持锁时间；
 * 3. 在事务中锁定管理员行，确认仍启用且哈希未被并发修改，更新密码哈希并删除该账号全部会话。
 *
 * 新密码策略、当前密码与确认密码的格式校验由调用方在进入本服务前完成；本服务仍会
 * 复核新密码策略。错误对象不携带密码、哈希或数据库原文。
 */
export async function changeOwnPassword(
  store: PasswordChangeStore,
  adminId: number,
  currentPassword: string,
  newPassword: string,
): Promise<PasswordChangeResult> {
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new RangeError("管理员 ID 必须是正整数");
  }
  if (typeof currentPassword !== "string" || typeof newPassword !== "string") {
    throw new TypeError("密码必须是字符串");
  }
  validatePasswordPolicy(newPassword);

  const [rows] = await store.execute<AdminPasswordRow[]>(
    "SELECT password_hash, is_active FROM admins WHERE id = ? LIMIT 1",
    [adminId],
  );
  const admin = rows[0];
  if (!admin || Number(admin.is_active) !== 1) {
    throw new PasswordChangeAccountUnavailableError();
  }

  if (!(await verifyPassword(currentPassword, admin.password_hash))) {
    throw new CurrentPasswordIncorrectError();
  }
  const nextPasswordHash = await hashPassword(newPassword);
  const expectedPasswordHash = admin.password_hash;

  return withTransaction(store, async (connection) => {
    // 两个并发改密请求中只有一个能基于旧哈希提交；后到者在此发现哈希已变化。
    const [lockedRows] = await connection.execute<AdminPasswordRow[]>(
      "SELECT password_hash, is_active FROM admins WHERE id = ? FOR UPDATE",
      [adminId],
    );
    const locked = lockedRows[0];
    if (!locked || Number(locked.is_active) !== 1) {
      throw new PasswordChangeAccountUnavailableError();
    }
    if (locked.password_hash !== expectedPasswordHash) {
      throw new CurrentPasswordIncorrectError();
    }

    const [updated] = await connection.execute<ResultSetHeader>(
      `UPDATE admins
          SET password_hash = ?
        WHERE id = ? AND is_active = 1 AND password_hash = ?`,
      [nextPasswordHash, adminId, expectedPasswordHash],
    );
    if (updated.affectedRows !== 1) {
      throw new Error("更新密码失败");
    }

    const [deleted] = await connection.execute<ResultSetHeader>(
      "DELETE FROM sessions WHERE admin_id = ?",
      [adminId],
    );
    return { revokedSessions: deleted.affectedRows };
  });
}
