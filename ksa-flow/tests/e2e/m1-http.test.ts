import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "../helpers/db";

/**
 * M1 완료 기준을 실제 프로덕션 서버(next start)에 로그인해서 검증한다.
 * 순수함수 테스트만으로는 로그인·미들웨어·세션 연결이 깨진 것을 잡지 못한다.
 */
const ROOT = path.resolve(__dirname, "../..");
const PW = "password123";
let base: string;
let server: ChildProcess;
let prisma: PrismaClient;
let cleanup: () => Promise<void>;

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

class Client {
  private jar = new Map<string, string>();

  async req(url: string, init: RequestInit = {}) {
    const res = await fetch(base + url, {
      ...init,
      redirect: "manual",
      headers: { ...init.headers, cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") },
    });
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (v) this.jar.set(k, v);
      else this.jar.delete(k);
    }
    return res;
  }

  json(method: string, url: string, body: unknown) {
    return this.req(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async login(email: string, password = PW) {
    const { csrfToken } = await (await this.req("/api/auth/csrf")).json();
    await this.req("/api/auth/callback/credentials", {
      method: "POST",
      body: new URLSearchParams({ csrfToken, email, password }),
    });
    return [...this.jar.keys()].some((k) => k.includes("session-token"));
  }
}

const sys = new Client();
const as: Record<string, Client> = {};

beforeAll(async () => {
  const db = createTestDb();
  ({ prisma, cleanup } = db);
  await prisma.user.create({
    data: { email: "sys@ksa.local", name: "sys", role: "SYSADMIN", passwordHash: await bcrypt.hash(PW, 10) },
  });

  const port = await freePort();
  base = `http://localhost:${port}`;
  // AUTH_TRUST_HOST 없이 띄운다 — 배포 기본 설정에서 로그인이 되는지가 검증 대상
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    DATABASE_URL: db.url,
    AUTH_SECRET: "e2e-only-secret-e2e-only-secret-1234",
  };
  delete env.AUTH_TRUST_HOST;
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    cwd: ROOT,
    env,
    stdio: "ignore",
  });
  for (let i = 0; ; i++) {
    const up = await fetch(`${base}/login`).then((r) => r.ok, () => false);
    if (up) break;
    if (i > 60) throw new Error("서버가 뜨지 않았습니다");
    await new Promise((r) => setTimeout(r, 250));
  }
});

afterAll(async () => {
  server?.kill();
  await cleanup?.();
});

describe("M1 완료 기준 (HTTP)", () => {
  it("① SYSADMIN이 로그인해 역할별 사용자를 생성하고, 생성된 사용자가 로그인한다", async () => {
    expect(await sys.login("sys@ksa.local")).toBe(true);
    for (const role of ["STAFF", "ADMIN", "DIRECTOR", "AUDITOR"]) {
      const email = `${role.toLowerCase()}@ksa.local`;
      const res = await sys.json("POST", "/api/users", { email, name: role, password: PW, role });
      expect(res.status).toBe(201);
      as[role] = new Client();
      expect(await as[role].login(email)).toBe(true);
    }
    expect(await new Client().login("staff@ksa.local", "wrong-password")).toBe(false);
  });

  it("② STAFF의 /settings는 403, SYSADMIN은 200", async () => {
    expect((await as.STAFF.req("/settings")).status).toBe(403);
    expect((await as.STAFF.req("/api/users")).status).toBe(403);
    expect((await sys.req("/settings")).status).toBe(200);
  });

  it("③ 사용자·예산코드의 생성·수정·중지가 전부 AuditLog에 남는다", async () => {
    const staff = await prisma.user.findUniqueOrThrow({ where: { email: "staff@ksa.local" } });
    expect((await sys.json("PATCH", `/api/users/${staff.id}`, { name: "새이름" })).status).toBe(200);

    const created = await as.ADMIN.json("POST", "/api/budget-codes", {
      code: "2026-사업-01", name: "도시락", fiscalYear: 2026, fundSource: "SUBSIDY", annualLimit: 5_000_000,
    });
    expect(created.status).toBe(201);
    const { id } = await created.json();
    expect((await as.ADMIN.json("PATCH", `/api/budget-codes/${id}`, { annualLimit: 7_000_000 })).status).toBe(200);
    expect((await as.ADMIN.json("PATCH", `/api/budget-codes/${id}`, { active: false })).status).toBe(200);

    const actions = async (entityId: string) =>
      (await prisma.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } })).map((l) => l.action);
    expect(await actions(staff.id)).toEqual(["CREATE", "UPDATE"]);
    expect(await actions(id)).toEqual(["CREATE", "UPDATE", "DEACTIVATE"]);
    expect(await prisma.auditLog.count({ where: { ip: null } })).toBe(0);
  });
});

describe("접근 통제 (HTTP)", () => {
  it("미인증: 화면은 로그인으로, API는 401", async () => {
    const anon = new Client();
    const page = await anon.req("/settings");
    expect(page.status).toBe(307);
    expect(page.headers.get("location")).toContain("/login");
    expect((await anon.req("/api/users")).status).toBe(401);
  });

  it("감사·상임이사는 예산·감사로그를 보되 예산을 만들 수 없다", async () => {
    for (const role of ["AUDITOR", "DIRECTOR"]) {
      expect((await as[role].req("/budgets")).status).toBe(200);
      expect((await as[role].req("/audit")).status).toBe(200);
      expect((await as[role].json("POST", "/api/budget-codes", {})).status).toBe(403);
    }
    expect((await as.STAFF.req("/audit")).status).toBe(403);
  });

  it("역할 변경·비활성화는 이미 로그인한 세션에도 즉시 적용된다", async () => {
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: "admin@ksa.local" } });
    const budget = (code: string) => ({
      code, name: "x", fiscalYear: 2026, fundSource: "GENERAL", annualLimit: 1000,
    });

    await sys.json("PATCH", `/api/users/${admin.id}`, { role: "STAFF" });
    expect((await as.ADMIN.json("POST", "/api/budget-codes", budget("A"))).status).toBe(403);

    await sys.json("PATCH", `/api/users/${admin.id}`, { role: "ADMIN", active: false });
    expect((await as.ADMIN.json("POST", "/api/budget-codes", budget("B"))).status).toBe(401);
    expect((await as.ADMIN.req("/budgets")).status).toBe(307);
    expect(await new Client().login("admin@ksa.local")).toBe(false);
  });
});
