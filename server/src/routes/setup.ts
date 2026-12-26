import { Router, type Request } from "express";
import { AppError } from "../middleware/errors.js";
import { hashPassword, PasswordPolicyError, validatePasswordPolicy } from "../services/password.js";
import { setSessionCookie } from "../services/session-cookie.js";
import {
  ADMIN_DISPLAY_NAME_MAX_CHARACTERS,
  DEFAULT_ROOT_DISPLAY_NAME,
  getSetupStatus,
  initializeRoot,
  SetupAlreadyInitializedError,
  type SetupStore,
} from "../services/setup.js";

export const ALREADY_INITIALIZED_CODE = "ALREADY_INITIALIZED";
export const ALREADY_INITIALIZED_MESSAGE = "系统已完成初始化，不能再次初始化";
export const PASSWORD_MISMATCH_CODE = "PASSWORD_MISMATCH";
export const PASSWORD_MISMATCH_MESSAGE = "两次输入的密码不一致";

export interface SetupRouterOptions {
  /** 由 `COOKIE_SECURE` 决定初始化会话 Cookie 的 Secure 属性；默认 false。 */
  readonly cookieSecure?: boolean;
  /** 可注入时钟，默认系统 UTC 当前时间。 */
  readonly now?: () => Date;
}

interface ParsedInitInput {
  readonly password: string;
  readonly displayName: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 解析并校验初始化请求体；密码确认、密码策略与显示名称长度都在哈希前完成。 */
function parseInitInput(body: unknown): ParsedInitInput {
  if (!isRecord(body)) {
    throw new AppError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }

  const { password, confirmPassword } = body;
  if (typeof password !== "string") {
    throw new AppError(400, "PASSWORD_REQUIRED", "请输入密码");
  }
  // 抛出 PasswordPolicyError，由路由统一转换为安全的 400 错误。
  validatePasswordPolicy(password);

  if (typeof confirmPassword !== "string" || confirmPassword !== password) {
    throw new AppError(400, PASSWORD_MISMATCH_CODE, PASSWORD_MISMATCH_MESSAGE);
  }

  let displayName = DEFAULT_ROOT_DISPLAY_NAME;
  if (body.displayName !== undefined && body.displayName !== null) {
    if (typeof body.displayName !== "string") {
      throw new AppError(400, "INVALID_DISPLAY_NAME", "显示名称格式不正确");
    }
    const trimmed = body.displayName.trim();
    if (trimmed.length > 0) {
      displayName = trimmed;
    }
  }
  if (Array.from(displayName).length > ADMIN_DISPLAY_NAME_MAX_CHARACTERS) {
    throw new AppError(
      400,
      "DISPLAY_NAME_TOO_LONG",
      `显示名称不能超过 ${ADMIN_DISPLAY_NAME_MAX_CHARACTERS} 个字符`,
    );
  }
  return { password, displayName };
}

function alreadyInitializedError(): AppError {
  return new AppError(409, ALREADY_INITIALIZED_CODE, ALREADY_INITIALIZED_MESSAGE);
}

/**
 * 公开的初始化状态查询与 root 首次初始化入口；由 API 访问门禁按精确方法与路径
 * 列入白名单。成功初始化后直接写入 HttpOnly 会话 Cookie，原始令牌不进入 JSON。
 */
export function createSetupRouter(store: SetupStore, options: SetupRouterOptions = {}): Router {
  const router = Router();
  const cookieSecure = options.cookieSecure ?? false;
  const now = options.now ?? (() => new Date());

  router.get("/setup/status", async (_req, res, next) => {
    try {
      res.json(await getSetupStatus(store));
    } catch (error) {
      next(error);
    }
  });

  router.post("/setup/init", async (req: Request, res, next) => {
    try {
      // 在哈希/校验请求体之前先拒绝已初始化系统，避免被反复触发 scrypt 计算。
      if ((await getSetupStatus(store)).initialized) {
        throw alreadyInitializedError();
      }

      const { password, displayName } = parseInitInput(req.body);
      // scrypt 是异步 libuv 任务；放在事务外，缩短持锁时间且绝不明文入库。
      const passwordHash = await hashPassword(password);
      const initialized = await initializeRoot(store, {
        passwordHash,
        displayName,
        now: now(),
      });

      setSessionCookie(res, initialized.session.token, cookieSecure);
      res.status(201).json({ admin: initialized.admin });
    } catch (error) {
      if (error instanceof PasswordPolicyError) {
        next(new AppError(400, error.code, error.message));
        return;
      }
      if (error instanceof SetupAlreadyInitializedError) {
        next(alreadyInitializedError());
        return;
      }
      next(error);
    }
  });

  return router;
}
