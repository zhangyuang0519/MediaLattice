import { Router } from "express";
import { createAuthGuards } from "../middleware/auth.js";
import { listAdmins, type AdminListStore } from "../services/admin-list.js";

export interface AdminsRouterOptions {
  /** 可注入 UTC 时钟，默认系统当前时间。 */
  readonly now?: () => Date;
}

/**
 * 管理员管理接口。全局 `/api/admins` 前缀门禁已经要求 root；这里再挂 root 守卫，
 * 使路由即使单独挂载也不会放宽权限。停用、删除或降权的账号会在下一次请求立即失去权限。
 */
export function createAdminsRouter(store: AdminListStore, options: AdminsRouterOptions = {}): Router {
  const router = Router();
  const { requireRoot } = createAuthGuards({
    store,
    now: options.now ?? (() => new Date()),
  });

  router.get("/admins", requireRoot, async (_req, res, next) => {
    try {
      res.json({ admins: await listAdmins(store) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
