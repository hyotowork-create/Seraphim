"use client";

import { signOut } from "next-auth/react";

export function LogoutButton() {
  return (
    <button
      type="button"
      onClick={() => signOut({ redirectTo: "/login" })}
      className="text-sm text-slate-500 underline hover:text-indigo-700"
    >
      로그아웃
    </button>
  );
}
