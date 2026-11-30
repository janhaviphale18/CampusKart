import { describe, expect, it } from "vitest";
import { hashPassword, reference, sha256, verifyPassword } from "@/lib/crypto";
import { createOtp, otpCodeHash, otpExpiry, otpMatches } from "@/lib/otp";

describe("password hashing", () => {
  it("verifies the original password and rejects a wrong one", () => {
    const stored = hashPassword("TestPass123");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(verifyPassword("TestPass123", stored)).toBe(true);
    expect(verifyPassword("testpass123", stored)).toBe(false);
  });

  it("salts every hash so equal passwords differ", () => {
    expect(hashPassword("same-password")).not.toBe(hashPassword("same-password"));
  });

  it("rejects malformed stored hashes without throwing", () => {
    expect(verifyPassword("x", "not-a-hash")).toBe(false);
    expect(verifyPassword("x", "scrypt$1$bad$bad")).toBe(false);
  });
});

describe("sha256 and references", () => {
  it("is stable for the same input", () => {
    expect(sha256("campuskart")).toBe(sha256("campuskart"));
    expect(sha256("a")).not.toBe(sha256("b"));
  });

  it("builds prefixed references", () => {
    expect(reference("CK-S-")).toMatch(/^CK-S-/);
  });
});

describe("handover OTPs", () => {
  it("creates a six-digit code with a matching hash", () => {
    const { code, hash } = createOtp("handover:purchase-1");
    expect(code).toMatch(/^\d{6}$/);
    expect(otpMatches("handover:purchase-1", code, hash)).toBe(true);
  });

  it("binds the code to its scope", () => {
    const { code, hash } = createOtp("handover:purchase-1");
    expect(otpMatches("handover:purchase-2", code, hash)).toBe(false);
  });

  it("rejects a different code", () => {
    const { code, hash } = createOtp("handover:purchase-1");
    const other = code === "000000" ? "111111" : "000000";
    expect(otpMatches("handover:purchase-1", other, hash)).toBe(false);
  });

  it("sets expiry in the future", () => {
    expect(otpExpiry(30).getTime()).toBeGreaterThan(Date.now());
  });

  it("derives the same hash deterministically", () => {
    expect(otpCodeHash("scope", "123456")).toBe(otpCodeHash("scope", "123456"));
  });
});
