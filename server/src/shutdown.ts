import type { EventEmitter } from "node:events";
import type { Server } from "node:http";
import type { Pool } from "mysql2/promise";

/** 等待在途 HTTP 请求自行结束的最长时间；超时后才强制断开剩余连接。 */
export const DEFAULT_SHUTDOWN_GRACE_MS = 10_000;

export const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;
export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/** 需要在关闭数据库连接池之前停止的后台定时器/清理任务。 */
export interface BackgroundTask {
  /** 仅用于安全日志定位的固定名称，不要放用户输入或动态路径。 */
  name: string;
  /** 清除定时器并等待正在执行的回调结束；实现应可重复调用。 */
  stop: () => void | Promise<void>;
}

export interface ShutdownTarget {
  server: Server;
  pool: Pick<Pool, "end">;
  backgroundTasks?: readonly BackgroundTask[];
}

export interface ShutdownOptions {
  /** 等待在途 HTTP 请求结束的毫秒数；超时后强制关闭剩余连接。默认 10 秒。 */
  gracePeriodMs?: number;
  /** 仅输出固定的安全说明，不接收原始错误消息。 */
  log?: (message: string) => void;
}

export interface ShutdownResult {
  timedOut: boolean;
  hadErrors: boolean;
}

export interface ShutdownController {
  readonly isShuttingDown: boolean;
  /** 幂等：并发或重复调用返回同一个 Promise，只执行一次关闭流程。 */
  shutdown: () => Promise<ShutdownResult>;
}

export interface InstallShutdownHandlersOptions {
  /** 测试可注入 EventEmitter；默认监听当前进程的 SIGINT/SIGTERM。 */
  signals?: Pick<EventEmitter, "on" | "off">;
  log?: (message: string) => void;
  /** 测试可接管退出码；默认写入 process.exitCode。 */
  setExitCode?: (code: number) => void;
}

function writeLogLine(message: string): void {
  process.stdout.write(`${message}\n`);
}

function validateGracePeriod(value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError("关闭等待时间必须是正数毫秒");
  }
}

async function shutdownApplication(
  target: ShutdownTarget,
  gracePeriodMs: number,
  log: (message: string) => void,
): Promise<ShutdownResult> {
  let timedOut = false;
  let hadErrors = false;
  const { server } = target;

  // 先同步调用 server.close，立即停止接收新连接，再开始等待后台任务与在途请求。
  const closed = new Promise<unknown>((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (error?: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(error);
    };

    timer = setTimeout(() => {
      timedOut = true;
      log(`等待在途请求超时（${gracePeriodMs} 毫秒），强制关闭剩余连接`);
      server.closeAllConnections();
    }, gracePeriodMs);

    try {
      server.close((error) => finish(error));
      server.closeIdleConnections();
    } catch (error) {
      finish(error);
    }
  });

  const taskOutcomes = (target.backgroundTasks ?? []).map(async (task) => {
    try {
      await task.stop();
      return true;
    } catch {
      log(`停止后台任务“${task.name}”失败`);
      return false;
    }
  });

  const closeError = await closed;
  const closeCode =
    typeof closeError === "object" && closeError !== null
      ? (closeError as { code?: unknown }).code
      : undefined;
  if (closeError !== undefined && closeCode !== "ERR_SERVER_NOT_RUNNING") {
    hadErrors = true;
    log("关闭 HTTP 服务时发生错误");
  }

  const taskResults = await Promise.all(taskOutcomes);
  if (taskResults.includes(false)) hadErrors = true;

  try {
    await target.pool.end();
  } catch {
    hadErrors = true;
    log("关闭数据库连接池失败");
  }

  return { timedOut, hadErrors };
}

/** 创建幂等的关闭控制器；真正的关闭流程只在第一次调用时启动。 */
export function createShutdownController(
  target: ShutdownTarget,
  options: ShutdownOptions = {},
): ShutdownController {
  const gracePeriodMs = options.gracePeriodMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  validateGracePeriod(gracePeriodMs);
  const log = options.log ?? writeLogLine;
  let pending: Promise<ShutdownResult> | undefined;

  return {
    get isShuttingDown(): boolean {
      return pending !== undefined;
    },
    shutdown(): Promise<ShutdownResult> {
      pending ??= shutdownApplication(target, gracePeriodMs, log);
      return pending;
    },
  };
}

/**
 * 监听 SIGINT/SIGTERM 并触发优雅关闭。第一次信号启动关闭流程；关闭期间重复信号仅提示，
 * 不会重复执行关闭。流程结束后移除监听，正常关闭退出码为 0，超时或任一步失败为 1。
 */
export function installShutdownHandlers(
  controller: ShutdownController,
  options: InstallShutdownHandlersOptions = {},
): () => void {
  const signals = options.signals ?? process;
  const log = options.log ?? writeLogLine;
  const setExitCode = options.setExitCode ?? ((code: number) => {
    process.exitCode = code;
  });
  const handlers = new Map<ShutdownSignal, () => void>();
  let received: ShutdownSignal | undefined;
  let uninstalled = false;

  const remove = (): void => {
    if (uninstalled) return;
    uninstalled = true;
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  };

  for (const signal of SHUTDOWN_SIGNALS) {
    handlers.set(signal, () => {
      if (received) {
        log(`正在关闭（已收到 ${received}），请稍候…`);
        return;
      }
      received = signal;
      log(`收到 ${signal}，开始优雅关闭…`);
      void controller
        .shutdown()
        .then((result) => {
          setExitCode(result.timedOut || result.hadErrors ? 1 : 0);
          if (result.timedOut) log("关闭超时：已强制关闭剩余连接");
          else if (result.hadErrors) log("关闭完成，但部分步骤失败，请检查关闭日志");
          else log("服务已安全退出");
        })
        .catch(() => {
          setExitCode(1);
          log("关闭服务时发生错误");
        })
        .finally(remove);
    });
  }
  for (const [signal, handler] of handlers) signals.on(signal, handler);

  return remove;
}
