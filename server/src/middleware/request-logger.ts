import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export interface RequestLogEntry {
  requestId: string;
  method: string;
  /** 只记录路径名，不记录查询串、请求头或请求体。 */
  path: string;
  status: number;
  durationMs: number;
}

export type RequestLogFn = (entry: RequestLogEntry) => void;

/** 去掉控制字符并限长，避免把换行等注入日志行。 */
export function sanitizeLogValue(value: string, maxLength = 512): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, maxLength);
}

export function formatRequestLog(entry: RequestLogEntry): string {
  return `[http] ${entry.requestId} ${entry.method} ${entry.path} ${entry.status} ${entry.durationMs}ms`;
}

export const defaultRequestLogger: RequestLogFn = (entry) => {
  console.info(formatRequestLog(entry));
};

/**
 * 为每个请求生成不可预测的 requestId，响应结束后记录一条元数据日志。
 * 不读取、不记录 Cookie、Authorization、查询串、请求体或响应体。
 */
export function requestLogger(log: RequestLogFn = defaultRequestLogger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = randomUUID();
    const startedAt = process.hrtime.bigint();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);

    let logged = false;
    const writeLog = (): void => {
      if (logged) {
        return;
      }
      logged = true;
      const durationMs = Math.round((Number(process.hrtime.bigint() - startedAt) / 1_000_000) * 10) / 10;
      const entry: RequestLogEntry = {
        requestId,
        method: sanitizeLogValue(req.method, 16),
        path: sanitizeLogValue(req.path),
        status: res.statusCode,
        durationMs,
      };
      try {
        log(entry);
      } catch {
        // 日志失败不能影响已经处理的请求。
      }
    };

    res.once("finish", writeLog);
    // 客户端提前断开时也记录一条，便于排查；finish 与 close 只会计一次。
    res.once("close", writeLog);
    next();
  };
}
