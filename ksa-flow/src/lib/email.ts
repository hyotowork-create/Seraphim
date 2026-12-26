/** 대소문자만 다른 중복 계정을 막기 위해 저장·로그인 시 동일하게 정규화한다. */
export const normalizeEmail = (email: string): string => email.trim().toLowerCase();
