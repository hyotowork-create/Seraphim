import { PrismaClient } from "@prisma/client";

// 개발 중 HMR로 인한 다중 인스턴스 방지 (Next.js 권장 패턴)
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * AuditLog append-only 강제: 앱의 Prisma 클라이언트에서 수정·삭제 호출을 막는다.
 * (raw SQL이나 DB 파일 직접 편집까지 막지는 못한다)
 */
export function withAppendOnlyAudit(client: PrismaClient): PrismaClient {
  return client.$extends({
    query: {
      auditLog: {
        $allOperations({ operation, args, query }) {
          if (/^(update|delete|upsert)/.test(operation)) {
            throw new Error(`AuditLog는 append-only입니다 (${operation} 금지)`);
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

export const prisma =
  globalForPrisma.prisma ??
  withAppendOnlyAudit(
    new PrismaClient({
      log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
    }),
  );

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
