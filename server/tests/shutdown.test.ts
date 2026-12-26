import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  DEFAULT_SHUTDOWN_GRACE_MS,
  SHUTDOWN_SIGNALS,
  createShutdownController,
  installShutdownHandlers,
} from "../src/shutdown.js";

interface HttpResult {
  status: number;
  body: string;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  return (server.address() as AddressInfo).port;
}

function request(port: number, path: string): Promise<HttpResult> {
  return new Promise<HttpResult>((resolve, reject) => {
    const outgoing = httpRequest(
      { host: "127.0.0.1", port, path, method: "GET", agent: false },
      (incoming) => {
        let body = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => {
          body += chunk;
        });
        incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, body }));
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function closeIfOpen(server: Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

test("BASE-10: 默认等待在途请求的最长时间为 10 秒", () => {
  assert.equal(DEFAULT_SHUTDOWN_GRACE_MS, 10_000);
});

test("BASE-10: 优雅关闭先停止接收新连接，等待在途请求完成后才关闭连接池", async () => {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const server = createServer((incoming, outgoing) => {
    if (incoming.url === "/slow") {
      markStarted();
      void gate.then(() => {
        outgoing.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        outgoing.end("已完成");
      });
      return;
    }
    outgoing.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    outgoing.end("ok");
  });
  const events: string[] = [];
  let endCalls = 0;
  let controller:
    | ReturnType<typeof createShutdownController>
    | undefined;

  try {
    const port = await listen(server);
    controller = createShutdownController(
      {
        server,
        pool: {
          end: async () => {
            endCalls += 1;
            events.push("pool.end");
          },
        },
        backgroundTasks: [
          {
            name: "清理过期临时分块",
            stop: () => {
              events.push("task.stop");
            },
          },
        ],
      },
      { gracePeriodMs: 1_000, log: () => {} },
    );

    const inFlight = request(port, "/slow");
    await started;
    const first = controller.shutdown();
    const second = controller.shutdown();

    assert.strictEqual(first, second, "重复 shutdown 应返回同一个 Promise");
    assert.equal(controller.isShuttingDown, true);
    assert.equal(server.listening, false, "关闭开始后应停止监听");
    await assert.rejects(request(port, "/after-close"), (error: unknown) => {
      return (error as NodeJS.ErrnoException).code === "ECONNREFUSED";
    });
    assert.deepEqual(events, ["task.stop"], "在途请求未完成前不应结束连接池");

    release();
    const response = await inFlight;
    assert.equal(response.status, 200);
    assert.equal(response.body, "已完成");

    const result = await first;
    assert.deepEqual(result, { timedOut: false, hadErrors: false });
    assert.deepEqual(events, ["task.stop", "pool.end"]);
    assert.equal(endCalls, 1, "连接池只能关闭一次");
    assert.strictEqual(controller.shutdown(), first, "结束后的重复调用仍应幂等");
  } finally {
    release();
    await closeIfOpen(server);
  }
});

test("BASE-10: 等待超时后强制断开在途连接，并继续关闭连接池", async () => {
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const server = createServer(() => {
    markStarted();
    // 故意不响应，模拟一直挂起的在途请求
  });
  const logs: string[] = [];

  try {
    const port = await listen(server);
    let endCalls = 0;
    const controller = createShutdownController(
      {
        server,
        pool: {
          end: async () => {
            endCalls += 1;
          },
        },
      },
      { gracePeriodMs: 40, log: (message) => logs.push(message) },
    );
    const inFlightOutcome = request(port, "/never-finishes").then(
      (response) => response,
      (error: unknown) => error,
    );
    await started;

    const result = await controller.shutdown();
    assert.deepEqual(result, { timedOut: true, hadErrors: false });
    assert.equal(endCalls, 1);
    assert.equal(server.listening, false);
    assert.ok(logs.some((line) => line.includes("等待在途请求超时")));

    const outcome = await inFlightOutcome;
    assert.ok(outcome instanceof Error, "超时后客户端应收到连接错误");
  } finally {
    await closeIfOpen(server);
  }
});

test("BASE-10: 后台任务或连接池关闭失败仍完成其余步骤，且日志不泄露原始错误", async () => {
  const server = createServer((_incoming, outgoing) => {
    outgoing.end("ok");
  });
  const events: string[] = [];
  const logs: string[] = [];

  try {
    await listen(server);
    const controller = createShutdownController(
      {
        server,
        pool: {
          end: async () => {
            events.push("pool.end");
            throw new Error("SECRET_POOL_ERROR_TEXT");
          },
        },
        backgroundTasks: [
          {
            name: "清理过期临时分块",
            stop: async () => {
              events.push("task.stop");
              throw new Error("SECRET_TASK_ERROR_TEXT");
            },
          },
        ],
      },
      { gracePeriodMs: 1_000, log: (message) => logs.push(message) },
    );

    const result = await controller.shutdown();
    assert.deepEqual(result, { timedOut: false, hadErrors: true });
    assert.deepEqual(events, ["task.stop", "pool.end"]);
    assert.ok(logs.some((line) => line.includes("清理过期临时分块")));
    assert.ok(logs.some((line) => line.includes("关闭数据库连接池失败")));
    assert.equal(logs.some((line) => line.includes("SECRET_")), false);
  } finally {
    await closeIfOpen(server);
  }
});

test("BASE-10: 对已关闭的 HTTP 服务调用关闭仍能正常回收连接池", async () => {
  const server = createServer();
  await listen(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  let endCalls = 0;
  const controller = createShutdownController(
    {
      server,
      pool: {
        end: async () => {
          endCalls += 1;
        },
      },
    },
    { gracePeriodMs: 100, log: () => {} },
  );

  const result = await controller.shutdown();
  assert.deepEqual(result, { timedOut: false, hadErrors: false });
  assert.equal(endCalls, 1);
});

test("BASE-10: SIGINT 与 SIGTERM 触发优雅关闭，重复信号不重复执行，完成后移除监听", async () => {
  for (const signal of SHUTDOWN_SIGNALS) {
    const server = createServer((_incoming, outgoing) => {
      outgoing.end("ok");
    });
    const signals = new EventEmitter();
    const exitCodes: number[] = [];
    const logs: string[] = [];
    let endCalls = 0;
    let uninstall: (() => void) | undefined;

    try {
      await listen(server);
      const controller = createShutdownController(
        {
          server,
          pool: {
            end: async () => {
              endCalls += 1;
            },
          },
        },
        { gracePeriodMs: 1_000, log: (message) => logs.push(message) },
      );
      uninstall = installShutdownHandlers(controller, {
        signals,
        setExitCode: (code) => exitCodes.push(code),
        log: (message) => logs.push(message),
      });
      assert.equal(signals.listenerCount("SIGINT"), 1);
      assert.equal(signals.listenerCount("SIGTERM"), 1);

      signals.emit(signal);
      assert.equal(controller.isShuttingDown, true);
      signals.emit(signal);
      signals.emit("SIGINT");
      signals.emit("SIGTERM");

      await controller.shutdown();
      await new Promise<void>((resolve) => setImmediate(resolve));

      assert.deepEqual(exitCodes, [0]);
      assert.equal(endCalls, 1);
      assert.equal(signals.listenerCount("SIGINT"), 0);
      assert.equal(signals.listenerCount("SIGTERM"), 0);
      assert.ok(logs.some((line) => line.includes(`收到 ${signal}`)));
      assert.ok(logs.some((line) => line.includes("正在关闭（已收到")));
      assert.ok(logs.some((line) => line.includes("服务已安全退出")));
    } finally {
      uninstall?.();
      await closeIfOpen(server);
    }
  }
});

test("BASE-10: 非法关闭等待时间会被拒绝", () => {
  const server = createServer();
  assert.throws(
    () =>
      createShutdownController(
        { server, pool: { end: async () => {} } },
        { gracePeriodMs: 0 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      createShutdownController(
        { server, pool: { end: async () => {} } },
        { gracePeriodMs: Number.NaN },
      ),
    RangeError,
  );
});
