import type { ErrorRequestHandler, Request, Response } from "express";
import { requestPathForLog, sanitizeLogValue } from "./request-logger.js";

/** 业务代码可主动抛出的、可以安全返回给客户端的错误。 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface ErrorLogEntry {
  requestId: string;
  method: string;
  path: string;
  status: number;
  name: string;
  code: string | null;
}

export type ErrorLogFn = (entry: ErrorLogEntry) => void;

export const defaultErrorLogger: ErrorLogFn = (entry) => {
  const suffix = entry.code ? ` code=${entry.code}` : "";
  console.error(`[error] ${entry.requestId} ${entry.method} ${entry.path} -> ${entry.status} ${entry.name}${suffix}`);
};

interface ErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

/** 统一错误响应格式：{ error: { code, message, details? } }。 */
export function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  const errorBody: ErrorBody = { code, message };
  if (details !== undefined) {
    errorBody.details = details;
  }
  res.status(statusCode).json({ error: errorBody });
}

export function notFoundHandler(_req: Request, res: Response): void {
  sendError(res, 404, "NOT_FOUND", "请求的资源不存在");
}

interface BodyParserFailure {
  status: number;
  code: string;
  message: string;
}

/**
 * 识别 express.json/body-parser 已知的客户端错误，返回安全的中文提示。
 * 不把原始 message、body 或堆栈带回响应。
 */
function bodyParserFailure(error: unknown): BodyParserFailure | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const candidate = error as { type?: unknown; status?: unknown; statusCode?: unknown };
  const type = typeof candidate.type === "string" ? candidate.type : "";
  const status =
    typeof candidate.status === "number"
      ? candidate.status
      : typeof candidate.statusCode === "number"
        ? candidate.statusCode
        : 0;
  if (type.length === 0 || !Number.isInteger(status) || status < 400 || status >= 500) {
    return undefined;
  }

  switch (type) {
    case "entity.parse.failed":
      return { status: 400, code: "INVALID_JSON", message: "请求体不是合法的 JSON" };
    case "entity.too.large":
      return { status: 413, code: "PAYLOAD_TOO_LARGE", message: "请求体超过大小限制" };
    case "charset.unsupported":
    case "encoding.unsupported":
      return { status: 415, code: "UNSUPPORTED_BODY_ENCODING", message: "请求体编码不受支持" };
    default:
      return { status: status >= 400 && status <= 499 ? status : 400, code: "BAD_REQUEST", message: "请求无效" };
  }
}

function safeErrorName(error: unknown): string {
  if (error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name)) {
    return error.name;
  }
  return "UnknownError";
}

function safeErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : null;
}

function logInternalFailure(
  log: ErrorLogFn,
  error: unknown,
  status: number,
  req: Request,
  res: Response,
): void {
  const requestId = typeof res.locals.requestId === "string" ? res.locals.requestId : "-";
  try {
    log({
      requestId,
      method: sanitizeLogValue(req.method, 16),
      path: sanitizeLogValue(requestPathForLog(req)),
      status,
      name: safeErrorName(error),
      code: safeErrorCode(error),
    });
  } catch {
    // 日志失败不能影响错误响应。
  }
}

/**
 * 全局错误处理：业务错误只返回显式允许的字段；未知错误统一 500 固定文案。
 * 无论何种环境都不把堆栈、SQL、绝对路径、Cookie 或原始异常文本发给客户端。
 */
export function errorHandler(log: ErrorLogFn = defaultErrorLogger): ErrorRequestHandler {
  return (error: unknown, req: Request, res: Response, next): void => {
    if (res.headersSent) {
      // 交给 Node 结束连接，不再写出 HTML 堆栈；常规 JSON 响应都不会走到这里。
      next(error);
      return;
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        logInternalFailure(log, error, error.statusCode, req, res);
      }
      sendError(res, error.statusCode, error.code, error.message, error.details);
      return;
    }

    const clientError = bodyParserFailure(error);
    if (clientError) {
      sendError(res, clientError.status, clientError.code, clientError.message);
      return;
    }

    logInternalFailure(log, error, 500, req, res);
    sendError(res, 500, "INTERNAL_ERROR", "服务器内部错误");
  };
}
