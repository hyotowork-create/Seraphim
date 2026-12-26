import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { withAudit } from "../src/lib/audit";
import { normalizeEmail } from "../src/lib/email";
import { redactUser } from "../src/lib/services/users";

// .env 로드 (tsx는 자동 로드하지 않음). Node 22+ 내장 기능 사용.
try {
  process.loadEnvFile();
} catch {
  // .env 없으면 환경변수를 직접 사용
}

/**
 * 초기 SYSADMIN 계정 시드 (멱등).
 * SPEC §2: SYSADMIN은 사용자·설정만 관리, 업무 트랜잭션 전면 금지.
 */
const prisma = new PrismaClient();

async function main() {
  const email = normalizeEmail(process.env.SEED_SYSADMIN_EMAIL ?? "admin@ksa.local");
  const password = process.env.SEED_SYSADMIN_PASSWORD ?? "";
  const name = process.env.SEED_SYSADMIN_NAME ?? "시스템관리자";

  // 시드로 만든 행도 감사로그에 남긴다 (사람이 아닌 행위자이므로 actorId는 "SYSTEM")
  const ctx = { actorId: "SYSTEM", action: "CREATE", ip: null } as const;

  if (!(await prisma.user.findUnique({ where: { email } }))) {
    if (password.length < 8) {
      throw new Error(".env의 SEED_SYSADMIN_PASSWORD를 8자 이상으로 설정하세요");
    }
    const passwordHash = await bcrypt.hash(password, 10);
    await withAudit(prisma, { ...ctx, entity: "User" }, async (tx) => {
      const user = await tx.user.create({
        data: { email, name, role: "SYSADMIN", passwordHash, active: true },
      });
      return { entityId: user.id, after: redactUser(user), result: null };
    });
  }

  // 전결한도 기본 설정값(§3 Setting) — 없으면 생성
  const key = "final_approval_threshold";
  if (!(await prisma.setting.findUnique({ where: { key } }))) {
    await withAudit(prisma, { ...ctx, entity: "Setting" }, async (tx) => {
      const setting = await tx.setting.create({ data: { key, value: "1000000" } });
      return { entityId: key, after: setting, result: null };
    });
  }

  console.log(`[seed] SYSADMIN 준비 완료: ${email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
