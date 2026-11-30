import { sendMail } from "./mail";
import { prisma } from "./db";
import type { NotificationType } from "@prisma/client";

export async function notify(
  userId: string,
  type: NotificationType,
  title: string,
  body: string,
  link?: string
): Promise<void> {
  await prisma.notification.create({ data: { userId, type, title, body, link: link ?? null } });
}

export async function notifyMany(
  userIds: string[],
  type: NotificationType,
  title: string,
  body: string,
  link?: string
): Promise<void> {
  const unique = [...new Set(userIds)];
  if (!unique.length) return;
  await prisma.notification.createMany({
    data: unique.map((userId) => ({ userId, type, title, body, link: link ?? null })),
  });
}

export async function emailUser(
  userId: string,
  subject: string,
  text: string
): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, status: true } });
  if (!user || user.status === "DELETED") return;
  await sendMail({ to: user.email, subject, text });
}
