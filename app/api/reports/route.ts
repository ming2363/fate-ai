import { visitorSchema } from "@/lib/shared/visitor";
import { requestVisitor } from "@/lib/server/visitor";
import { reportInputSchema } from "@/lib/shared/report";
import { createReport, snapshot } from "@/lib/server/reports";
import { requireSession } from "@/lib/server/report-session";
import { assertSameOrigin, clientAddress, consumeRateLimit } from "@/lib/server/guard";
import { errorResponse, jsonResponse, readJson } from "@/lib/server/http";
import { database } from "@/lib/server/db";
import type { RowDataPacket } from "mysql2";
export const runtime = "nodejs";
export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireSession(request);
    const limit = Math.min(50, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 20));
    const [rows] = await database().query<RowDataPacket[]>("SELECT id, status, title, created_at FROM fate_reading_history WHERE session_id=? ORDER BY created_at DESC, id DESC LIMIT ?", [session, limit]);
    return jsonResponse({ items: rows });
  } catch (error) { return errorResponse(error); }
}
export async function POST(request: Request): Promise<Response> {
  try { assertSameOrigin(request); const session = await requireSession(request); consumeRateLimit(`report:${session}`, Date.now(), 20); const { visitor, ...input } = reportInputSchema.extend({ visitor: visitorSchema.optional() }).parse(await readJson(request)); const id = await createReport(input, session, clientAddress(request), requestVisitor(request, visitor)); return jsonResponse(await snapshot(id, session), 202); }
  catch (error) { return errorResponse(error); }
}
