const BASE = "http://internal.invalid";

/** 로그인 후 이동 경로. 외부 사이트로 보내는 값(open redirect)은 버린다. */
export function safeCallbackPath(raw: string | null): string {
  const fallback = "/dashboard";
  if (!raw || !raw.startsWith("/")) return fallback;
  try {
    const url = new URL(raw, BASE);
    // 경로 정규화 뒤 "//host"가 되는 값("/.//host")도 외부 주소로 해석되므로 거부
    if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search;
  } catch {
    return fallback;
  }
}
