import express, { type Express, type RequestHandler, type Router } from "express";
import cookieParser from "cookie-parser";
import { errorHandler, notFoundHandler, defaultErrorLogger, type ErrorLogFn } from "./middleware/errors.js";
import { requestLogger, defaultRequestLogger, type RequestLogFn } from "./middleware/request-logger.js";
import { requireSameOrigin } from "./middleware/same-origin.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { mountWebApp } from "./static-web.js";

/** 普通 JSON 请求体上限（上传分块走原始二进制路由，不使用此限制）。 */
export const JSON_BODY_LIMIT_BYTES = 1024 * 1024;

export interface CreateAppOptions {
  /** 业务 API 路由，由 createApp 挂载到 /api；便于组合与测试。 */
  apiRouter?: Router;
  /**
   * 前端生产构建目录（通常为 web/dist）。仅由 server.ts 或测试显式传入；
   * 不传时只注册 API 与 JSON 404，不读取任何静态文件。
   */
  webDistDir?: string;
  /**
   * 生产入口传入的 /api 访问门禁（白名单 + 认证 + root 守卫）。不传时仅用于
   * 低层组合测试；真正的 startHttpServer 始终传入，避免业务接口漏挂认证。
   */
  apiAccessGate?: RequestHandler;
  requestLog?: RequestLogFn;
  errorLog?: ErrorLogFn;
}

/**
 * 构造 Express 应用但不监听端口，便于测试与后续启动入口复用。
 * 启动前的配置、磁盘和数据库检查不在本函数内，由 server.ts 在监听前完成。
 */
export function createApp(options: CreateAppOptions = {}): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use(securityHeaders);
  app.use(requestLogger(options.requestLog ?? defaultRequestLogger));
  // 在解析 Cookie 与 JSON 之前拒绝缺失/跨站的写请求；GET/HEAD 不受影响。
  app.use(requireSameOrigin);
  // 仅解析 Cookie 请求头；不启用签名 Cookie，会话有效性与权限仍由服务端校验。
  app.use(cookieParser());
  if (options.apiAccessGate) {
    // 在解析 JSON 前拒绝未认证请求；公开接口白名单与 root 守卫由门禁统一决定。
    app.use("/api", options.apiAccessGate);
  }

  // 只对 /api 解析 JSON；超过上限由统一错误处理器转换成 JSON 413。
  app.use("/api", express.json({ limit: JSON_BODY_LIMIT_BYTES, strict: true }));

  if (options.apiRouter) {
    app.use("/api", options.apiRouter);
  }

  // API 的未匹配路由必须先在这里结束，任何 Accept/路径都不得回退为前端 HTML。
  app.use("/api", notFoundHandler);

  if (options.webDistDir) {
    mountWebApp(app, options.webDistDir);
  }

  app.use(notFoundHandler);
  app.use(errorHandler(options.errorLog ?? defaultErrorLogger));
  return app;
}
