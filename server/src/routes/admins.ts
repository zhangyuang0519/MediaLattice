import { Router } from "express";
import { createAuthGuards } from "../middleware/auth.js";
import { AppError } from "../middleware/errors.js";
import { deleteSubadmin } from "../services/admin-delete.js";
import {
  AdminNotFoundError,
  resetSubadminPassword,
  RootAdminProtectedError,
  setSubadminActive,
  type AdminMutationStore,
} from "../services/admin-management.js";
import {
  AdminUsernameTakenError,
  createSubadmin,
  type CreateSubadminInput,
} from "../services/admin-create.js";
import { listAdmins, type AdminListStore } from "../services/admin-list.js";
import { LOGIN_USERNAME_MAX_CHARACTERS } from "../services/login.js";
import { PasswordPolicyError, validatePasswordPolicy } from "../services/password.js";
import { ADMIN_DISPLAY_NAME_MAX_CHARACTERS } from "../services/setup.js";
import type { ChunkCleanupResult } from "../storage/chunk-cleanup.js";

export const USERNAME_REQUIRED_CODE = "USERNAME_REQUIRED";
export const USERNAME_TOO_LONG_CODE = "USERNAME_TOO_LONG";
export const DISPLAY_NAME_REQUIRED_CODE = "DISPLAY_NAME_REQUIRED";
export const DISPLAY_NAME_TOO_LONG_CODE = "DISPLAY_NAME_TOO_LONG";
export const UNSUPPORTED_ADMIN_FIELD_CODE = "UNSUPPORTED_ADMIN_FIELD";
export const ROLE_NOT_ALLOWED_CODE = "ROLE_NOT_ALLOWED";
export const USERNAME_TAKEN_CODE = "USERNAME_TAKEN";
export const USERNAME_TAKEN_MESSAGE = "用户名已存在";
export const INVALID_ADMIN_ID_CODE = "INVALID_ADMIN_ID";
export const ADMIN_NOT_FOUND_CODE = "ADMIN_NOT_FOUND";
export const ROOT_ADMIN_PROTECTED_CODE = "ROOT_ADMIN_PROTECTED";
export const INVALID_ACTIVE_STATE_CODE = "INVALID_ACTIVE_STATE";
export const PASSWORD_MISMATCH_CODE = "PASSWORD_MISMATCH";
export const PASSWORD_MISMATCH_MESSAGE = "两次输入的新密码不一致";

/** 由装配层注入的磁盘清理函数；数据库删除提交后调用，失败不撤销账号删除。 */
export type AdminChunkCleanup = (
  uploadIds: readonly string[],
) => Promise<ChunkCleanupResult>;

export interface AdminsRouterOptions {
  /** 可注入 UTC 时钟，默认系统当前时间。 */
  readonly now?: () => Date;
  readonly chunkCleanup?: AdminChunkCleanup;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnsupportedOrRoleFields(body: Record<string, unknown>, allowedFields: Set<string>): void {
  if (Object.hasOwn(body, "role")) {
    throw new AppError(400, ROLE_NOT_ALLOWED_CODE, "不能指定管理员角色");
  }
  if (Object.keys(body).some((key) => !allowedFields.has(key))) {
    throw new AppError(400, UNSUPPORTED_ADMIN_FIELD_CODE, "请求包含不支持的字段");
  }
}

/** 只接受规范的正整数十进制 ID，拒绝前导零、符号、小数、指数和越界值。 */
function parseAdminId(value: unknown): number {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new AppError(400, INVALID_ADMIN_ID_CODE, "管理员 ID 无效");
  }
  const adminId = Number(value);
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new AppError(400, INVALID_ADMIN_ID_CODE, "管理员 ID 无效");
  }
  return adminId;
}

