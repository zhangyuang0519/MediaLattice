import { createInterface } from "node:readline";
import { createInterface as createPromiseInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import type { Pool } from "mysql2/promise";
import { ConfigError, loadConfig } from "../config.js";
import { describeDatabaseError } from "../db/errors.js";
import { MigrationError, assertMigrationsCurrent } from "../db/migrate.js";
import { createDatabasePool } from "../db/pool.js";
import {
  PASSWORD_POLICY,
  PasswordPolicyError,
  validatePasswordPolicy,
} from "../services/password.js";
import {
  RootAdminNotFoundError,
  resetRootPassword,
  type RootPasswordResetStore,
} from "../services/root-password-reset.js";

const RESET_PROMPTS = [
  `请输入新的 root 密码（至少 ${PASSWORD_POLICY.MIN_CHARACTERS} 个字符）：`,
  "请再次输入新的 root 密码：",
] as const;

const INVALID_ARGUMENTS_MESSAGE =
  "此命令不接受命令行参数；新密码只能通过交互输入，请直接运行 npm run reset:root-password。\n";
const CANCELLED_MESSAGE = "已取消：未读取到完整的新密码。未做任何更改。\n";
const MISMATCH_MESSAGE = "两次输入的新密码不一致，未做任何更改。\n";

export interface ResetRootPasswordCliOptions {
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
  readonly errorOutput?: NodeJS.WritableStream;
  readonly args?: readonly string[];
  /** 测试可注入已连接的测试库；正常 CLI 始终从配置创建真实 MySQL 连接池。 */
  readonly store?: RootPasswordResetStore;
}

interface TerminalInput extends NodeJS.ReadableStream {
  isTTY?: boolean;
}

/** 非 TTY（管道/重定向）用异步行迭代器，EOF 时能明确取消而不无限等待。 */
async function readPipedAnswers(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  prompts: readonly string[],
): Promise<string[] | null> {
  const rl = createInterface({ input, crlfDelay: Infinity });
  const iterator = rl[Symbol.asyncIterator]();
  const answers: string[] = [];
  try {
    for (const prompt of prompts) {
      output.write(prompt);
      const next = await iterator.next();
      if (next.done) {
        output.write("\n");
        return null;
      }
      answers.push(next.value);
    }
    return answers;
  } finally {
    rl.close();
  }
}

/**
 * 交互式终端用 readline 的行编辑能力，但不让它回显输入；并关闭历史记录，
 * 避免密码残留在行编辑历史中。Ctrl+C 或 Ctrl+D 都按取消处理。
 */
async function readHiddenTtyAnswers(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  prompts: readonly string[],
): Promise<string[] | null> {
  const rl = createPromiseInterface({
    input,
    output,
    terminal: true,
    historySize: 0,
  });
  const internal = rl as unknown as { _writeToOutput: (text: string) => void };
  if (typeof internal._writeToOutput === "function") {
    internal._writeToOutput = () => {};
  }

  const closed = new Promise<null>((resolve) => {
    rl.once("close", () => resolve(null));
  });
  const interrupted = new AbortController();
  const onSigint = () => interrupted.abort();
  rl.on("SIGINT", onSigint);

  const answers: string[] = [];
  try {
    for (const prompt of prompts) {
      output.write(prompt);
      const answer = rl.question("", { signal: interrupted.signal });
      const result = await Promise.race([answer, closed]);
      if (result === null) {
        output.write("\n");
        return null;
      }
      answers.push(result);
      output.write("\n");
    }
    return answers;
  } catch {
    output.write("\n");
    return null;
  } finally {
    rl.off("SIGINT", onSigint);
    rl.close();
  }
}

async function readNewPasswordAnswers(
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<string[] | null> {
  if ((input as TerminalInput).isTTY === true) {
    return readHiddenTtyAnswers(input, output, RESET_PROMPTS);
  }
  return readPipedAnswers(input, output, RESET_PROMPTS);
}

/**
 * `npm run reset:root-password` 的入口：仅本机命令行维护使用，不暴露 HTTP 路由。
 * 绝不从命令行参数读取密码；成功时只输出撤销会话数量，不输出密码或哈希。
 */
export async function runResetRootPasswordCli(
  options: ResetRootPasswordCliOptions = {},
): Promise<number> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const args = options.args ?? process.argv.slice(2);

  if (args.length > 0) {
    errorOutput.write(INVALID_ARGUMENTS_MESSAGE);
    return 1;
  }

  let pool: Pool | undefined;
  try {
    let store = options.store;
    if (!store) {
      const config = loadConfig();
      pool = createDatabasePool(config.db);
      await assertMigrationsCurrent(pool);
      store = pool;
    }

    output.write("MediaLattice root 密码重置（仅限服务器本机维护）\n");
    const answers = await readNewPasswordAnswers(input, output);
    if (!answers) {
      errorOutput.write(CANCELLED_MESSAGE);
      return 1;
    }
    const newPassword = answers[0] ?? "";
    const confirmation = answers[1] ?? "";
    if (newPassword !== confirmation) {
      errorOutput.write(MISMATCH_MESSAGE);
      return 1;
    }
    validatePasswordPolicy(newPassword);

    const result = await resetRootPassword(store, newPassword);
    output.write(
      `root 密码已重置，原有 root 会话已全部失效（共撤销 ${result.revokedSessions} 个）。\n请使用新密码重新登录。\n`,
    );
    return 0;
  } catch (error) {
    let message: string;
    if (
      error instanceof ConfigError ||
      error instanceof MigrationError ||
      error instanceof RootAdminNotFoundError
    ) {
      message = error.message;
    } else if (error instanceof PasswordPolicyError) {
      message = `新密码不符合要求：${error.message}`;
    } else {
      message = describeDatabaseError(error);
    }
    errorOutput.write(`root 密码重置失败：${message}\n`);
    return 1;
  } finally {
    if (pool) {
      try {
        await pool.end();
      } catch {
        // 关闭失败不覆盖原始退出结果。
      }
    }
  }
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url === pathToFileURL(entryArg).href) {
  void runResetRootPasswordCli().then((code) => {
    process.exitCode = code;
  });
}
