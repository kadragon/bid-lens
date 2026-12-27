import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Env } from "../types";

type AdminContext = Context<{ Bindings: Env }>;

const SESSION_COOKIE = "admin_auth";
const COOKIE_OPTS = {
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "Lax",
  maxAge: 86400, // 24h
} as const;

// 같은 isolate 내 재사용 — 비밀번호 변경 시 자동 무효 (키가 다르면 캐시 미스)
let _fpCache: string | undefined;
let _fpCacheKey: string | undefined;

/** 비밀번호의 SHA-256 핑거프린트 (44자 고정 base64) — 세션 쿠키 값이자 비밀번호 비교 단위. */
async function passwordFingerprint(password: string): Promise<string> {
  if (_fpCache !== undefined && _fpCacheKey === password) return _fpCache;
  const data = new TextEncoder().encode(`bid-lens:admin:${password}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const result = btoa(String.fromCharCode(...new Uint8Array(hash)));
  _fpCache = result;
  _fpCacheKey = password;
  return result;
}

/**
 * XOR 상수 시간 비교 — 동일 길이 입력(44자 핑거프린트)에서 완전 상수 시간.
 * 길이 다른 입력도 안전: length XOR 가 diff 에 누적되어 false 반환.
 */
function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  const aPad = new Uint8Array(maxLen);
  const bPad = new Uint8Array(maxLen);
  aPad.set(aBytes);
  bPad.set(bBytes);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) diff |= (aPad[i] ?? 0) ^ (bPad[i] ?? 0);
  return diff === 0;
}

function decodeBasicText(raw: string): string {
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // Older clients sent one byte per character. Prefer UTF-8 whenever it is valid.
    return raw;
  }
}

/**
 * True when a Basic Authorization header names the admin user and matches ADMIN_PASSWORD.
 * Malformed credentials are false, not an error. Always false while the password is unset.
 */
export async function isAdminLogin(env: Env, authorization: string): Promise<boolean> {
  if (!env.ADMIN_PASSWORD || !authorization.startsWith("Basic ")) return false;
  try {
    const decoded = decodeBasicText(atob(authorization.slice(6)));
    const colon = decoded.indexOf(":");
    if (colon === -1) return false;
    const inputFp = await passwordFingerprint(decoded.slice(colon + 1));
    const passwordOk = timingSafeEqual(inputFp, await passwordFingerprint(env.ADMIN_PASSWORD));
    // username 은 공개 정보 — 타이밍 안전 불필요. 패스워드만 핑거프린트 비교.
    return passwordOk && decoded.slice(0, colon) === "admin";
  } catch {
    return false;
  }
}

/** True when the request carries a session cookie for the current password. No DB query. */
export async function hasAdminSession(c: AdminContext): Promise<boolean> {
  if (!c.env.ADMIN_PASSWORD) return false;
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie) return false;
  return timingSafeEqual(cookie, await passwordFingerprint(c.env.ADMIN_PASSWORD));
}

/** Issue the session cookie, or extend it. Call only for an authenticated request. */
export async function startAdminSession(c: AdminContext): Promise<void> {
  setCookie(c, SESSION_COOKIE, await passwordFingerprint(c.env.ADMIN_PASSWORD), COOKIE_OPTS);
}
