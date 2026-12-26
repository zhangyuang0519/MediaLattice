import { apiRequest, isRecord, throwInvalidResponse } from "./client";

export type AdminRole = "root" | "subadmin";

/** 服务端仅返回这些可安全展示的管理员字段；不包含密码哈希或会话数据。 */
export interface Admin {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly role: AdminRole;
}

export interface SetupStatus {
  readonly initialized: boolean;
}

export interface InitializeRootInput {
  readonly password: string;
  readonly confirmPassword: string;
  readonly displayName?: string;
}

export interface LoginInput {
  readonly username: string;
  readonly password: string;
}

export interface AuthRequestOptions {
  readonly signal?: AbortSignal;
}

function parseAdmin(value: unknown): Admin | null {
  if (!isRecord(value)) return null;
  const { id, username, displayName, role } = value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0) return null;
  if (typeof username !== "string" || typeof displayName !== "string") return null;
  if (role !== "root" && role !== "subadmin") return null;
  return { id, username, displayName, role };
}

export async function fetchSetupStatus(options: { signal?: AbortSignal } = {}): Promise<SetupStatus> {
  const data = await apiRequest<unknown>("/api/setup/status", { signal: options.signal });
  if (!isRecord(data) || typeof data.initialized !== "boolean") throwInvalidResponse();
  return { initialized: data.initialized };
}

export async function fetchCurrentAdmin(options: { signal?: AbortSignal } = {}): Promise<Admin> {
  const data = await apiRequest<unknown>("/api/auth/me", { signal: options.signal });
  const admin = isRecord(data) ? parseAdmin(data.admin) : null;
  if (!admin) throwInvalidResponse();
  return admin;
}

export async function logoutAdmin(options: { signal?: AbortSignal } = {}): Promise<void> {
  await apiRequest<void>("/api/auth/logout", { method: "POST", signal: options.signal });
}

function readAdminEnvelope(data: unknown): Admin {
  const admin = isRecord(data) ? parseAdmin(data.admin) : null;
  if (!admin) throwInvalidResponse();
  return admin;
}

/** 公开的 root 首次初始化入口；成功后写入 HttpOnly 会话 Cookie，并只返回安全管理员资料。 */
export async function initializeRoot(
  input: InitializeRootInput,
  options: AuthRequestOptions = {},
): Promise<Admin> {
  const data = await apiRequest<unknown>("/api/setup/init", {
    method: "POST",
    body: input,
    signal: options.signal,
  });
  return readAdminEnvelope(data);
}

/** 管理员用户名 + 密码登录；失败由统一的 ApiError 携带可安全展示的中文提示。 */
export async function loginAdmin(
  input: LoginInput,
  options: AuthRequestOptions = {},
): Promise<Admin> {
  const data = await apiRequest<unknown>("/api/auth/login", {
    method: "POST",
    body: input,
    signal: options.signal,
  });
  return readAdminEnvelope(data);
}
