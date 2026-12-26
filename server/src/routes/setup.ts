import { Router } from "express";
import { getSetupStatus, type SetupStore } from "../services/setup.js";

/** 公开的初始化状态查询；不要求登录，由 API 访问门禁的显式白名单放行。 */
export function createSetupRouter(store: SetupStore): Router {
  const router = Router();

  router.get("/setup/status", async (_req, res, next) => {
    try {
      res.json(await getSetupStatus(store));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
