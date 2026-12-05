import { createHash } from "node:crypto";

const cache = new Map<string, { me: { userId: number; nickname: string } | null; at: number }>();

export function toolboxHeaders(): Record<string, string> {
  return { "content-type": "application/json", "x-app-code": process.env.TOOLBOX_APP_CODE ?? "fate", "x-app-secret": process.env.TOOLBOX_APP_SECRET ?? "" };
}

export function toolboxUrl(path: string): string {
  return `${process.env.TOOLBOX_INTERNAL_URL ?? "http://127.0.0.1:3000"}${path}`;
}

export async function verifyToolboxToken(token: string) {
  const key = createHash("sha256").update(token).digest("hex");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.me;
  const res = await fetch(toolboxUrl("/api/internal/auth/verify"), { method: "POST", headers: toolboxHeaders(), body: JSON.stringify({ sessionToken: token }), cache: "no-store" }).catch(() => null);
  const me = res?.ok ? ((await res.json()) as { userId: number; nickname: string }) : null;
  if (res && (res.ok || res.status === 401)) cache.set(key, { me, at: Date.now() });
  return me;
}

// 知命原有表结构的 session_id 为 CHAR(32)，用百宝箱用户 id 左补 0 生成，可逆
export function sessionIdForUser(userId: number): string {
  return String(userId).padStart(32, "0");
}

export function userIdFromSession(id: string): number {
  return Number(id);
}
