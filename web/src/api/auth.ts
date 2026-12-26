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
