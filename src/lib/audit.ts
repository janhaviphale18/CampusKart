import { prisma } from "./db";

export async function audit(
  actorId: string,
  action: string,
  entityType: string,
  entityId: string,
  details?: Record<string, unknown>
): Promise<void> {
  await prisma.adminAuditLog.create({
    data: { actorId, action, entityType, entityId, details: details ? (details as object) : undefined },
  });
}
