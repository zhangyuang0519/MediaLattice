import { createHash, randomBytes } from "node:crypto";
import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { BackgroundTask } from "../shutdown.js";

/** 登录会话的绝对有效期（7 天）。过期时间在创建时写入，不随活动延长。 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 高熵随机会话令牌的原始字节数（256 位）。 */
export const SESSION_TOKEN_BYTES = 32;
/** 32 字节随机数的无填充 base64url 编码固定为 43 个字符。 */
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** `last_seen_at` 的最小更新间隔，避免每个认证请求都写数据库。 */
export const SESSION_LAST_SEEN_UPDATE_INTERVAL_MS = 60 * 1000;
/** 后台清理过期会话的周期。 */
export const EXPIRED_SESSION_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export type SessionStore = Pick<Pool, "execute">;

export interface SessionRecord {
  readonly id: number;
  readonly adminId: number;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly lastSeenAt: Date;
}

/** 创建结果只在服务内存中携带一次原始令牌；调用方只把它放入 HttpOnly Cookie。 */
export interface CreatedSession extends SessionRecord {
  readonly token: string;
}

export interface SessionTimeOptions {
  now?: Date;
}

export interface CreateSessionOptions extends SessionTimeOptions {
  ttlMs?: number;
}

export interface SessionCleanupTimers {
  setInterval(callback: () => void, intervalMs: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface SessionCleanupOptions {
  intervalMs?: number;
  now?: () => Date;
  log?: (message: string) => void;
  timers?: SessionCleanupTimers;
}

/** 过期会话清理任务实现 `BackgroundTask`，可交给优雅关闭控制器等待其停止。 */
export interface SessionCleanupTask extends BackgroundTask {
  readonly intervalMs: number;
  /** 等待当前正在执行的清理（或触发一次立即清理），不 reject。 */
  runNow(): Promise<void>;
}

interface SessionRow extends RowDataPacket {
  id: number | string;
  admin_id: number | string;
  expires_at: Date | string;
  created_at: Date | string;
  last_seen_at: Date | string;
}

const DEFAULT_CLEANUP_TIMERS: SessionCleanupTimers = {
  setInterval(callback, intervalMs) {
    const handle = setInterval(callback, intervalMs);
    handle.unref();
    return handle;
  },
  clearInterval(handle) {
    clearInterval(handle as NodeJS.Timeout);
  },
};

function assertValidDate(value: Date, label: string): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new RangeError(`${label}不是有效时间`);
  }
}

function assertAdminId(adminId: number): void {
  if (!Number.isSafeInteger(adminId) || adminId <= 0) {
    throw new RangeError("管理员 ID 必须是正整数");
  }
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    id: Number(row.id),
    adminId: Number(row.admin_id),
    expiresAt: new Date(row.expires_at),
    createdAt: new Date(row.created_at),
    lastSeenAt: new Date(row.last_seen_at),
  };
}

/** 生成 256 位随机会话令牌；不使用可预测的计数器或可读信息。 */
export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
}

/** 数据库只保存该 SHA-256 十六进制摘要，不保存 Cookie 中的原始令牌。 */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isWellFormedSessionToken(value: unknown): value is string {
  return typeof value === "string" && SESSION_TOKEN_PATTERN.test(value);
}

/**
 * 为指定管理员创建登录会话。原始令牌只出现在返回值中，供调用方写入 Cookie；
 * 表格中只写入摘要、绝对过期时间和 UTC 时间戳。
 */
export async function createSession(
  store: SessionStore,
  adminId: number,
  options: CreateSessionOptions = {},
): Promise<CreatedSession> {
  assertAdminId(adminId);
  const now = options.now ?? new Date();
  assertValidDate(now, "会话时间");
  const ttlMs = options.ttlMs ?? SESSION_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("会话有效期必须是正数毫秒");
  }
  const expiresAt = new Date(now.getTime() + ttlMs);
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);

  const [result] = await store.execute<ResultSetHeader>(
    `INSERT INTO sessions (admin_id, token_hash, expires_at, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?)`,
    [adminId, tokenHash, expiresAt, now, now],
  );
  if (result.affectedRows !== 1) {
    throw new Error("创建会话失败");
  }

  return {
    id: Number(result.insertId),
    adminId,
    token,
    expiresAt,
    createdAt: new Date(now.getTime()),
    lastSeenAt: new Date(now.getTime()),
  };
}

