import type { NextFunction, Request, Response } from "express";

/**
 * 基础安全策略。脚本只允许同源文件；样式允许内联（React 行内样式与后续
 * Office 预览需要），媒体与图片允许同源、data/blob，不加载第三方资源。
 * 后续 SEC-03 落地预览时，如确有需要再在这里集中调整并补测试。
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

/**
 * 给所有响应加基础安全头。API 响应禁止浏览器/代理缓存，避免退出后通过
 * 历史响应继续读取敏感数据；静态资源与预览响应的细节在后续任务中补充。
 */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);

  if (req.path === "/api" || req.path.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
  }

  next();
}
