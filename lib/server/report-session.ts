import { HttpError } from "./errors";
import { sessionIdForUser, verifyToolboxToken } from "./toolbox";

function token(request: Request): string | null {
  const m = /(?:^|;\s*)tb_session=([^;]+)/.exec(request.headers.get("cookie") ?? "");
  return m ? decodeURIComponent(m[1]!) : null;
}

export async function sessionId(request: Request): Promise<string | null> {
  const t = token(request);
  const me = t ? await verifyToolboxToken(t) : null;
  return me ? sessionIdForUser(me.userId) : null;
}

export async function requireSession(request: Request): Promise<string> {
  const id = await sessionId(request);
  if (!id) throw new HttpError(401, "SESSION_REQUIRED", "请先登录百宝箱。", false);
  return id;
}

// 保留原接口：登录由百宝箱负责，这里只确认会话有效
export async function initializeSession(request: Request): Promise<{ id: string; cookie?: string }> {
  return { id: await requireSession(request) };
}
