/** 服务端统一错误体中的可安全展示部分。 */
interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

const REQUEST_FAILED_CODE = "REQUEST_FAILED";
const REQUEST_FAILED_MESSAGE = "请求失败，请稍后重试";
const INVALID_RESPONSE_CODE = "INVALID_RESPONSE";
const INVALID_RESPONSE_MESSAGE = "服务器响应格式异常，请稍后重试";
const NETWORK_ERROR_CODE = "NETWORK_ERROR";
const NETWORK_ERROR_MESSAGE = "无法连接服务器，请稍后重试";

/** API 请求失败的可预期错误；message 可直接作为中文提示展示。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type UnauthorizedListener = () => void;

const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * 注册“任一 API 返回 401”的通知。认证上下文用它在会话失效时清空用户状态。
 * 返回取消注册函数，供 React effect 清理。
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  for (const listener of [...unauthorizedListeners]) {
    try {
      listener();
    } catch {
      // 一个监听者出错不能影响其他监听者或原始请求错误。
    }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): never {
  throw new ApiError(200, INVALID_RESPONSE_CODE, INVALID_RESPONSE_MESSAGE);
}

/** 校验并返回统一错误体；非预期格式一律回退到安全提示。 */
function readErrorPayload(payload: unknown): ApiErrorPayload {
  const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
  const code =
    error && typeof error.code === "string" && error.code.length > 0
      ? error.code
      : REQUEST_FAILED_CODE;
  const message =
    error && typeof error.message === "string" && error.message.length > 0
      ? error.message
      : REQUEST_FAILED_MESSAGE;
  return {
    code,
    message,
    ...(error && "details" in error ? { details: error.details } : {}),
  };
}

export interface ApiRequestOptions {
  method?: string;
  /** 普通对象按 JSON 发送；FormData 原样用于 multipart 上传。GET/HEAD 不应传 body。 */
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * 同源 fetch 封装：只发送同源 Cookie，不读取 localStorage；统一解析错误体与空 204 响应，
 * 并在 401 时通知认证上下文。所有调用方共用这一条 401 处理路径。
 */
export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  if (typeof path !== "string" || !path.startsWith("/api/")) {
    throw new TypeError("API 路径必须是以 /api/ 开头的同源相对路径");
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  let body: string | FormData | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      // 让浏览器自动带上带 boundary 的 multipart Content-Type。
      body = options.body;
    } else {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      headers,
      body,
      credentials: "same-origin",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, NETWORK_ERROR_CODE, NETWORK_ERROR_MESSAGE);
  }

  if (response.status === 401) notifyUnauthorized();

  let payload: unknown;
  if (response.status !== 204) {
    const text = await response.text();
    if (text.length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = undefined;
      }
    }
  }

  if (!response.ok) {
    const error = readErrorPayload(payload);
    throw new ApiError(response.status, error.code, error.message, error.details);
  }

  if (response.status === 204) return undefined as T;
  if (!isRecord(payload)) invalidResponse();
  return payload as T;
}

/** 请求非 JSON 原始响应（预览、下载）。仍走同源 Cookie、统一错误体与 401 广播。 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (typeof path !== "string" || !path.startsWith("/api/")) {
    throw new TypeError("API 路径必须是以 /api/ 开头的同源相对路径");
  }
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: { Accept: "*/*", ...(init.headers ?? {}) },
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, NETWORK_ERROR_CODE, NETWORK_ERROR_MESSAGE);
  }
  if (response.status === 401) notifyUnauthorized();
  if (!response.ok) {
    let payload: unknown;
    try {
      const text = await response.text();
      payload = text.length > 0 ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      payload = undefined;
    }
    const error = readErrorPayload(payload);
    throw new ApiError(response.status, error.code, error.message, error.details);
  }
  return response;
}

export { invalidResponse as throwInvalidResponse };
