import crypto from "node:crypto";
import { randomDigits } from "./crypto";

export function otpCodeHash(scope: string, code: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) throw new Error("SESSION_SECRET is not configured.");
  return crypto.createHmac("sha256", secret).update(`${scope}:${code}`).digest("hex");
}

export function createOtp(scope: string, length = 6) {
  const code = randomDigits(length);
  return { code, hash: otpCodeHash(scope, code) };
}

export function otpMatches(scope: string, code: string, storedHash: string): boolean {
  const incoming = otpCodeHash(scope, code);
  const left = Buffer.from(incoming);
  const right = Buffer.from(String(storedHash));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function otpExpiry(minutes: number): Date {
  return new Date(Date.now() + minutes * 60 * 1000);
}
