import { toolboxHeaders, toolboxUrl, verifyToolboxToken } from "@/lib/server/toolbox";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 客户端埋点：解析会话后转发百宝箱统一落库；失败静默
export async function POST(request: Request): Promise<Response> {
  const m = /(?:^|;\s*)tb_session=([^;]+)/.exec(request.headers.get("cookie") ?? "");
  const me = m ? await verifyToolboxToken(decodeURIComponent(m[1]!)) : null;
  const body = await request.json().catch(() => null);
  if (body && Array.isArray(body.events)) {
    await fetch(toolboxUrl("/api/internal/events"), { method: "POST", headers: toolboxHeaders(), body: JSON.stringify({ userId: me?.userId ?? null, events: body.events.slice(0, 50) }) }).catch(() => {});
  }
  return new Response(null, { status: 204 });
}
