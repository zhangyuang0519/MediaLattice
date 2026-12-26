import type { RequestHandler } from "express";
import { createAuthGuards, type AuthGuardOptions } from "./auth.js";

/** 公开 API 白名单：只允许未初始化状态、初始化与登录；其余 /api 默认必须登录。 */
export interface PublicApiRoute {
  readonly method: "GET" | "POST";
  readonly path: string;
}

export const PUBLIC_API_ROUTES: readonly PublicApiRoute[] = Object.freeze([
  Object.freeze({ method: "GET", path: "/api/setup/status" }),
  Object.freeze({ method: "POST", path: "/api/setup/init" }),
  Object.freeze({ method: "POST", path: "/api/auth/login" }),
]);

/** 这些前缀下的接口额外要求 root；即使路由层忘记挂 requireRoot 也会在这里被拒绝。 */
export const ROOT_ONLY_API_PREFIXES: readonly string[] = Object.freeze(["/api/admins"]);

function requestPathname(originalUrl: string): string {
  const queryIndex = originalUrl.indexOf("?");
  return queryIndex === -1 ? originalUrl : originalUrl.slice(0, queryIndex);
}

/** 精确比较方法和路径（只允许 HEAD 复用 GET 白名单）；不做前缀匹配，避免路径变体绕过。 */
export function isPublicApiRequest(method: string, originalUrl: string): boolean {
  const upperMethod = method.toUpperCase();
  const path = requestPathname(originalUrl);
  return PUBLIC_API_ROUTES.some(
    (route) =>
      route.path === path &&
      (route.method === upperMethod || (upperMethod === "HEAD" && route.method === "GET")),
  );
}

/** Express 默认大小写不敏感地匹配挂载路径，因此比较 root 前缀时统一转成小写。 */
export function isRootOnlyApiRequest(originalUrl: string): boolean {
  const path = requestPathname(originalUrl).toLowerCase();
  return ROOT_ONLY_API_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * 挂在 `/api` 前的默认认证入口：白名单之外默认要求有效会话；`/api/admins` 及子路径
 * 额外要求 root。以后新增业务路由无需各自决定是否公开，只需在白名单显式登记必要接口。
 */
export function createApiAccessGate(options: AuthGuardOptions): RequestHandler {
  const { requireAuth, requireRoot } = createAuthGuards(options);
  return (req, res, next) => {
    if (isPublicApiRequest(req.method, req.originalUrl)) {
      next();
      return;
    }
    requireAuth(req, res, (error?: unknown) => {
      if (error) {
        next(error);
        return;
      }
      if (isRootOnlyApiRequest(req.originalUrl)) {
        requireRoot(req, res, next);
        return;
      }
      next();
    });
  };
}
