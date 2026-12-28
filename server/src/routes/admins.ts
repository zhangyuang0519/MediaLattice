import { Router } from "express";
import { createAuthGuards } from "../middleware/auth.js";
import { AppError } from "../middleware/errors.js";
import {
  AdminUsernameTakenError,
  createSubadmin,
  type CreateSubadminInput,
} from "../services/admin-create.js";
import { listAdmins, type AdminListStore } from "../services/admin-list.js";
import { LOGIN_USERNAME_MAX_CHARACTERS } from "../services/login.js";
import { PasswordPolicyError, validatePasswordPolicy } from "../services/password.js";
import { ADMIN_DISPLAY_NAME_MAX_CHARACTERS } from "../services/setup.js";

export const USERNAME_REQUIRED_CODE = "USERNAME_REQUIRED";
export const USERNAME_TOO_LONG_CODE = "USERNAME_TOO_LONG";
export const DISPLAY_NAME_REQUIRED_CODE = "DISPLAY_NAME_REQUIRED";
export const DISPLAY_NAME_TOO_LONG_CODE = "DISPLAY_NAME_TOO_LONG";
export const UNSUPPORTED_ADMIN_FIELD_CODE = "UNSUPPORTED_ADMIN_FIELD";
export const ROLE_NOT_ALLOWED_CODE = "ROLE_NOT_ALLOWED";
export const USERNAME_TAKEN_CODE = "USERNAME_TAKEN";
export const USERNAME_TAKEN_MESSAGE = "用户名已存在";

export interface AdminsRouterOptions {
  /** 可注入 UTC 时钟，默认系统当前时间。 */
  readonly now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseCreateAdminInput(body: unknown): CreateSubadminInput {
  if (!isRecord(body)) {
    throw new AppError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }
  if (Object.hasOwn(body, "role")) {
    throw new AppError(400, ROLE_NOT_ALLOWED_CODE, "不能指定管理员角色");
  }
  const allowedFields = new Set(["username", "displayName", "password"]);
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    throw new AppError(400, UNSUPPORTED_ADMIN_FIELD_CODE, "请求包含不支持的字段");
  }

  const { username, displayName, password } = body;
  if (typeof username !== "string" || username.trim().length === 0) {
    throw new AppError(400, USERNAME_REQUIRED_CODE, "请输入用户名");
  }
  const trimmedUsername = username.trim();
  if (Array.from(trimmedUsername).length > LOGIN_USERNAME_MAX_CHARACTERS) {
    throw new AppError(
      400,
      USERNAME_TOO_LONG_CODE,
      `用户名不能超过 ${LOGIN_USERNAME_MAX_CHARACTERS} 个字符`,
    );
  }

  if (typeof displayName !== "string" || displayName.trim().length === 0) {
    throw new AppError(400, DISPLAY_NAME_REQUIRED_CODE, "请输入显示名称");
  }
  const trimmedDisplayName = displayName.trim();
  if (Array.from(trimmedDisplayName).length > ADMIN_DISPLAY_NAME_MAX_CHARACTERS) {
    throw new AppError(
      400,
      DISPLAY_NAME_TOO_LONG_CODE,
      `显示名称不能超过 ${ADMIN_DISPLAY_NAME_MAX_CHARACTERS} 个字符`,
    );
  }

  if (typeof password !== "string") {
    throw new AppError(400, "PASSWORD_REQUIRED", "请输入密码");
  }
  // 抛出 PasswordPolicyError，由路由统一转换为安全的 400 错误。
  validatePasswordPolicy(password);

  return { username: trimmedUsername, displayName: trimmedDisplayName, password };
}

/**
 * 管理员管理接口。全局 `/api/admins` 前缀门禁已经要求 root；这里再挂 root 守卫，
 * 使路由即使单独挂载也不会放宽权限。停用、删除或降权的账号会在下一次请求立即失去权限。
 */
export function createAdminsRouter(store: AdminListStore, options: AdminsRouterOptions = {}): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());
  const { requireRoot } = createAuthGuards({
    store,
    now,
  });

  router.get("/admins", requireRoot, async (_req, res, next) => {
    try {
      res.json({ admins: await listAdmins(store) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/admins", requireRoot, async (req, res, next) => {
    try {
      const input = parseCreateAdminInput(req.body);
      const admin = await createSubadmin(store, { ...input, now: now() });
      res.status(201).json({ admin });
    } catch (error) {
      if (error instanceof PasswordPolicyError) {
        next(new AppError(400, error.code, error.message));
        return;
      }
      if (error instanceof AdminUsernameTakenError) {
        next(new AppError(409, USERNAME_TAKEN_CODE, USERNAME_TAKEN_MESSAGE));
        return;
      }
      next(error);
    }
  });

  return router;
}
