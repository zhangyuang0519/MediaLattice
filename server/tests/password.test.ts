import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PASSWORD_POLICY,
  SCRYPT_PARAMETERS,
  PasswordPolicyError,
  hashPassword,
  validatePasswordPolicy,
  verifyPassword,
} from "../src/services/password.js";

const VALID_PASSWORD = "correct horse battery staple";
const FIXED_VECTOR_PASSWORD = "MediaLattice 固定测试密码 2026!";
// 独立于实现代码用已知盐生成的固定向量，防止格式或参数变化让已保存密码失效。
const FIXED_VECTOR_HASH =
  "scrypt$N=32768,r=8,p=1,keyLen=64$AAECAwQFBgcICQoLDA0ODw$FC6QkK-yD82oAXS6yc-2xZn2nQ1W7B4VSNHoJn7cXhE1hvYj6Ah_7MOgaNVAD8iyhaSEkrDWRW7UAiJmEoZ35A";

async function expectPolicyError(password: unknown, code: PasswordPolicyError["code"]): Promise<void> {
  await assert.rejects(
    async () => validatePasswordPolicy(password as string),
    (error: unknown) => {
      assert.ok(error instanceof PasswordPolicyError);
      assert.equal(error.code, code);
      if (typeof password === "string" && password.length > 0) {
        assert.equal(error.message.includes(password), false);
      }
      return true;
    },
  );
}

test("AUTH-01 密码策略接受 8–128 个 Unicode 字符并拒绝越界、空值与纯空白", async () => {
  assert.equal(PASSWORD_POLICY.MIN_CHARACTERS, 8);
  assert.equal(PASSWORD_POLICY.MAX_CHARACTERS, 128);

  assert.doesNotThrow(() => validatePasswordPolicy("a".repeat(8)));
  assert.doesNotThrow(() => validatePasswordPolicy("a".repeat(128)));
  assert.doesNotThrow(() => validatePasswordPolicy("密码测试密码测试"));
  assert.doesNotThrow(() => validatePasswordPolicy("😀".repeat(8)));

  await expectPolicyError("short", "PASSWORD_TOO_SHORT");
  await expectPolicyError("a".repeat(129), "PASSWORD_TOO_LONG");
  await expectPolicyError("", "PASSWORD_REQUIRED");
  await expectPolicyError("        ", "PASSWORD_REQUIRED");
  await expectPolicyError(undefined, "PASSWORD_REQUIRED");
});

test("AUTH-01 hashPassword 生成自描述 scrypt 哈希，每次使用独立随机盐且不包含明文", async () => {
  const first = await hashPassword(VALID_PASSWORD);
  const second = await hashPassword(VALID_PASSWORD);
  const pattern =
    /^scrypt\$N=32768,r=8,p=1,keyLen=64\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;

  assert.match(first, pattern);
  assert.match(second, pattern);
  assert.notEqual(first, second);
  assert.ok(first.length <= 255, "哈希必须能存入 admins.password_hash VARCHAR(255)");
  assert.equal(first.includes(VALID_PASSWORD), false);
  assert.equal(first.includes(Buffer.from(VALID_PASSWORD).toString("base64url")), false);
  assert.equal(await verifyPassword(VALID_PASSWORD, first), true);
  assert.equal(await verifyPassword(VALID_PASSWORD, second), true);
});

test("AUTH-01 verifyPassword 接受固定向量并严格校验原密码", async () => {
  assert.equal(SCRYPT_PARAMETERS.ALGORITHM, "scrypt");
  assert.equal(await verifyPassword(FIXED_VECTOR_PASSWORD, FIXED_VECTOR_HASH), true);
  assert.equal(await verifyPassword(`${FIXED_VECTOR_PASSWORD} `, FIXED_VECTOR_HASH), false);
  assert.equal(
    await verifyPassword(FIXED_VECTOR_PASSWORD.toLocaleLowerCase(), FIXED_VECTOR_HASH),
    false,
  );
  assert.equal(await verifyPassword("wrong password", FIXED_VECTOR_HASH), false);
});

test("AUTH-01 verifyPassword 对损坏、非规范或参数不符的存储哈希返回 false 而不是抛错", async () => {
  const parts = FIXED_VECTOR_HASH.split("$");
  const salt = parts[2] ?? "";
  const derivedKey = parts[3] ?? "";
  const tamperedKey = Buffer.from(derivedKey, "base64url");
  tamperedKey[0] = (tamperedKey[0] ?? 0) ^ 1;
  const malformedHashes = [
    "",
    "plaintext-password",
    FIXED_VECTOR_HASH.replace("scrypt$", "argon2$"),
    FIXED_VECTOR_HASH.replace("N=32768", "N=16384"),
    FIXED_VECTOR_HASH.replace("r=8", "r=0"),
    FIXED_VECTOR_HASH.replace("keyLen=64", "keyLen=63"),
    FIXED_VECTOR_HASH.replace(salt, `${salt}=`),
    FIXED_VECTOR_HASH.replace(derivedKey, `${derivedKey.slice(0, -1)}*`),
    `${FIXED_VECTOR_HASH}$extra`,
    `${parts[0] ?? ""}$${parts[1] ?? ""}$${salt}$${tamperedKey.toString("base64url")}`,
  ];

  for (const malformed of malformedHashes) {
    assert.equal(await verifyPassword(FIXED_VECTOR_PASSWORD, malformed), false);
  }
  assert.equal(await verifyPassword(FIXED_VECTOR_PASSWORD, null as unknown as string), false);
  assert.equal(await verifyPassword(null as unknown as string, FIXED_VECTOR_HASH), false);
});

test("AUTH-01 hashPassword 在计算前拒绝不符合策略的密码", async () => {
  await assert.rejects(() => hashPassword("short"), (error: unknown) => {
    assert.ok(error instanceof PasswordPolicyError);
    assert.equal(error.code, "PASSWORD_TOO_SHORT");
    return true;
  });
  await assert.rejects(() => hashPassword("a".repeat(129)), (error: unknown) => {
    assert.ok(error instanceof PasswordPolicyError);
    assert.equal(error.code, "PASSWORD_TOO_LONG");
    return true;
  });
  await assert.rejects(() => hashPassword("        "), (error: unknown) => {
    assert.ok(error instanceof PasswordPolicyError);
    assert.equal(error.code, "PASSWORD_REQUIRED");
    return true;
  });
});

test("AUTH-01 并行哈希各自独立，校验不受其他计算或空白差异影响", async () => {
  const passwords = [
    "first test password",
    "第二个密码测试用例",
    "third test password",
  ];
  const hashes = await Promise.all(passwords.map((password) => hashPassword(password)));

  assert.equal(new Set(hashes).size, passwords.length);
  for (const [index, password] of passwords.entries()) {
    const hash = hashes[index];
    assert.ok(hash);
    assert.equal(await verifyPassword(password, hash), true);
    assert.equal(await verifyPassword(` ${password}`, hash), false);
    assert.equal(await verifyPassword(`${password} `, hash), false);
  }
  assert.equal(await verifyPassword(passwords[0] ?? "", hashes[1] ?? ""), false);
});
