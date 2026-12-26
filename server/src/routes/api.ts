import { Router } from "express";
import type { SetupStore } from "../services/setup.js";
import { createSetupRouter, type SetupRouterOptions } from "./setup.js";

/**
 * 业务 API 路由总入口，由 http-server 挂载到 `/api`（访问门禁与 JSON 解析之后）。
 * 各业务域只负责在精确的公开白名单策略下暴露必要接口。
 */
export function createApiRouter(store: SetupStore, options: SetupRouterOptions = {}): Router {
  const router = Router();
  router.use(createSetupRouter(store, options));
  return router;
}
