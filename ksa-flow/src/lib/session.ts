import { headers } from "next/headers";
import { auth } from "@/auth";
import { prisma } from "./prisma";
import type { Actor } from "./roles";
import type { Role } from "./enums";

/**
 * 현재 세션을 Actor로 변환 (없으면 null).
 * 역할·활성 여부는 JWT가 아니라 매번 DB에서 읽는다 — 비활성화·역할변경이 즉시 반영되어야 한다.
 */
export async function getActor(): Promise<Actor | null> {
  const session = await auth();
  if (!session?.user?.id) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, role: true, active: true },
  });
  if (!user?.active) return null;

  // 리버스 프록시가 마지막에 덧붙인 값이 실제 접속 IP다 (앞부분은 클라이언트가 위조 가능)
  const forwarded = (await headers()).get("x-forwarded-for");
  const ip = forwarded?.split(",").at(-1)?.trim() || null;

  return { id: user.id, role: user.role as Role, active: user.active, ip };
}
