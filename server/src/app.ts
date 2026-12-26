import express, { type Express, type Router } from "express";
import { errorHandler, notFoundHandler, defaultErrorLogger, type ErrorLogFn } from "./middleware/errors.js";
import { requestLogger, defaultRequestLogger, type RequestLogFn } from "./middleware/request-logger.js";
import { securityHeaders } from "./middleware/security-headers.js";

/** 普通 JSON 请求体上限（上传分块走原始二进制路由，不使用此限制）。 */
export const JSON_BODY_LIMIT_BYTES = 1024 * 1024;

export interface CreateAppOptions {
  /** 业务 API 路由，由 createApp 挂载到 /api；便于组合与测试。 */
  apiRouter?: Router;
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

  // 只对 /api 解析 JSON；超过上限由统一错误处理器转换成 JSON 413。
  app.use("/api", express.json({ limit: JSON_BODY_LIMIT_BYTES, strict: true }));

  if (options.apiRouter) {
    app.use("/api", options.apiRouter);
  }

  app.use(notFoundHandler);
  app.use(errorHandler(options.errorLog ?? defaultErrorLogger));
  return app;
}
