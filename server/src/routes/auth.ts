import { Router, type Request } from "express";
import { AppError } from "../middleware/errors.js";
import {
  AUTHENTICATED_REQUIRED_CODE,
  AUTHENTICATED_REQUIRED_MESSAGE,
  createAuthGuards,
} from "../middleware/auth.js";
import {
  authenticateAdmin,
  LOGIN_USERNAME_MAX_CHARACTERS,
  type LoginStore,
} from "../services/login.js";
import {
  createLoginRateLimitKey,
  createLoginRateLimiter,
  type LoginRateLimiterOptions,
} from "../services/login-rate-limit.js";
import {
  PASSWORD_POLICY,
  PasswordPolicyError,
  validatePasswordPolicy,
} from "../services/password.js";
import {
  changeOwnPassword,
  CurrentPasswordIncorrectError,
  PasswordChangeAccountUnavailableError,
} from "../services/password-change.js";
import { clearSessionCookie, setSessionCookie } from "../services/session-cookie.js";
import { deleteSessionById } from "../services/session.js";

export const INVALID_CREDENTIALS_CODE = "INVALID_CREDENTIALS";
export const INVALID_CREDENTIALS_MESSAGE = "用户名或密码错误";
export const INVALID_LOGIN_INPUT_CODE = "INVALID_LOGIN_INPUT";
export const INVALID_LOGIN_INPUT_MESSAGE = "请输入有效的用户名和密码";
export const LOGIN_RATE_LIMITED_CODE = "LOGIN_RATE_LIMITED";
export const LOGIN_RATE_LIMITED_MESSAGE = "登录失败次数过多，请稍后再试";
export const CURRENT_PASSWORD_REQUIRED_CODE = "CURRENT_PASSWORD_REQUIRED";
export const CURRENT_PASSWORD_REQUIRED_MESSAGE = "请输入当前密码";
export const CURRENT_PASSWORD_INCORRECT_CODE = "CURRENT_PASSWORD_INCORRECT";
export const CURRENT_PASSWORD_INCORRECT_MESSAGE = "当前密码不正确";
export const PASSWORD_MISMATCH_CODE = "PASSWORD_MISMATCH";
export const PASSWORD_MISMATCH_MESSAGE = "两次输入的新密码不一致";

export interface AuthRouterOptions {
  /** 由 `COOKIE_SECURE` 决定登录会话 Cookie 的 Secure 属性；默认 false。 */
  readonly cookieSecure?: boolean;
  /** 可注入 UTC 时钟，默认系统当前时间。 */
  readonly now?: () => Date;
  /** 可选限流参数覆盖（测试或运维调整）；生产默认 15 分钟 / 5 次。 */
  readonly loginRateLimit?: Omit<LoginRateLimiterOptions, "now">;
}

interface ParsedLoginInput {
  readonly username: string;
  readonly password: string;
}