/**
 * 按 Cookie 中的原始令牌查找未过期会话。过期时间按 UTC 比较，恰好到期即失效。
 * `last_seen_at` 最多每 60 秒写一次；更新它不会延长会话的绝对过期时间。
 * 返回的会话不包含令牌原文或数据库摘要，也尚未检查管理员是否仍启用（由认证守卫负责）。
 */
export async function findSessionByToken(
  store: SessionStore,
  token: string,
  options: SessionTimeOptions = {},
): Promise<SessionRecord | null> {
  if (!isWellFormedSessionToken(token)) return null;
  const now = options.now ?? new Date();
  assertValidDate(now, "会话时间");

  const [rows] = await store.execute<SessionRow[]>(
    `SELECT id, admin_id, expires_at, created_at, last_seen_at
       FROM sessions
      WHERE token_hash = ?
      LIMIT 1`,
    [hashSessionToken(token)],
  );
  const row = rows[0];
  if (!row) return null;

  let session = mapSession(row);
  if (session.expiresAt.getTime() <= now.getTime()) return null;

  if (now.getTime() - session.lastSeenAt.getTime() >= SESSION_LAST_SEEN_UPDATE_INTERVAL_MS) {
    const [result] = await store.execute<ResultSetHeader>(
      "UPDATE sessions SET last_seen_at = ? WHERE id = ? AND expires_at > ?",
      [now, session.id, now],
    );
    if (result.affectedRows === 1) {
      session = { ...session, lastSeenAt: new Date(now.getTime()) };
    }
  }
  return session;
}

/** 删除指定令牌对应的会话；令牌无效或不存在时返回 false，不抛出。 */
export async function deleteSessionByToken(store: SessionStore, token: string): Promise<boolean> {
  if (!isWellFormedSessionToken(token)) return false;
  const [result] = await store.execute<ResultSetHeader>(
    "DELETE FROM sessions WHERE token_hash = ?",
    [hashSessionToken(token)],
  );
  return result.affectedRows > 0;
}

/** 按数据库主键删除当前会话（退出登录）；会话已不存在时返回 false，不抛出。 */
export async function deleteSessionById(store: SessionStore, sessionId: number): Promise<boolean> {
  if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
    throw new RangeError("会话 ID 必须是正整数");
  }
  const [result] = await store.execute<ResultSetHeader>(
    "DELETE FROM sessions WHERE id = ?",
    [sessionId],
  );
  return result.affectedRows > 0;
}

/** 撤销某管理员的全部会话（用于停用、改密、重置密码等），返回删除数量。 */
export async function deleteSessionsForAdmin(store: SessionStore, adminId: number): Promise<number> {
  assertAdminId(adminId);
  const [result] = await store.execute<ResultSetHeader>(
    "DELETE FROM sessions WHERE admin_id = ?",
    [adminId],
  );
  return result.affectedRows;
}

/** 删除到期或已过期的会话；只影响 `sessions`，不会触及上传会话或文件。 */
export async function deleteExpiredSessions(
  store: SessionStore,
  now: Date = new Date(),
): Promise<number> {
  assertValidDate(now, "清理时间");
  const [result] = await store.execute<ResultSetHeader>(
    "DELETE FROM sessions WHERE expires_at <= ?",
    [now],
  );
  return result.affectedRows;
}

/**
 * 启动过期会话的后台清理：启动时立即执行一次，之后每小时执行。
 * 同一任务不重叠执行；错误被安全记录而不抛出；`stop` 幂等、清除定时器并等待在途清理。
 */
export function startSessionCleanup(
  store: SessionStore,
  options: SessionCleanupOptions = {},
): SessionCleanupTask {
  const intervalMs = options.intervalMs ?? EXPIRED_SESSION_CLEANUP_INTERVAL_MS;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new RangeError("过期会话清理间隔必须是正数毫秒");
  }
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string) => {
    process.stderr.write(`${message}\n`);
  });
  const timers = options.timers ?? DEFAULT_CLEANUP_TIMERS;
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const run = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;
    const execution = (async () => {
      try {
        await deleteExpiredSessions(store, now());
      } catch {
        try {
          log("清理过期会话失败");
        } catch {
          // 日志回调失败不能破坏清理循环或退出流程。
        }
      }
    })();
    inFlight = execution;
    void execution.finally(() => {
      if (inFlight === execution) inFlight = undefined;
    });
    return execution;
  };

  const handle = timers.setInterval(() => {
    void run();
  }, intervalMs);
  void run();

  return {
    name: "过期会话清理",
    intervalMs,
    runNow: run,
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      timers.clearInterval(handle);
      const pending = inFlight;
      if (pending) await pending;
    },
  };
}
