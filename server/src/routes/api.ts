import { Router } from "express";
import type { LoginRateLimiterOptions } from "../services/login-rate-limit.js";
import type { SetupStore } from "../services/setup.js";
import { removeChunkDirectories } from "../storage/chunk-cleanup.js";
import { createAdminsRouter, type AdminChunkCleanup } from "./admins.js";
import { createAuthRouter } from "./auth.js";
import { createFilesRouter } from "./files.js";
import { createSetupRouter, type SetupRouterOptions } from "./setup.js";

export interface ApiRouterOptions extends SetupRouterOptions {
  /** 仅用于测试或运维覆盖；默认 15 分钟窗口 / 最多 5 次失败。 */
  readonly loginRateLimit?: Omit<LoginRateLimiterOptions, "now">;
  /** 正式运行传入 DATA_DIR，供删除子管理员后清理临时上传目录。 */
  readonly dataDir?: string;
  /** 资料库直传的单文件上限；正式装配与 DATA_DIR 一起传入。 */
  readonly maxUploadBytes?: number;
  /** 测试可注入清理实现；未提供时由 dataDir 自动构造真实磁盘清理。 */
  readonly chunkCleanup?: AdminChunkCleanup;
}

/**
 * 业务 API 路由总入口，由 http-server 挂载到 `/api`（访问门禁与 JSON 解析之后）。
 * 各业务域只负责在精确的公开白名单策略下暴露必要接口。
 */
export function createApiRouter(store: SetupStore, options: ApiRouterOptions = {}): Router {
  const router = Router();
  const dataDir = options.dataDir;
  const chunkCleanup: AdminChunkCleanup | undefined =
    options.chunkCleanup ??
    (dataDir === undefined
      ? undefined
      : (uploadIds: readonly string[]) => removeChunkDirectories(dataDir, uploadIds));
  router.use(createSetupRouter(store, options));
  router.use(
    createAuthRouter(store, {
      ...(options.cookieSecure === undefined ? {} : { cookieSecure: options.cookieSecure }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.loginRateLimit === undefined ? {} : { loginRateLimit: options.loginRateLimit }),
    }),
  );
  router.use(
    createAdminsRouter(store, {
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(chunkCleanup === undefined ? {} : { chunkCleanup }),
    }),
  );
  if (dataDir !== undefined && options.maxUploadBytes !== undefined) {
    router.use(
      createFilesRouter(store, {
        dataDir,
        maxUploadBytes: options.maxUploadBytes,
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
    );
  }
  return router;
}
