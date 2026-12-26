import { randomBytes } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { withTransaction } from "../db/transaction.js";
import { hashPassword, verifyPassword } from "./password.js";
import { createSession, type CreatedSession } from "./session.js";

/** 与 `admins.username` 的数据库列约束（VARCHAR(64)）保持一致。 */
export const LOGIN_USERNAME_MAX_CHARACTERS = 64;

export type AdminRole = "root" | "subadmin";

/** 可安全返回给前端的最小管理员资料，不包含密码哈希。 */
export interface LoginAdmin {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: AdminRole;
}

export interface LoginResult {
  readonly admin: LoginAdmin;
  /** 原始令牌只在本次内存结果中交给调用方写入 HttpOnly Cookie。 */
  readonly session: CreatedSession;
}

export type LoginStore = Pick<Pool, "execute" | "getConnection">;

interface AdminRow extends RowDataPacket {
  id: number | string;
  username: string;
  display_name: string;
  password_hash: string;
  role: string;
  is_active: number | string;
}

interface LockedAdminRow extends RowDataPacket {
  password_hash: string;
  is_active: number | string;
}

let dummyPasswordHash: Promise<string> | undefined;

function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHash) {
    dummyPasswordHash = hashPassword(randomBytes(32).toString("base64url")).catch((error: unknown) => {
      dummyPasswordHash = undefined;
      throw error;
    });
  }
  return dummyPasswordHash;
}

function toAdminRole(value: string): AdminRole | null {
  return value === "root" || value === "subadmin" ? value : null;
}

/**
 * 用用户名和明文密码验证一次登录；永不返回密码哈希。用户名或密码不匹配、账号停用
 * 或管理员角色异常时统一返回 null。不存在的用户名也执行一次 scrypt 校验，避免用耗时差异枚举账号。
 * 验证通过后才开启事务：锁住管理员行、确认启用状态与哈希未在等待期间变化，更新 last_login_at 并创建会话。
 */
export async function authenticateAdmin(
  store: LoginStore,
  username: string,
  password: string,
  now: Date = new Date(),
): Promise<LoginResult | null> {
  if (
    typeof username !== "string" ||
    username.length === 0 ||
    typeof password !== "string" ||
    password.length === 0 ||
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime())
  ) {
    return null;
  }

  const [rows] = await store.execute<AdminRow[]>(
    `SELECT id, username, display_name, password_hash, role, is_active
       FROM admins
      WHERE username = ?
      LIMIT 1`,
    [username],
  );
  const row = rows[0];

  let passwordValid = false;
  if (row) {
    passwordValid = await verifyPassword(password, row.password_hash);
  } else {
    await verifyPassword(password, await getDummyPasswordHash());
  }

  if (!row || !passwordValid || Number(row.is_active) !== 1) {
    return null;
  }
  const role = toAdminRole(row.role);
  if (role === null) return null;

  const admin: LoginAdmin = {
    id: Number(row.id),
    username: row.username,
    displayName: row.display_name,
    role,
  };
  const expectedPasswordHash = row.password_hash;

  return withTransaction(store, async (connection) => {
    // 密码校验是事务外的异步工作；提交前重新确认账号仍启用且密码没有被并发修改。
    const [lockedRows] = await connection.execute<LockedAdminRow[]>(
      "SELECT password_hash, is_active FROM admins WHERE id = ? FOR UPDATE",
      [admin.id],
    );
    const locked = lockedRows[0];
    if (
      !locked ||
      Number(locked.is_active) !== 1 ||
      locked.password_hash !== expectedPasswordHash
    ) {
      return null;
    }

    const [updated] = await connection.execute<ResultSetHeader>(
      "UPDATE admins SET last_login_at = ? WHERE id = ?",
      [now, admin.id],
    );
    if (updated.affectedRows !== 1) return null;

    const session = await createSession(connection, admin.id, { now });
    return { admin, session };
  });
}
