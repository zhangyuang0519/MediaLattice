/**
 * 登录失败限流的集中策略：同一来源 IP + 用户名在 15 分钟窗口内最多失败 5 次。
 * 本实现只保存在单个 Node.js 进程的内存中，不写库；重启进程后计数清空。
 */
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_RATE_LIMIT_MAX_FAILURES = 5;
/** 防止随机用户名把内存无限撑大；达到上限时优先淘汰窗口已过期或最早的键。 */
export const LOGIN_RATE_LIMIT_MAX_TRACKED_KEYS = 10_000;

export interface LoginRateLimiterOptions {
  readonly windowMs?: number;
  readonly maxFailures?: number;
  readonly maxTrackedKeys?: number;
  readonly now?: () => Date;
}

export type LoginRateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number };

export interface LoginRateLimiter {
  /** 当前是否允许尝试；达到上限时给出至少 1 秒的 Retry-After 建议。 */
  check(key: string): LoginRateLimitDecision;
  /** 记录一次真正的凭据校验失败（或账号已停用）。 */
  recordFailure(key: string): void;
  /** 登录成功后清除这个键的失败计数。 */
  reset(key: string): void;
}

/** 生成限流键：同一 IP 下的用户名忽略首尾空白与大小写，不同 IP 或用户名互不影响。 */
export function createLoginRateLimitKey(ip: string, username: string): string {
  return JSON.stringify([ip, username.trim().toLowerCase()]);
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label}必须是正整数`);
  }
}

/**
 * 创建内存滑动窗口限流器。时间来自可注入的 UTC 时钟，窗口边界的数据会立即剔除。
 * `check` 只读；只有调用方确认一次登录失败后才调用 `recordFailure`，成功则 `reset`。
 */
export function createLoginRateLimiter(options: LoginRateLimiterOptions = {}): LoginRateLimiter {
  const windowMs = options.windowMs ?? LOGIN_RATE_LIMIT_WINDOW_MS;
  const maxFailures = options.maxFailures ?? LOGIN_RATE_LIMIT_MAX_FAILURES;
  const maxTrackedKeys = options.maxTrackedKeys ?? LOGIN_RATE_LIMIT_MAX_TRACKED_KEYS;
  const now = options.now ?? (() => new Date());
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError("登录限流窗口必须是正数毫秒");
  }
  assertPositiveInteger(maxFailures, "登录失败上限");
  assertPositiveInteger(maxTrackedKeys, "登录限流跟踪键上限");

  const failures = new Map<string, number[]>();

  function activeFailures(key: string, nowMs: number): number[] {
    const recorded = failures.get(key);
    if (!recorded) return [];
    const cutoff = nowMs - windowMs;
    const active = recorded.filter((timestamp) => timestamp > cutoff);
    if (active.length === 0) {
      failures.delete(key);
    } else if (active.length !== recorded.length) {
      failures.set(key, active);
    }
    return active;
  }

  function makeRoomForNewKey(nowMs: number, key: string): void {
    if (failures.size < maxTrackedKeys) return;
    const cutoff = nowMs - windowMs;
    for (const [existingKey, timestamps] of failures) {
      const last = timestamps[timestamps.length - 1];
      if (last !== undefined && last <= cutoff) failures.delete(existingKey);
    }
    while (failures.size >= maxTrackedKeys) {
      let evicted = false;
      for (const existingKey of failures.keys()) {
        if (existingKey !== key) {
          failures.delete(existingKey);
          evicted = true;
          break;
        }
      }
      if (!evicted) break;
    }
  }

  return {
    check(key) {
      const nowMs = now().getTime();
      const active = activeFailures(key, nowMs);
      if (active.length < maxFailures) return { allowed: true };
      const oldest = active[0];
      if (oldest === undefined) return { allowed: true };
      const retryAfterMs = Math.max(1, oldest + windowMs - nowMs);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    },

    recordFailure(key) {
      const nowMs = now().getTime();
      const active = activeFailures(key, nowMs);
      if (active.length === 0) makeRoomForNewKey(nowMs, key);
      active.push(nowMs);
      if (active.length > maxFailures) active.splice(0, active.length - maxFailures);
      failures.set(key, active);
    },

    reset(key) {
      failures.delete(key);
    },
  };
}
