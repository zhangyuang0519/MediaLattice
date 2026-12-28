import { Router } from "express";
import type { LoginRateLimiterOptions } from "../services/login-rate-limit.js";
import type { SetupStore } from "../services/setup.js";
import { createAdminsRouter } from "./admins.js";
import { createAuthRouter } from "./auth.js";
import { createSetupRouter, type SetupRouterOptions } from "./setup.js";

export interface ApiRouterOptions extends SetupRouterOptions {
  /** 仅用于测试或运维覆盖；默认 15 分钟窗口 / 最多 5 次失败。 */
  readonly loginRateLimit?: Omit<LoginRateLimiterOptions, "now">;
}

/**
 * 业务 API 路由总入口，由 http-server 挂载到 `/api`（访问门禁与 JSON 解析之后）。
 * 各业务域只负责在精确的公开白名单策略下暴露必要接口。
 */
export function createApiRouter(store: SetupStore, options: ApiRouterOptions = {}): Router {
  const router = Router();
  router.use(createSetupRouter(store, options));
  router.use(
    createAuthRouter(store, {
      ...(options.cookieSecure === undefined ? {} : { cookieSecure: options.cookieSecure }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.loginRateLimit === undefined ? {} : { loginRateLimit: options.loginRateLimit }),
    }),
  );
  router.use(
    createAdminsRouter(store, options.now === undefined ? {} : { now: options.now }),
  );
  return router;
}