interface ParsedPasswordChangeInput {
  readonly currentPassword: string;
  readonly newPassword: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 登录输入只做格式和长度校验；不套用注册时的最短长度规则，避免泄露或改变既有密码行为。 */
function parseLoginInput(body: unknown): ParsedLoginInput {
  if (!isRecord(body)) {
    throw new AppError(400, INVALID_LOGIN_INPUT_CODE, INVALID_LOGIN_INPUT_MESSAGE);
  }
  const { username, password } = body;
  if (typeof username !== "string" || typeof password !== "string") {
    throw new AppError(400, INVALID_LOGIN_INPUT_CODE, INVALID_LOGIN_INPUT_MESSAGE);
  }
  const trimmedUsername = username.trim();
  const usernameLength = Array.from(trimmedUsername).length;
  const passwordLength = Array.from(password).length;
  if (
    usernameLength < 1 ||
    usernameLength > LOGIN_USERNAME_MAX_CHARACTERS ||
    passwordLength < 1 ||
    passwordLength > PASSWORD_POLICY.MAX_CHARACTERS
  ) {
    throw new AppError(400, INVALID_LOGIN_INPUT_CODE, INVALID_LOGIN_INPUT_MESSAGE);
  }
  return { username: trimmedUsername, password };
}

function invalidCredentialsError(): AppError {
  return new AppError(401, INVALID_CREDENTIALS_CODE, INVALID_CREDENTIALS_MESSAGE);
}

function currentPasswordIncorrectError(): AppError {
  return new AppError(400, CURRENT_PASSWORD_INCORRECT_CODE, CURRENT_PASSWORD_INCORRECT_MESSAGE);
}

/** 改密输入校验都在写库和 scrypt 之前完成；密码本身不 trim、不规范化。 */
function parsePasswordChangeInput(body: unknown): ParsedPasswordChangeInput {
  if (!isRecord(body)) {
    throw new AppError(400, "INVALID_BODY", "请求体必须是 JSON 对象");
  }
  const { currentPassword, newPassword, confirmPassword } = body;
  if (typeof currentPassword !== "string" || currentPassword.length === 0) {
    throw new AppError(400, CURRENT_PASSWORD_REQUIRED_CODE, CURRENT_PASSWORD_REQUIRED_MESSAGE);
  }
  if (Array.from(currentPassword).length > PASSWORD_POLICY.MAX_CHARACTERS) {
    // 合法密码从未超过该上限，无需对超长输入执行 scrypt。
    throw currentPasswordIncorrectError();
  }
  if (typeof newPassword !== "string") {
    throw new AppError(400, "PASSWORD_REQUIRED", "请输入新密码");
  }
  validatePasswordPolicy(newPassword);
  if (typeof confirmPassword !== "string" || confirmPassword !== newPassword) {
    throw new AppError(400, PASSWORD_MISMATCH_CODE, PASSWORD_MISMATCH_MESSAGE);
  }
  return { currentPassword, newPassword };
}

/**
 * 公开的登录入口，由 API 访问门禁精确列入白名单。失败响应统一为 401，不区分
 * 用户名不存在、密码错误或账号停用；同一 IP + 规范化用户名的失败次数受滑动窗口限制。
 * 只有校验全部通过后才设置 HttpOnly Cookie 并把最小管理员资料返回给前端。
 */
export function createAuthRouter(store: LoginStore, options: AuthRouterOptions = {}): Router {
  const router = Router();
  const cookieSecure = options.cookieSecure ?? false;
  const now = options.now ?? (() => new Date());
  const { requireAuth } = createAuthGuards({ store, now });
  const limiter = createLoginRateLimiter({
    ...(options.loginRateLimit ?? {}),
    now,
  });

  router.post("/auth/login", async (req: Request, res, next) => {
    try {
      const input = parseLoginInput(req.body);
      const clientIp = req.ip ?? req.socket.remoteAddress ?? "unknown";
      const rateLimitKey = createLoginRateLimitKey(clientIp, input.username);
      const decision = limiter.check(rateLimitKey);
      if (!decision.allowed) {
        res.setHeader("Retry-After", String(decision.retryAfterSeconds));
        throw new AppError(429, LOGIN_RATE_LIMITED_CODE, LOGIN_RATE_LIMITED_MESSAGE, {
          retryAfterSeconds: decision.retryAfterSeconds,
        });
      }

      const result = await authenticateAdmin(store, input.username, input.password, now());
      if (result === null) {
        limiter.recordFailure(rateLimitKey);
        throw invalidCredentialsError();
      }

      limiter.reset(rateLimitKey);
      setSessionCookie(res, result.session.token, cookieSecure);
      res.json({ admin: result.admin });
    } catch (error) {
      next(error);
    }
  });

  /** 只返回前端需要的最小管理员资料；不包含密码哈希、会话 ID、令牌或过期信息。 */
  router.get("/auth/me", requireAuth, (req, res, next) => {
    const auth = req.auth;
    if (!auth) {
      next(new AppError(401, AUTHENTICATED_REQUIRED_CODE, AUTHENTICATED_REQUIRED_MESSAGE));
      return;
    }
    res.json({
      admin: {
        id: auth.admin.id,
        username: auth.admin.username,
        displayName: auth.admin.displayName,
        role: auth.admin.role,
      },
    });
  });

  /**
   * 退出当前会话：先删除数据库记录，再让浏览器丢弃 Cookie。只撤销当前会话，
   * 不影响同一管理员在其他设备上的会话；即使记录已被并发退出删除也会清除 Cookie。
   */
  router.post("/auth/logout", requireAuth, async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) {
        throw new AppError(401, AUTHENTICATED_REQUIRED_CODE, AUTHENTICATED_REQUIRED_MESSAGE);
      }
      await deleteSessionById(store, auth.sessionId);
      clearSessionCookie(res, cookieSecure);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  /**
   * 任何已登录管理员修改自己的密码：先验证当前密码，再在事务中更新哈希并撤销
   * 该账号的全部会话。成功返回 204 并清除当前 Cookie，后续必须重新登录。
   */
  router.patch("/auth/password", requireAuth, async (req, res, next) => {
    try {
      const auth = req.auth;
      if (!auth) {
        throw new AppError(401, AUTHENTICATED_REQUIRED_CODE, AUTHENTICATED_REQUIRED_MESSAGE);
      }
      const input = parsePasswordChangeInput(req.body);
      await changeOwnPassword(store, auth.admin.id, input.currentPassword, input.newPassword);
      clearSessionCookie(res, cookieSecure);
      res.status(204).end();
    } catch (error) {
      if (error instanceof PasswordPolicyError) {
        next(new AppError(400, error.code, error.message));
        return;
      }
      if (error instanceof CurrentPasswordIncorrectError) {
        next(currentPasswordIncorrectError());
        return;
      }
      if (error instanceof PasswordChangeAccountUnavailableError) {
        next(new AppError(401, AUTHENTICATED_REQUIRED_CODE, AUTHENTICATED_REQUIRED_MESSAGE));
        return;
      }
      next(error);
    }
  });

  return router;
}
