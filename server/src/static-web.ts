import path from "node:path";
import express, { type Express, type NextFunction, type Request, type Response } from "express";

const HTML_MEDIA_TYPE = "text/html";

/** 浏览器页面导航请求会显式携带 text/html；资源请求与 fetch 调用通常不会。 */
export function acceptsHtml(req: Request): boolean {
  const accept = req.headers.accept;
  if (typeof accept !== "string") {
    return false;
  }
  return accept.split(",").some((entry) => entry.split(";")[0]?.trim().toLowerCase() === HTML_MEDIA_TYPE);
}

/**
 * 只有 GET/HEAD 的页面导航才允许回退到 index.html。
 * API、非页面请求和缺失的静态资源（诸如 .js/.css 或点文件）都不能拿到 HTML。
 */
function isSpaNavigation(req: Request): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return false;
  }
  if (!acceptsHtml(req)) {
    return false;
  }
  const segments = req.path.split("/");
  if (segments.some((segment) => segment.startsWith("."))) {
    return false;
  }
  const extension = path.posix.extname(req.path).toLowerCase();
  return extension.length === 0 || extension === ".html";
}

function isClientStaticError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const status = (error as { status?: unknown; statusCode?: unknown }).status ??
    (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" && status >= 400 && status < 500;
}

/**
 * 挂载生产前端：静态文件只来自 webDistDir，随后仅对页面导航回退 index.html。
 * 不把项目根目录作为静态根，因此 data/、.env 等永远不在可托管范围内。
 */
export function mountWebApp(app: Express, webDistDir: string): void {
  const staticRoot = path.resolve(webDistDir);
  const indexFile = path.join(staticRoot, "index.html");
  const serveStatic = express.static(staticRoot, {
    index: "index.html",
    redirect: false,
    dotfiles: "deny",
    fallthrough: true,
    setHeaders: (res, filePath) => {
      if (filePath.toLowerCase().endsWith(".html")) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    serveStatic(req, res, (error?: unknown) => {
      // 无效编码、点文件、越界路径等静态客户端错误统一按“不存在”继续处理，
      // 不把静态中间件的英文错误页透出，也不误报为 500。
      if (error && isClientStaticError(error)) {
        next();
        return;
      }
      next(error);
    });
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isSpaNavigation(req)) {
      next();
      return;
    }
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(indexFile, (error?: Error) => {
      if (!error) {
        return;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (!res.headersSent && (code === "ENOENT" || code === "ENOTDIR")) {
        next();
        return;
      }
      next(error);
    });
  });
}
