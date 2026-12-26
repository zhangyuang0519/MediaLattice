import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { databaseErrorCode } from "../db/errors.js";
import { withTransaction } from "../db/transaction.js";
import { createSession, type CreatedSession } from "./session.js";

/** 初始化流程既需要状态查询，也需要获取连接执行显式事务。 */
export type SetupStore = Pick<Pool, "execute" | "getConnection">;
/** 只读状态查询只依赖 execute，方便测试注入失败存储。 */
export type SetupReadStore = Pick<Pool, "execute">;

/** 与 `admins.display_name` 的数据库列约束保持一致。 */
export const ADMIN_DISPLAY_NAME_MAX_CHARACTERS = 100;
export const ROOT_USERNAME = "root";
export const DEFAULT_ROOT_DISPLAY_NAME = "root";

export interface SetupStatus {
  readonly initialized: boolean;
}

interface SetupStatusRow extends RowDataPacket {
  initialized: number | string;
}

/** 并发初始化中失败的一方，或系统已初始化后再次调用初始化时使用。 */
export class SetupAlreadyInitializedError extends Error {
  constructor() {
    super("系统已完成初始化，不能再次初始化");
    this.name = "SetupAlreadyInitializedError";
  }
}

export interface InitializeRootInput {
  /** 已在事务外计算完成的 scrypt 自描述哈希，不能是明文密码。 */
  readonly passwordHash: string;
  readonly displayName: string;
  readonly now?: Date;
}

/** 响应可安全返回给前端的初始化结果；不包含密码哈希、令牌或令牌摘要。 */
export interface SetupAdmin {
  readonly id: number;
  readonly username: typeof ROOT_USERNAME;
  readonly displayName: string;
  readonly role: "root";
}

export interface InitializedRoot {
  readonly admin: SetupAdmin;
  /** 原始令牌只在本次内存结果中交给调用方写入 HttpOnly Cookie。 */
  readonly session: CreatedSession;
}

/** 只返回初始化与否，不携带管理员资料、数据库或配置细节。 */
export async function getSetupStatus(store: SetupReadStore): Promise<SetupStatus> {
  const [rows] = await store.execute<SetupStatusRow[]>(
    "SELECT EXISTS(SELECT 1 FROM admins WHERE role = 'root') AS initialized",
  );
  return { initialized: Number(rows[0]?.initialized) === 1 };
}

function assertInitializeInput(input: InitializeRootInput): void {
  if (typeof input.passwordHash !== "string" || input.passwordHash.length === 0) {
    throw new TypeError("root 密码哈希不能为空");
  }
  if (typeof input.displayName !== "string") {
    throw new TypeError("root 显示名称无效");
  }
  const trimmed = input.displayName.trim();
  const characterCount = Array.from(trimmed).length;
  if (characterCount < 1 || characterCount > ADMIN_DISPLAY_NAME_MAX_CHARACTERS) {
    throw new RangeError("root 显示名称无效");
  }
  if (input.now !== undefined && (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime()))) {
    throw new RangeError("初始化时间无效");
  }
}

/**
 * 在同一 InnoDB 事务内创建唯一 root（固定用户名、启用状态）及其首个登录会话。
 * 并发初始化由 `admins` 的 username / root_guard 唯一约束兜底：后提交者的 INSERT
 * 会得到 ER_DUP_ENTRY，事务回滚并抛出 SetupAlreadyInitializedError，不留下孤儿会话。
 */
export async function initializeRoot(
  store: SetupStore,
  input: InitializeRootInput,
): Promise<InitializedRoot> {
  assertInitializeInput(input);
  const now = input.now ?? new Date();
  const displayName = input.displayName.trim();

  return withTransaction(store, async (connection) => {
    let adminId: number;
    try {
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO admins (username, display_name, password_hash, role, is_active, created_at)
         VALUES (?, ?, ?, 'root', 1, ?)`,
        [ROOT_USERNAME, displayName, input.passwordHash, now],
      );
      adminId = Number(result.insertId);
    } catch (error) {
      if (databaseErrorCode(error) === "ER_DUP_ENTRY") {
        throw new SetupAlreadyInitializedError();
      }
      throw error;
    }
    if (!Number.isSafeInteger(adminId) || adminId <= 0) {
      throw new Error("创建 root 管理员失败");
    }

    // 与管理员插入共用同一连接；会话写入失败时整个事务回滚，root 不会残留。
    const session = await createSession(connection, adminId, { now });
    return {
      admin: {
        id: adminId,
        username: ROOT_USERNAME,
        displayName,
        role: "root",
      },
      session,
    };
  });
}
