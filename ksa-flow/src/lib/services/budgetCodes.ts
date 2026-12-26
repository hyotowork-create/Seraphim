import type { BudgetCode, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { fundSourceSchema } from "../enums";
import { assertCan, type Actor } from "../roles";
import { updateAction, withAudit } from "../audit";
import { ConflictError, NotFoundError, ValidationError } from "../errors";

/**
 * 예산코드 CRUD (SPEC §5-6, ADMIN). 모든 쓰기는 audit + capability 검사.
 * 금액은 정수(원). 음수/실수 금지.
 */

/** DB Int(32bit) 상한. 넘기면 저장이 실패하므로 입력 단계에서 막는다. */
export const MAX_AMOUNT = 2_147_483_647;
const amountSchema = z
  .number()
  .int()
  .nonnegative()
  .max(MAX_AMOUNT, "금액은 2,147,483,647원(약 21억)을 넘을 수 없습니다");

export const createBudgetCodeSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  fiscalYear: z.number().int().gte(2000).lte(2100),
  fundSource: fundSourceSchema,
  annualLimit: amountSchema,
  active: z.boolean().optional().default(true),
});
export type CreateBudgetCodeInput = z.infer<typeof createBudgetCodeSchema>;

export const updateBudgetCodeSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  fiscalYear: z.number().int().gte(2000).lte(2100).optional(),
  fundSource: fundSourceSchema.optional(),
  annualLimit: amountSchema.optional(),
  active: z.boolean().optional(),
}).refine((v) => Object.values(v).some((x) => x !== undefined), "변경할 항목이 없습니다");
export type UpdateBudgetCodeInput = z.infer<typeof updateBudgetCodeSchema>;

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    throw new ValidationError(res.error.issues.map((i) => i.message).join(", "));
  }
  return res.data;
}

export async function createBudgetCode(
  client: PrismaClient,
  actor: Actor,
  input: unknown,
): Promise<BudgetCode> {
  assertCan(actor, "budget:manage");
  const data = parse(createBudgetCodeSchema, input);

  const dup = await client.budgetCode.findUnique({ where: { code: data.code } });
  if (dup) throw new ConflictError("이미 존재하는 예산코드입니다");

  return withAudit(
    client,
    { actorId: actor.id, entity: "BudgetCode", action: "CREATE", ip: actor.ip ?? null },
    async (tx) => {
      const created = await tx.budgetCode.create({
        data: { ...data, createdById: actor.id },
      });
      return { entityId: created.id, after: created, result: created };
    },
  );
}

export async function listBudgetCodes(
  client: PrismaClient,
  actor: Actor,
): Promise<BudgetCode[]> {
  // 목록 조회는 대시보드/예산관리 화면 공통 — dashboard:view 이상이면 허용
  // (SYSADMIN은 dashboard:view 없음 → 자동 차단)
  assertCan(actor, "dashboard:view");
  return client.budgetCode.findMany({ orderBy: { code: "asc" } });
}

export async function updateBudgetCode(
  client: PrismaClient,
  actor: Actor,
  id: string,
  input: unknown,
): Promise<BudgetCode> {
  assertCan(actor, "budget:manage");
  const patch = parse(updateBudgetCodeSchema, input);

  return withAudit(
    client,
    {
      actorId: actor.id,
      entity: "BudgetCode",
      action: "UPDATE",
      ip: actor.ip ?? null,
    },
    async (tx) => {
      const before = await tx.budgetCode.findUnique({ where: { id } });
      if (!before) throw new NotFoundError("예산코드를 찾을 수 없습니다");
      const updated = await tx.budgetCode.update({ where: { id }, data: patch });
      return {
        entityId: id,
        action: updateAction(before, updated),
        before,
        after: updated,
        result: updated,
      };
    },
  );
}
