import type { Request, RequestHandler } from "express";
import type { Pool, RowDataPacket } from "mysql2/promise";
import { findSessionByToken, type SessionRecord } from "../services/session.js";
import { readSessionTokenFromRequest } from "../services/session-cookie.js";
import { AppError } from "./errors.js";

/** 认证失败统一使用 401，不区分未登录、令牌无效、会话过期、账号停用或账号已删除。 */
export const AUTHENTICATED_REQUIRED_CODE = "UNAUTHENTICATED";
export const AUTHENTICATED_REQUIRED_MESSAGE = "未登录或登录状态已失效，请重新登录";
/** 已登录但不是 root 时使用 403。 */
export const ROOT_REQUIRED_CODE = "FORBIDDEN";
export const ROOT_REQUIRED_MESSAGE = "没有权限执行此操作";

export type AdminRole = "root" | "subadmin";

/** 可安全放入请求上下文的身份信息，不包含密码哈希、会话令牌或令牌摘要。 */
export interface AuthenticatedAdmin {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: AdminRole;
}

export interface AuthContext {
  readonly admin: AuthenticatedAdmin;
  readonly sessionId: number;
  readonly expiresAt: Date;
}

declare global {
  namespace Express {
    interface Request {
      /** 由 `createAuthGuards` 的守卫写入；未通过认证的请求不会带有该字段。 */
      auth?: AuthContext;
    }
  }
}

/** 认证只依赖会话/管理员查询；测试可注入同形 store。 */
export type AuthStore = Pick<Pool, "execute">;

export interface AuthGuardOptions {
  store: AuthStore;
  /** 可注入的 UTC 当前时间；默认使用系统时钟。 */
  now?: () => Date;
}

export interface AuthGuards {
  /** 要求有效且未过期的会话，并确认关联管理员仍存在且已启用；成功后写入 req.auth。 */
  requireAuth: RequestHandler;
  /** 在 requireAuth 基础上要求 root；子管理员或未知角色返回 403。 */
  requireRoot: RequestHandler;
}

interface AdminRow extends RowDataPacket {
  id: number | string;
  username: string;
  display_name: string;
  role: string;
}

function unauthenticatedError(): AppError {
  return new AppError(401, AUTHENTICATED_REQUIRED_CODE, AUTHENTICATED_REQUIRED_MESSAGE);
}

function forbiddenError(): AppError {
  return new AppError(403, ROOT_REQUIRED_CODE, ROOT_REQUIRED_MESSAGE);
}

function mapAuthenticatedAdmin(row: AdminRow): AuthenticatedAdmin | null {
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  if (typeof row.username !== "string" || typeof row.display_name !== "string") return null;
  if (row.role !== "root" && row.role !== "subadmin") return null;
  return {
    id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
  };
}

async function resolveRequestAuth(
  req: Request,
  store: AuthStore,
  now: () => Date,
): Promise<AuthContext | null> {
  const token = readSessionTokenFromRequest(req);
  if (!token) return null;

  // findSessionByToken 只接受格式正确的令牌，并按数据库中的绝对过期时间校验。
  const session: SessionRecord | null = await findSessionByToken(store, token, { now: now() });
  if (!session) return null;

  const [rows] = await store.execute<AdminRow[]>(
    `SELECT id, username, display_name, role
       FROM admins
      WHERE id = ? AND is_active = 1
      LIMIT 1`,
    [session.adminId],
  );
  const row = rows[0];
  if (!row) return null;
  const admin = mapAuthenticatedAdmin(row);
  if (!admin) return null;

  return {
    admin,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  };
}

/**
 * 构造不依赖具体路由的认证守卫。每次 requireAuth 都重新查数据库，因此账号停用、
 * 会话过期、会话撤销或管理员删除会在下一次请求立即生效；认证结果不缓存。
 */
export function createAuthGuards(options: AuthGuardOptions): AuthGuards {
  if (!options.store || typeof options.store.execute !== "function") {
    throw new TypeError("认证守卫需要可用的会话存储");
  }
  const store = options.store;
  const now = options.now ?? (() => new Date());

  const requireAuth: RequestHandler = (req, _res, next) => {
    // 永远从 Cookie 重新验证，不复用先前可能残留的请求上下文。
    delete req.auth;
    void resolveRequestAuth(req, store, now).then(
      (auth) => {
        if (!auth) {
          next(unauthenticatedError());
          return;
        }
        req.auth = auth;
        next();
      },
      (error: unknown) => next(error),
    );
  };

  const requireRoot: RequestHandler = (req, res, next) => {
    const checkRole = (auth: AuthContext | undefined): void => {
      if (!auth) {
        next(unauthenticatedError());
        return;
      }
      if (auth.admin.role !== "root") {
        next(forbiddenError());
        return;
      }
      next();
    };

    // 允许与 requireAuth 串联时不重复查询；若直接使用则自行完成认证。
    if (req.auth) {
      checkRole(req.auth);
      return;
    }
    requireAuth(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      checkRole(req.auth);
    });
  };

  return { requireAuth, requireRoot };
}
