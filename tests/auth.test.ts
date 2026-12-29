import { describe, expect, it } from "vitest";
import { generateApiKey, hashPassword, signJwt, verifyJwt, verifyPassword } from "../src/auth";
import type { Env } from "../src/env";

const env = { PASSWORD_PBKDF2_ITERATIONS: "1000" } as unknown as Env;

describe("password hashing", () => {
  it("round-trips and rejects wrong passwords", async () => {
    const hash = await hashPassword("correct horse battery", env);
    expect(hash.startsWith("pbkdf2$1000$")).toBe(true);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
  });

  it("produces different salts per hash", async () => {
    const a = await hashPassword("same-password", env);
    const b = await hashPassword("same-password", env);
    expect(a).not.toBe(b);
  });
});

describe("JWT HS256", () => {
  it("signs and verifies, rejects tampered/expired", async () => {
    const token = await signJwt({ sub: "user-1" }, "test-secret", 60);
    const payload = await verifyJwt(token, "test-secret");
    expect(payload?.sub).toBe("user-1");
    expect(await verifyJwt(token, "other-secret")).toBeNull();
    const tampered = token.slice(0, -2) + "xx";
    expect(await verifyJwt(tampered, "test-secret")).toBeNull();
    const expired = await signJwt({ sub: "user-1" }, "test-secret", -10);
    expect(await verifyJwt(expired, "test-secret")).toBeNull();
  });
});

describe("API keys", () => {
  it("generates ptk_ keys with stable hash/prefix", async () => {
    const a = await generateApiKey();
    expect(a.raw.startsWith("ptk_")).toBe(true);
    expect(a.prefix).toBe(a.raw.slice(0, 12));
    expect(a.hash).toHaveLength(64);
    const b = await generateApiKey();
    expect(b.raw).not.toBe(a.raw);
  });
});
