import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import type { AdminListItem } from "./admin-list.js";
import { hashPassword, validatePasswordPolicy } from "./password.js";

/** 管理员状态变更与密码重置需要显式事务能力。 */
export type AdminMutationStore = Pick<Pool, "execute" | "getConnection">;

export interface AdminMutationResult {
  /** 更新后可安全返回的管理员资料，不包含密码哈希、令牌或会话信息。 */
  readonly admin: AdminListItem;
  /** 此操作事务中一并撤销的该账号会话数量。 */
  readonly revokedSessions: number;
}

/** 目标管理员不存在；路由将其转换为 404，不泄露其他管理员信息。 */
export class AdminNotFoundError extends Error {
  constructor() {
    super("管理员不存在");
    this.name = "AdminNotFoundError";
  }
}

/** root 受保护，不能通过管理员管理接口停用、启用或重置。 */
export class RootAdminProtectedError extends Error {
  constructor() {
    super("不能修改 root 管理员");
    this.name = "RootAdminProtectedError";
  }
}

interface LockedAdminRow extends RowDataPacket {
  readonly id: number | string;
  readonly username: string;
  readonly display_name: string;
  readonly role: string;
  readonly is_active: number | string;
  readonly created_at: Date | string;
  readonly last_login_at: Date | string | null;
}

function assertAdminId(adminId: number): void {
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new RangeError("管理员 ID 必须是正整数");
  }
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("管理员时间字段无效");
  }
  return date.toISOString();
}

function toAdminListItem(row: LockedAdminRow, isActive: boolean): AdminListItem {
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("管理员记录无效");
  }
  if (row.role !== "subadmin" || typeof row.username !== "string" || typeof row.display_name !== "string") {
    throw new Error("管理员记录无效");
  }
  return {
    id,
    username: row.username,
    displayName: row.display_name,
    role: "subadmin",
    isActive,
    createdAt: toIsoString(row.created_at),
    lastLoginAt: row.last_login_at === null ? null : toIsoString(row.last_login_at),
  };
}

/**
 * 锁定一个可管理目标并排除 root。所有管理员管理写操作先调用本函数，
 * 因此不存在的目标与 root 都会在任何 UPDATE / DELETE 前被拒绝。
 */
async function lockSubadmin(
  connection: Pick<Pool, "execute">,
  adminId: number,
): Promise<{ readonly row: LockedAdminRow; readonly wasActive: boolean }> {
  const [rows] = await connection.execute<LockedAdminRow[]>(
    `SELECT id, username, display_name, role, is_active, created_at, last_login_at
       FROM admins
      WHERE id = ?
      FOR UPDATE`,
    [adminId],
  );
  const row = rows[0];
  if (!row) {
    throw new AdminNotFoundError();
  }
  if (row.role === "root") {
    throw new RootAdminProtectedError();
  }
  if (row.role !== "subadmin") {
    throw new Error("管理员角色无效");
  }
  const activeFlag = Number(row.is_active);
  if (activeFlag !== 0 && activeFlag !== 1) {
    throw new Error("管理员启用状态无效");
  }
  return { row, wasActive: activeFlag === 1 };
}

/**
 * 停用或启用一个子管理员。状态更新与撤销会话在同一个事务中完成：
 * - 停用：写入 is_active=0 并删除该账号全部会话；
 * - 启用：写入 is_active=1；若账号此前处于停用状态，还会清除其间可能残留的会话，
 *   确保旧会话不会因重新启用而恢复；对已经启用的账号重复启用不会踢掉当前会话。
 * root 与不存在的目标在任何写操作前被拒绝。
 */
export async function setSubadminActive(
  store: AdminMutationStore,
  adminId: number,
  isActive: boolean,
): Promise<AdminMutationResult> {
  assertAdminId(adminId);
  if (typeof isActive !== "boolean") {
    throw new TypeError("启用状态必须是布尔值");
  }

  return withTransaction(store, async (connection) => {
    const { row, wasActive } = await lockSubadmin(connection, adminId);
    const nextActive = isActive;

    if (nextActive !== wasActive) {
      const [updated] = await connection.execute<ResultSetHeader>(
        "UPDATE admins SET is_active = ? WHERE id = ? AND role = 'subadmin'",
        [nextActive ? 1 : 0, adminId],
      );
      if (updated.affectedRows !== 1) {
        throw new Error("更新管理员状态失败");
      }
    }

    let revokedSessions = 0;
    // 停用必须撤销全部会话；从停用恢复为启用时也清理任何残留会话，避免旧会话复活。
    if (!nextActive || !wasActive) {
      const [deleted] = await connection.execute<ResultSetHeader>(
        "DELETE FROM sessions WHERE admin_id = ?",
        [adminId],
      );
      revokedSessions = deleted.affectedRows;
    }

    return {
      admin: toAdminListItem(row, nextActive),
      revokedSessions,
    };
  });
}

/**
 * 为子管理员设置新密码并撤销其全部旧会话。密码策略在哈希前校验，
 * scrypt 在事务外完成；事务内锁定目标、更新密码哈希并删除该账号的 sessions。
 * 不修改 role、is_active 或其他管理员。目标不存在或为 root 时不写库。
 */
export async function resetSubadminPassword(
  store: AdminMutationStore,
  adminId: number,
  newPassword: string,
): Promise<AdminMutationResult> {
  assertAdminId(adminId);
  if (typeof newPassword !== "string") {
    throw new TypeError("密码必须是字符串");
  }
  validatePasswordPolicy(newPassword);
  const nextPasswordHash = await hashPassword(newPassword);

  return withTransaction(store, async (connection) => {
    const { row, wasActive } = await lockSubadmin(connection, adminId);

    const [updated] = await connection.execute<ResultSetHeader>(
      "UPDATE admins SET password_hash = ? WHERE id = ? AND role = 'subadmin'",
      [nextPasswordHash, adminId],
    );
    if (updated.affectedRows !== 1) {
      throw new Error("重置管理员密码失败");
    }
    const [deleted] = await connection.execute<ResultSetHeader>(
      "DELETE FROM sessions WHERE admin_id = ?",
      [adminId],
    );

    return {
      admin: toAdminListItem(row, wasActive),
      revokedSessions: deleted.affectedRows,
    };
  });
}
