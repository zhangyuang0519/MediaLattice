import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Server } from "node:http";
import { createApp } from "./app.js";
import { loadConfig, WEB_DIST_DIR, type AppConfig } from "./config.js";

/** 把监听地址格式化成可直接点击的本地 URL（IPv6 加方括号）。 */
export function formatListenUrl(host: string, port: number): string {
  const formattedHost = host.includes(":") ? `[${host}]` : host;
  return `http://${formattedHost}:${port}`;
}

/** 将监听失败转换成不泄露内部细节的中文提示。 */
export function describeListenFailure(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case "EADDRINUSE":
      return "端口已被占用，请关闭占用该端口的进程或修改 PORT";
    case "EACCES":
      return "没有权限监听该地址或端口，请检查 HOST 和 PORT";
    case "EADDRNOTAVAIL":
      return "监听地址不可用，请检查 HOST";
    default:
      return "HTTP 服务监听失败，请检查 HOST 与 PORT";
  }
}

/**
 * 启动 HTTP 监听。BASE-09 会在调用本函数前补上目录、数据库与迁移检查；
 * 当前阶段只校验配置，不能把此入口当作完整的生产启动流程。
 */
export async function startHttpServer(config: AppConfig): Promise<Server> {
  const app = createApp({ webDistDir: WEB_DIST_DIR });
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(config.port, config.host);
    server.once("listening", () => resolve(server));
    server.once("error", reject);
  });
}

async function main(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    const message = error instanceof Error ? error.message : "配置无效";
    process.stderr.write(`MediaLattice 启动失败：${message}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    await startHttpServer(config);
  } catch (error) {
    process.stderr.write(`MediaLattice 启动失败：${describeListenFailure(error)}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(`MediaLattice 已启动：${formatListenUrl(config.host, config.port)}\n`);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  await main();
}
