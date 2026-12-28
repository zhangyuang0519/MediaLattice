import type { Server } from "node:http";
import type { Pool } from "mysql2/promise";
import { createApp } from "./app.js";
import { WEB_DIST_DIR, type AppConfig } from "./config.js";
import { createApiAccessGate } from "./middleware/api-access.js";
import { createApiRouter } from "./routes/api.js";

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
 * 创建 Express 应用并开始监听。调用前必须由启动流程完成配置、目录与数据库检查。
 * 传入的 pool 用于 /api 默认认证门禁；公开白名单、root 接口与所有业务路由共用它。
 */
export async function startHttpServer(config: AppConfig, pool: Pool): Promise<Server> {
  const app = createApp({
    webDistDir: WEB_DIST_DIR,
    apiRouter: createApiRouter(pool, {
      cookieSecure: config.cookieSecure,
      dataDir: config.dataDir,
      maxUploadBytes: config.maxUploadBytes,
    }),
    apiAccessGate: createApiAccessGate({ store: pool }),
  });
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(config.port, config.host);
    server.once("listening", () => resolve(server));
    server.once("error", reject);
  });
}
