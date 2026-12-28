import type { Pool, ResultSetHeader } from "mysql2/promise";
import { databaseErrorCode } from "../db/errors.js";
import { hashPassword, validatePasswordPolicy } from "./password.js";
import { LOGIN_USERNAME_MAX_CHARACTERS } from "./login.js";
import { ADMIN_DISPLAY_NAME_MAX_CHARACTERS } from "./setup.js";

/** 创建子管理员只需要参数化 INSERT 能力；测试可注入同形替身。 */
export type AdminCreateStore = Pick<Pool, "execute">;

export interface CreateSubadminInput {
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
  /** 可注入 UTC 时钟，默认系统当前时间。 */
  readonly now?: Date;
}

/** 新建账号可安全返回的白名单资料，不包含密码哈希、令牌或会话信息。 */
export interface CreatedSubadmin {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: "subadmin";
  readonly isActive: true;
  readonly createdAt: string;
  readonly lastLoginAt: null;
}

/** 子管理员用户名已被占用；路由将其转换为 409，不区分冲突来自显式重复还是并发创建。 */
export class AdminUsernameTakenError extends Error {
  constructor() {
    super("用户名已存在");
    this.name = "AdminUsernameTakenError";
  }
}

function normalizeCreateInput(input: CreateSubadminInput): {
  readonly username: string;
  readonly displayName: string;
  readonly now: Date;
} {
  if (typeof input.username !== "string") {
    throw new TypeError("用户名必须是字符串");
  }
  const username = input.username.trim();
  const usernameLength = Array.from(username).length;
  if (usernameLength < 1 || usernameLength > LOGIN_USERNAME_MAX_CHARACTERS) {
    throw new RangeError("用户名长度无效");
  }

  if (typeof input.displayName !== "string") {
    throw new TypeError("显示名称必须是字符串");
  }
  const displayName = input.displayName.trim();
  const displayNameLength = Array.from(displayName).length;
  if (displayNameLength < 1 || displayNameLength > ADMIN_DISPLAY_NAME_MAX_CHARACTERS) {
    throw new RangeError("显示名称长度无效");
  }

  if (typeof input.password !== "string") {
    throw new TypeError("密码必须是字符串");
  }
  // 在哈希与写库之前执行：弱密码不会产生 scrypt 计算，也不会插入任何行。
  validatePasswordPolicy(input.password);

  const now = input.now ?? new Date();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new RangeError("创建时间无效");
  }
  return { username, displayName, now };
}

/**
 * 创建一个启用状态的子管理员。角色与启用状态由本服务写死为 subadmin / 1，
 * 调用方不能指定。密码在事务外完成 scrypt 哈希；用户名唯一性由数据库唯一索引兜底，
 * 重复或并发冲突统一抛 AdminUsernameTakenError，不修改已有账号。
 */
export async function createSubadmin(
  store: AdminCreateStore,
  input: CreateSubadminInput,
): Promise<CreatedSubadmin> {
  const { username, displayName, now } = normalizeCreateInput(input);
  const passwordHash = await hashPassword(input.password);

  let adminId: number;
  try {
    const [result] = await store.execute<ResultSetHeader>(
      `INSERT INTO admins
         (username, display_name, password_hash, role, is_active, created_at)
       VALUES (?, ?, ?, 'subadmin', 1, ?)`,
      [username, displayName, passwordHash, now],
    );
    adminId = Number(result.insertId);
  } catch (error) {
    if (databaseErrorCode(error) === "ER_DUP_ENTRY") {
      throw new AdminUsernameTakenError();
    }
    throw error;
  }
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new Error("创建子管理员失败");
  }

  return {
    id: adminId,
    username,
    displayName,
    role: "subadmin",
    isActive: true,
    createdAt: now.toISOString(),
    lastLoginAt: null,
  };
}
