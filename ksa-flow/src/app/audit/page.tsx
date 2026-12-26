import { redirect } from "next/navigation";
import { Nav } from "@/components/Nav";
import { prisma } from "@/lib/prisma";
import { can } from "@/lib/roles";
import { AUDIT_PAGE_SIZE, listAuditLogs } from "@/lib/services/auditLogs";
import { getActor } from "@/lib/session";

export const dynamic = "force-dynamic";

type Params = Record<string, string | string[] | undefined>;

export default async function AuditPage({ searchParams }: { searchParams: Promise<Params> }) {
  const actor = await getActor();
  if (!actor) redirect("/login?callbackUrl=/audit");
  if (!can(actor, "audit:read")) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <p className="text-2xl font-bold text-red-600">403</p>
        <p className="mt-2 text-slate-600">감사로그 열람 권한이 없습니다.</p>
      </main>
    );
  }

  const params = await searchParams;
  const one = (k: string) => (typeof params[k] === "string" ? params[k] : "");
  const filter = { from: one("from"), to: one("to"), actorId: one("actorId"), entity: one("entity") };

  const [logs, users, entities] = await Promise.all([
    listAuditLogs(prisma, actor, filter),
    prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.auditLog.findMany({ distinct: ["entity"], select: { entity: true } }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const field = "rounded border px-3 py-2";

  return (
    <>
      <Nav actor={actor} name={names.get(actor.id) ?? actor.id} />
      <main className="mx-auto max-w-5xl px-4 py-6">
        <h1 className="mb-4 text-xl font-bold">감사로그</h1>
        <form className="mb-4 flex flex-wrap gap-2 text-sm">
          <input type="date" name="from" aria-label="시작일" defaultValue={filter.from} className={field} />
          <input type="date" name="to" aria-label="종료일" defaultValue={filter.to} className={field} />
          <select name="actorId" aria-label="사용자" defaultValue={filter.actorId} className={field}>
            <option value="">전체 사용자</option>
            <option value="SYSTEM">SYSTEM</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <select name="entity" aria-label="대상" defaultValue={filter.entity} className={field}>
            <option value="">전체 대상</option>
            {entities.map((e) => (
              <option key={e.entity}>{e.entity}</option>
            ))}
          </select>
          <button type="submit" className="rounded bg-indigo-600 px-4 py-2 text-white">
            조회
          </button>
        </form>
        {logs.length === 0 && <p className="text-slate-500">조건에 맞는 기록이 없습니다.</p>}
        <ul className="space-y-2">
          {logs.map((l) => (
            <li key={l.id} className="rounded-lg border bg-white p-3 text-sm">
              <div className="flex flex-wrap gap-x-3">
                <span className="text-slate-500">
                  {l.createdAt.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
                </span>
                <span className="font-medium">{names.get(l.actorId) ?? l.actorId}</span>
                <span>
                  {l.entity} · {l.action}
                </span>
                <span className="text-slate-400">{l.ip}</span>
              </div>
              <details className="mt-1 text-xs text-slate-600">
                <summary className="cursor-pointer">변경 내용</summary>
                <pre className="mt-1 whitespace-pre-wrap break-all">전: {l.before ?? "없음"}</pre>
                <pre className="mt-1 whitespace-pre-wrap break-all">후: {l.after ?? "없음"}</pre>
              </details>
            </li>
          ))}
        </ul>
        {logs.length === AUDIT_PAGE_SIZE && (
          <p className="mt-3 text-sm text-slate-500">
            최근 {AUDIT_PAGE_SIZE}건만 표시합니다. 기간을 좁혀 조회하세요.
          </p>
        )}
      </main>
    </>
  );
}
