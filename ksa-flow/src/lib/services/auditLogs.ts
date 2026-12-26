import type { AuditLog, PrismaClient } from "@prisma/client";
import { assertCan, type Actor } from "../roles";

export interface AuditFilter {
  from?: string; // YYYY-MM-DD (한국시간)
  to?: string;
  actorId?: string;
  entity?: string;
}

export const AUDIT_PAGE_SIZE = 200;

function kstDate(day: string | undefined, time: string): Date | undefined {
  if (!day) return undefined;
  const d = new Date(`${day}T${time}+09:00`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** 감사로그 조회 (SPEC §5-10: 기간·사용자·엔터티 필터). 최신순, 읽기 전용. */
export async function listAuditLogs(
  client: PrismaClient,
  actor: Actor,
  filter: AuditFilter = {},
): Promise<AuditLog[]> {
  assertCan(actor, "audit:read");
  return client.auditLog.findMany({
    where: {
      actorId: filter.actorId || undefined,
      entity: filter.entity || undefined,
      createdAt: {
        gte: kstDate(filter.from, "00:00:00.000"),
        lte: kstDate(filter.to, "23:59:59.999"),
      },
    },
    orderBy: { createdAt: "desc" },
    take: AUDIT_PAGE_SIZE,
  });
}
