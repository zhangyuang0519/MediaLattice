import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * 密码策略：按 Unicode 码点计数，不做 trim 或 Unicode 规范化，避免用户输入的密码被悄悄改变。
 * 这两个上限是产品策略常量，不散落在路由或页面中。
 */
export const PASSWORD_POLICY = Object.freeze({
  MIN_CHARACTERS: 8,
  MAX_CHARACTERS: 128,
});

/** 当前密码哈希算法参数；参数同时写入每个哈希，校验时严格核对。 */
export const SCRYPT_PARAMETERS = Object.freeze({
  ALGORITHM: "scrypt",
  N: 32_768,
  r: 8,
  p: 1,
  KEY_LENGTH: 64,
  SALT_LENGTH: 16,
  MAX_MEMORY: 64 * 1024 * 1024,
});

export type PasswordPolicyCode = "PASSWORD_REQUIRED" | "PASSWORD_TOO_SHORT" | "PASSWORD_TOO_LONG";

/** 密码策略错误不携带原始密码，可直接由上层映射为面向用户的错误。 */
export class PasswordPolicyError extends Error {
  readonly code: PasswordPolicyCode;

  constructor(code: PasswordPolicyCode, message: string) {
    super(message);
    this.name = "PasswordPolicyError";
    this.code = code;
  }
}

/** 校验密码策略；任何提示都不包含原始密码。 */
export function validatePasswordPolicy(password: string): void {
  if (typeof password !== "string" || password.trim().length === 0) {
    throw new PasswordPolicyError("PASSWORD_REQUIRED", "请输入密码");
  }

  const length = Array.from(password).length;
  if (length < PASSWORD_POLICY.MIN_CHARACTERS) {
    throw new PasswordPolicyError(
      "PASSWORD_TOO_SHORT",
      `密码至少需要 ${PASSWORD_POLICY.MIN_CHARACTERS} 个字符`,
    );
  }
  if (length > PASSWORD_POLICY.MAX_CHARACTERS) {
    throw new PasswordPolicyError(
      "PASSWORD_TOO_LONG",
      `密码不能超过 ${PASSWORD_POLICY.MAX_CHARACTERS} 个字符`,
    );
  }
}

interface ParsedPasswordHash {
  salt: Buffer;
  derivedKey: Buffer;
}

const STORED_HASH_PATTERN =
  /^scrypt\$N=(\d+),r=(\d+),p=(\d+),keyLen=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

/**
 * 解析自描述哈希 `scrypt$N=…,r=…,p=…,keyLen=…$<salt base64url>$<key base64url>`。
 * 只接受当前支持的参数和规范的无填充 base64url；无法识别的哈希按校验失败处理，不抛错。
 */
function parsePasswordHash(storedHash: string): ParsedPasswordHash | null {
  if (typeof storedHash !== "string") {
    return null;
  }

  const match = STORED_HASH_PATTERN.exec(storedHash);
  if (!match) {
    return null;
  }

  const [, nText, rText, pText, keyLengthText, saltText, derivedKeyText] = match;
  if (
    Number(nText) !== SCRYPT_PARAMETERS.N ||
    Number(rText) !== SCRYPT_PARAMETERS.r ||
    Number(pText) !== SCRYPT_PARAMETERS.p ||
    Number(keyLengthText) !== SCRYPT_PARAMETERS.KEY_LENGTH
  ) {
    return null;
  }

  // regex 已排除填充与非法字符；再检查解码后的长度与规范编码，拒绝同一字节串的多种写法。
  if (saltText === undefined || derivedKeyText === undefined) {
    return null;
  }
  const salt = Buffer.from(saltText, "base64url");
  const derivedKey = Buffer.from(derivedKeyText, "base64url");
  if (
    salt.length !== SCRYPT_PARAMETERS.SALT_LENGTH ||
    derivedKey.length !== SCRYPT_PARAMETERS.KEY_LENGTH ||
    salt.toString("base64url") !== saltText ||
    derivedKey.toString("base64url") !== derivedKeyText
  ) {
    return null;
  }

  return { salt, derivedKey };
}

function encodePasswordHash(salt: Buffer, derivedKey: Buffer): string {
  return [
    SCRYPT_PARAMETERS.ALGORITHM,
    `N=${SCRYPT_PARAMETERS.N},r=${SCRYPT_PARAMETERS.r},p=${SCRYPT_PARAMETERS.p},keyLen=${SCRYPT_PARAMETERS.KEY_LENGTH}`,
    salt.toString("base64url"),
    derivedKey.toString("base64url"),
  ].join("$");
}

function deriveKey(password: string, salt: Buffer, keyLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Node 的 scrypt 是异步 libuv 任务，不占用事件循环执行密钥派生。
    scrypt(
      password,
      salt,
      keyLength,
      {
        N: SCRYPT_PARAMETERS.N,
        r: SCRYPT_PARAMETERS.r,
        p: SCRYPT_PARAMETERS.p,
        maxmem: SCRYPT_PARAMETERS.MAX_MEMORY,
      },
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

/**
 * 以独立随机盐生成 scrypt 哈希。返回的自描述字符串可直接存入 admins.password_hash。
 * 不记录、不返回原始密码；密码策略不通过时抛出 PasswordPolicyError。
 */
export async function hashPassword(password: string): Promise<string> {
  validatePasswordPolicy(password);

  const salt = randomBytes(SCRYPT_PARAMETERS.SALT_LENGTH);
  try {
    const derivedKey = await deriveKey(password, salt, SCRYPT_PARAMETERS.KEY_LENGTH);
    return encodePasswordHash(salt, derivedKey);
  } catch {
    // 不把底层异常（可能含参数或系统信息）带给调用方，也不包含原始密码。
    throw new Error("密码哈希计算失败");
  }
}

/**
 * 校验密码与存储的自描述哈希是否匹配。哈希格式损坏或参数不受支持时返回 false。
 * 可使用 timingSafeEqual 的部分只在两个同长度 Buffer 之间进行。
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (typeof password !== "string") {
    return false;
  }

  const parsed = parsePasswordHash(storedHash);
  if (!parsed) {
    return false;
  }

  let candidate: Buffer;
  try {
    candidate = await deriveKey(password, parsed.salt, parsed.derivedKey.length);
  } catch {
    throw new Error("密码校验计算失败");
  }

  return candidate.length === parsed.derivedKey.length && timingSafeEqual(candidate, parsed.derivedKey);
}
