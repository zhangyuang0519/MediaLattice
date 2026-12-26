#!/usr/bin/env node
// 开发模式入口：同时启动 Express API（dev:server）与 Vite（dev:web）。
// 不直接调用 npm.cmd 的二进制文件，而是通过 shell 执行固定的 npm 脚本，
// 这样在 Windows PowerShell 与常见 POSIX shell 中都可以工作。

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const STOP_GRACE_MS = 5_000;
const FORCE_EXIT_MS = 8_000;

/** @type {Set<{ child: import("node:child_process").ChildProcess, script: string, exited: boolean }>} */
const entries = new Set();
let stopping = false;
let exitCode = 0;
let finished = false;
let stopTimer = null;
let forceExitTimer = null;

function clearTimers() {
  if (stopTimer !== null) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
  if (forceExitTimer !== null) {
    clearTimeout(forceExitTimer);
    forceExitTimer = null;
  }
}

function sendTermination(entry, force) {
  if (entry.exited || entry.child.pid === undefined) {
    return;
  }
  try {
    if (isWindows) {
      // npm/shell 会再派生多个进程，必须按进程树结束；/F 同时覆盖强制停止阶段。
      const killer = spawn("taskkill", ["/pid", String(entry.child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => {
        try {
          entry.child.kill();
        } catch {
          // 子进程可能已退出；由 exit 事件完成收尾。
        }
      });
      return;
    }

    // POSIX 下子进程以独立进程组启动，负 PID 可连同 npm 的孙进程一起停止。
    if (entry.child.pid !== undefined) {
      process.kill(-entry.child.pid, force ? "SIGKILL" : "SIGTERM");
    }
  } catch {
    try {
      entry.child.kill(force ? "SIGKILL" : "SIGTERM");
    } catch {
      // 子进程可能已退出；由 exit 事件完成收尾。
    }
  }
}

function maybeFinish() {
  if (!stopping || finished || entries.size > 0) {
    return;
  }
  finished = true;
  clearTimers();
  process.exit(exitCode);
}

function beginShutdown(code) {
  if (stopping) {
    if (code !== 0) {
      exitCode = code;
    }
    return;
  }
  stopping = true;
  exitCode = code;
  for (const entry of entries) {
    sendTermination(entry, false);
  }
  maybeFinish();
  if (finished) {
    return;
  }

  stopTimer = setTimeout(() => {
    for (const entry of entries) {
      sendTermination(entry, true);
    }
  }, STOP_GRACE_MS);
  forceExitTimer = setTimeout(() => {
    console.error("[dev] 等待开发进程退出超时，强制结束。");
    process.exit(exitCode === 0 ? 1 : exitCode);
  }, FORCE_EXIT_MS);
}

function launch(script) {
  // 固定脚本名来自本文件而不是外部输入；shell 只用于解析跨平台的 npm 启动器。
  const child = spawn(`npm run ${script}`, {
    cwd: projectRoot,
    env: process.env,
    stdio: "inherit",
    shell: true,
    detached: !isWindows,
  });
  /** @type {{ child: import("node:child_process").ChildProcess, script: string, exited: boolean }} */
  const entry = { child, script, exited: false };
  entries.add(entry);

  const markExited = (code, signal) => {
    if (entry.exited) {
      return;
    }
    entry.exited = true;
    entries.delete(entry);
    if (!stopping) {
      const how = signal ? `信号 ${signal}` : `退出码 ${code ?? "未知"}`;
      console.error(`[dev] ${script} 已退出（${how}），正在停止开发模式。`);
      beginShutdown(typeof code === "number" && code > 0 ? code : 1);
      return;
    }
    maybeFinish();
  };

  child.once("error", (error) => {
    console.error(`[dev] 无法启动 ${script}：${error.message}`);
    if (child.pid === undefined) {
      markExited(null, null);
    }
  });
  child.once("exit", markExited);
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (stopping) {
      return;
    }
    console.log(`\n[dev] 收到 ${signal}，正在停止 API 与 Vite...`);
    beginShutdown(0);
  });
}

process.on("uncaughtException", (error) => {
  console.error(`[dev] 开发启动脚本发生异常：${error.message}`);
  beginShutdown(1);
});

console.log("[dev] 正在启动 Express API 与 Vite 开发服务器；按 Ctrl+C 可同时停止。");
launch("dev:server");
launch("dev:web");
