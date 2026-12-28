import type { Pool, RowDataPacket } from "mysql2/promise";

/** 管理员列表只需要只读查询能力。 */
export type AdminListStore = Pick<Pool, "execute">;

export type AdminListRole = "root" | "subadmin";

/** 管理员列表中可安全返回给 root 的最小资料，不包含密码哈希、令牌或会话信息。 */
export interface AdminListItem {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: AdminListRole;
  readonly isActive: boolean;
  readonly createdAt: string;
  readonly lastLoginAt: string | null;
}

interface AdminListRow extends RowDataPacket {
  id: number | string;
  username: string;
  display_name: string;
  role: string;
  is_active: number | string;
  created_at: Date | string;
  last_login_at: Date | string | null;
}

function toIsoString(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error("管理员时间字段无效");
  }
  return date.toISOString();
}

function mapAdminListRow(row: AdminListRow): AdminListItem {
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("管理员记录无效");
  }
  if (row.role !== "root" && row.role !== "subadmin") {
    throw new Error("管理员角色无效");
  }
  const activeFlag = Number(row.is_active);
  if (activeFlag !== 0 && activeFlag !== 1) {
    throw new Error("管理员启用状态无效");
  }
  if (typeof row.username !== "string" || typeof row.display_name !== "string") {
    throw new Error("管理员记录无效");
  }
  return {
    id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    isActive: activeFlag === 1,
    createdAt: toIsoString(row.created_at),
    lastLoginAt: row.last_login_at === null ? null : toIsoString(row.last_login_at),
  };
}

/**
 * 返回 root 与全部子管理员（含已停用账号），按“root 在前，其后 id 升序”稳定排序。
 * 查询只选择展示所需字段，映射层也只输出固定的白名单字段，绝不透传密码哈希等列。
 */
export async function listAdmins(store: AdminListStore): Promise<AdminListItem[]> {
  const [rows] = await store.execute<AdminListRow[]>(
    `SELECT id, username, display_name, role, is_active, created_at, last_login_at
       FROM admins
      ORDER BY (role = 'root') DESC, id ASC`,
  );
  return rows.map(mapAdminListRow);
}