function parseAdminStatusInput(body: unknown): boolean {
  if (!isRecord(body)) {
    throw new AppError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }
  rejectUnsupportedOrRoleFields(body, new Set(["isActive"]));
  if (typeof body.isActive !== "boolean") {
    throw new AppError(400, INVALID_ACTIVE_STATE_CODE, "启用状态必须是布尔值");
  }
  return body.isActive;
}

/** 重置密码的输入校验在哈希与写库前完成；新密码沿用 AUTH-01 策略，不 trim 密码。 */
function parsePasswordResetInput(body: unknown): string {
  if (!isRecord(body)) {
    throw new AppError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }
  rejectUnsupportedOrRoleFields(body, new Set(["newPassword", "confirmPassword"]));
  const { newPassword, confirmPassword } = body;
  if (typeof newPassword !== "string") {
    throw new AppError(400, "PASSWORD_REQUIRED", "请输入新密码");
  }
  validatePasswordPolicy(newPassword);
  if (typeof confirmPassword !== "string" || confirmPassword !== newPassword) {
    throw new AppError(400, PASSWORD_MISMATCH_CODE, PASSWORD_MISMATCH_MESSAGE);
  }
  return newPassword;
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
export function createAdminsRouter(
  store: AdminListStore & AdminMutationStore,
  options: AdminsRouterOptions = {},
): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());
  const chunkCleanup = options.chunkCleanup;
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

  router.patch("/admins/:id/status", requireRoot, async (req, res, next) => {
    try {
      const adminId = parseAdminId(req.params.id);
      const isActive = parseAdminStatusInput(req.body);
      const result = await setSubadminActive(store, adminId, isActive);
      res.json({ admin: result.admin, revokedSessions: result.revokedSessions });
    } catch (error) {
      if (error instanceof AdminNotFoundError) {
        next(new AppError(404, ADMIN_NOT_FOUND_CODE, "管理员不存在"));
        return;
      }
      if (error instanceof RootAdminProtectedError) {
        next(new AppError(403, ROOT_ADMIN_PROTECTED_CODE, "不能修改 root 管理员"));
        return;
      }
      next(error);
    }
  });

  router.post("/admins/:id/reset-password", requireRoot, async (req, res, next) => {
    try {
      const adminId = parseAdminId(req.params.id);
      const newPassword = parsePasswordResetInput(req.body);
      await resetSubadminPassword(store, adminId, newPassword);
      res.status(204).end();
    } catch (error) {
      if (error instanceof PasswordPolicyError) {
        next(new AppError(400, error.code, error.message));
        return;
      }
      if (error instanceof AdminNotFoundError) {
        next(new AppError(404, ADMIN_NOT_FOUND_CODE, "管理员不存在"));
        return;
      }
      if (error instanceof RootAdminProtectedError) {
        next(new AppError(403, ROOT_ADMIN_PROTECTED_CODE, "不能修改 root 管理员"));
        return;
      }
      next(error);
    }
  });

  router.delete("/admins/:id", requireRoot, async (req, res, next) => {
    try {
      const adminId = parseAdminId(req.params.id);
      const result = await deleteSubadmin(store, adminId);
      if (chunkCleanup) {
        try {
          const cleanup = await chunkCleanup(result.uploadIds);
          if (cleanup.failed.length > 0) {
            process.stderr.write(
              `管理员已删除，但仍有 ${cleanup.failed.length} 个上传分块目录待下次启动清理。\n`,
            );
          }
        } catch {
          process.stderr.write(
            "管理员已删除，但上传分块目录清理失败，将留待下次启动重试。\n",
          );
        }
      }
      res.status(204).end();
    } catch (error) {
      if (error instanceof AdminNotFoundError) {
        next(new AppError(404, ADMIN_NOT_FOUND_CODE, "管理员不存在"));
        return;
      }
      if (error instanceof RootAdminProtectedError) {
        next(new AppError(403, ROOT_ADMIN_PROTECTED_CODE, "不能删除 root 管理员"));
        return;
      }
      next(error);
    }
  });

  return router;
}
