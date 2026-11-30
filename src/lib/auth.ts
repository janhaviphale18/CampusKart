import { cookies } from "next/headers";
import { prisma } from "./db";
import { hashPassword, randomToken, sha256, verifyPassword } from "./crypto";
import { forbidden, unauthorized } from "./errors";
import type { Role } from "@prisma/client";

export const SESSION_COOKIE = "ck_session";
const SESSION_HOURS = 8;

export type SessionUser = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  name: string;
  role: Role;
  status: string;
  collegeId: string | null;
  verificationStatus: string | null;
};

export async function createSession(
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null } = {}
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600 * 1000);
  await prisma.session.create({
    data: { tokenHash: sha256(token), userId, expiresAt, ip: meta.ip || null, userAgent: meta.userAgent || null },
  });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
  return { token, expiresAt };
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await prisma.session.deleteMany({ where: { tokenHash: sha256(token) } });
  jar.delete(SESSION_COOKIE);
}

export async function currentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: { include: { student: true } } },
  });
  if (!session) return null;

  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }

  const { user } = session;
  if (user.status === "SUSPENDED" || user.status === "DELETED") return null;

  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    name: `${user.firstName} ${user.lastName}`.trim(),
    role: user.role,
    status: user.status,
    collegeId: user.collegeId,
    verificationStatus: user.student?.status ?? null,
  };
}

export async function requireUser(): Promise<SessionUser> {
  const user = await currentUser();
  if (!user) throw unauthorized();
  return user;
}

export function isVerified(user: SessionUser): boolean {
  return user.role !== "STUDENT" || user.verificationStatus === "APPROVED";
}

export async function requireVerified(): Promise<SessionUser> {
  const user = await requireUser();
  if (!isVerified(user)) {
    throw forbidden("Your student verification is not complete yet.");
  }
  return user;
}

export async function requireRole(...roles: Role[]): Promise<SessionUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) throw forbidden("This area is for administrators only.");
  return user;
}

export async function loginWithPassword(email: string, password: string): Promise<SessionUser> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    include: { student: true },
  });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw unauthorized("Wrong email or password.");
  }
  if (user.status === "SUSPENDED") throw forbidden("Your account is suspended. Please contact the admin.");
  if (user.status === "DELETED") throw unauthorized("This account no longer exists.");
  if (user.status === "PENDING") {
    throw forbidden("Your registration is not complete yet. Finish verification before logging in.");
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    name: `${user.firstName} ${user.lastName}`.trim(),
    role: user.role,
    status: user.status,
    collegeId: user.collegeId,
    verificationStatus: user.student?.status ?? null,
  };
}

export { hashPassword, verifyPassword };
