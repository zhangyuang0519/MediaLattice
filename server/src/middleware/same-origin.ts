import type { NextFunction, Request, Response } from "express";
import { AppError } from "./errors.js";

/** 只读方法不需要 Origin；其他方法（含未来新增的方法）一律要求同源。 */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

export const CROSS_ORIGIN_ERROR_CODE = "CROSS_ORIGIN_FORBIDDEN";
export const CROSS_ORIGIN_ERROR_MESSAGE = "请求来源校验失败，已拒绝跨站请求";

function parseOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
    // Origin 只能是 scheme + host + port；带路径、查询串或片段的值不是合法序列化来源。
    if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function requestOrigin(req: Pick<Request, "protocol" | "headers">): string | null {
  const host = req.headers.host;
  if (typeof host !== "string" || host.length === 0 || /[\s/\\@?#]/.test(host)) {
    return null;
  }
  return parseOrigin(`${req.protocol}://${host}`);
}

/**
 * 写入请求的同源校验。Origin 必须与当前请求实际使用的 scheme + Host 一致：
 * - 通过 Vite 代理时 `changeOrigin: false` 保留浏览器地址栏 Host，因此开发代理同源；
 * - 生产单服务也由 Host 推出同一来源；
 * - 缺失、null、畸形、协议/主机/端口不同的 Origin 一律拒绝，不开放 CORS。
 */
export function isSameOriginRequest(req: Pick<Request, "method" | "protocol" | "headers">): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return true;

  const originHeader = req.headers.origin;
  if (typeof originHeader !== "string" || originHeader.trim().length === 0) return false;

  const expected = requestOrigin(req);
  const actual = parseOrigin(originHeader);
  return expected !== null && actual !== null && actual === expected;
}

/**
 * 全局同源/Origin 守卫。在 Cookie 与 JSON 解析之前执行：
 * 跨站请求即使携带畸形 JSON 也会得到统一的 403，而不是 400 或 500。
 */
export function requireSameOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (isSameOriginRequest(req)) {
    next();
    return;
  }
  throw new AppError(403, CROSS_ORIGIN_ERROR_CODE, CROSS_ORIGIN_ERROR_MESSAGE);
}
