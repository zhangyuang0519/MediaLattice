import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, loadConfig } from "./config.js";
import { formatListenUrl } from "./http-server.js";
import { startSessionCleanup } from "./services/session.js";
import { createShutdownController, installShutdownHandlers } from "./shutdown.js";
import { StartupError, startApplication } from "./startup.js";

export { describeListenFailure, formatListenUrl, startHttpServer } from "./http-server.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    const message = error instanceof ConfigError ? error.message : "配置无效，请检查环境变量与 .env 文件";
    process.stderr.write(`MediaLattice 启动失败：${message}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    const running = await startApplication(config);
    const { server } = running;
    // 登录会话按绝对时间过期；每小时清理一次，关闭时由优雅退出控制器等待其停止。
    const sessionCleanup = startSessionCleanup(running.pool);
    installShutdownHandlers(
      createShutdownController({ ...running, backgroundTasks: [sessionCleanup] }),
    );
    const address = server.address();
    const listeningPort =
      address && typeof address === "object" ? address.port : config.port;
    process.stdout.write(`MediaLattice 已启动：${formatListenUrl(config.host, listeningPort)}\n`);
  } catch (error) {
    const message =
      error instanceof StartupError ? error.message : "服务启动失败，请检查配置和运行环境";
    process.stderr.write(`MediaLattice 启动失败：${message}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  await main();
}
