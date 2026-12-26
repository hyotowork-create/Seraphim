import { describe, it, expect } from "vitest";
import { safeCallbackPath } from "@/lib/callback";

describe("safeCallbackPath (open redirect 방지)", () => {
  it("내부 경로는 유지", () => {
    expect(safeCallbackPath("/budgets?x=1")).toBe("/budgets?x=1");
  });
  it.each([
    null,
    "",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "javascript:alert(1)",
  ])(
    "외부로 나가는 값 %j → /dashboard",
    (raw) => expect(safeCallbackPath(raw)).toBe("/dashboard"),
  );
});
