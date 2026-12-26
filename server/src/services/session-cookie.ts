import type { CookieOptions, Request, Response } from "express";
import { isWellFormedSessionToken, SESSION_TTL_MS } from "./session.js";

/** 会话 Cookie 名称；登录凭据只放在 HttpOnly Cookie 中，不进入 localStorage/sessionStorage。 */
export const SESSION_COOKIE_NAME = "medialattice_session";

/**
 * 会话 Cookie 的固定属性。Secure 只由 `COOKIE_SECURE` 决定：
 * 本地 HTTP 演示为 false，HTTPS 部署设为 true。不设置 Domain，也不签名。
 */
export function sessionCookieOptions(cookieSecure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/",
    maxAge: SESSION_TTL_MS,
  };
}

/** 清除 Cookie 时使用与设置时相同的 Path/SameSite/Secure/HttpOnly，但不带 Max-Age。 */
export function clearedSessionCookieOptions(cookieSecure: boolean): CookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure,
    path: "/",
  };
}

/** 设置会话 Cookie；调用方只需传入 `config.cookieSecure` 和一次性原始令牌。 */
export function setSessionCookie(res: Response, token: string, cookieSecure: boolean): void {
  res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(cookieSecure));
}

/** 清除浏览器保存的会话 Cookie；服务端会话记录必须同时由会话服务删除。 */
export function clearSessionCookie(res: Response, cookieSecure: boolean): void {
  res.clearCookie(SESSION_COOKIE_NAME, clearedSessionCookieOptions(cookieSecure));
}

/**
 * 从 cookie-parser 解析后的请求中读取原始会话令牌；不存在或格式不合法返回 null。
 * 这个函数只负责提取，不查询数据库或判断会话是否过期，认证中间件负责后续校验。
 */
export function readSessionTokenFromRequest(request: Pick<Request, "cookies">): string | null {
  const value: unknown = request.cookies?.[SESSION_COOKIE_NAME];
  return isWellFormedSessionToken(value) ? value : null;
}
