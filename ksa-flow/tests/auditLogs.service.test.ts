import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { ForbiddenError } from "@/lib/errors";
import type { Actor } from "@/lib/roles";
import { listAuditLogs } from "@/lib/services/auditLogs";
import { createTestDb } from "./helpers/db";

let prisma: PrismaClient;
let cleanup: () => Promise<void>;
const actor = (role: Actor["role"]): Actor => ({ id: role, role, active: true });

beforeAll(async () => {
  ({ prisma, cleanup } = createTestDb());
  const row = (entityId: string, actorId: string, entity: string, at: string) => ({
    entityId, actorId, entity, action: "CREATE", createdAt: new Date(at),
  });
  await prisma.auditLog.createMany({
    data: [
      row("1", "u1", "User", "2026-07-31T14:59:59Z"), // KST 7/31 23:59
      row("2", "u1", "User", "2026-07-31T15:00:00Z"), // KST 8/1 00:00
      row("3", "u2", "BudgetCode", "2026-08-01T14:59:59Z"), // KST 8/1 23:59
      row("4", "u2", "User", "2026-08-01T15:00:00Z"), // KST 8/2 00:00
    ],
  });
});
afterAll(() => cleanup());

describe("감사로그 조회", () => {
  const ids = async (f: Parameters<typeof listAuditLogs>[2]) =>
    (await listAuditLogs(prisma, actor("AUDITOR"), f)).map((l) => l.entityId);

  it("기간은 한국시간 하루 단위, 최신순", async () => {
    expect(await ids({ from: "2026-08-01", to: "2026-08-01" })).toEqual(["3", "2"]);
  });
  it("사용자·엔터티 필터, 빈 값·잘못된 날짜는 무시", async () => {
    expect(await ids({ actorId: "u2", entity: "User" })).toEqual(["4"]);
    expect(await ids({ from: "", to: "엉터리", actorId: "", entity: "" })).toHaveLength(4);
  });
  it("STAFF·ADMIN·SYSADMIN은 403", async () => {
    for (const r of ["STAFF", "ADMIN", "SYSADMIN"] as const) {
      await expect(listAuditLogs(prisma, actor(r))).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
