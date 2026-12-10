import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { RowDataPacket } from "mysql2/promise";
import { database } from "@/lib/server/db";
import { createReport, feedback, lockedReport, mutateReport, snapshot, transaction, writeReport } from "@/lib/server/reports";
import { claimReportTask, executeReportTask } from "@/lib/server/report-worker";
import { finishCall, startCall } from "@/lib/server/call-ledger";
import { sessionIdForUser } from "@/lib/server/toolbox";
import { startFakeToolbox } from "./helpers/fake-toolbox";
import { GET as imageRoute } from "@/app/api/reports/[id]/image/route";
import { GET as metricsRoute } from "@/app/api/admin/metrics/route";
import { GET as statsRoute } from "@/app/api/admin/stats/route";
import { GET as logsRoute } from "@/app/api/admin/logs/route";
import { requestVisitor } from "@/lib/server/visitor";
import type { ReportInput } from "@/lib/shared/report";
const enabled = process.env.RUN_REPORT_DB_TESTS === "1";
const session = sessionIdForUser(42);
let cacheDir: string | undefined;
let stopToolbox: () => Promise<void>;
const input: ReportInput = { requestId: randomUUID(), calendar: "lunar", birthDate: { year: 1999, month: 11, day: 15, isLeapMonth: false }, birthTime: { precision: "shichen", value: null, shichen: "si" }, genderForCalculation: "male", birthPlace: { cityId: null, timeZone: "Asia/Shanghai", offsetChoice: null }, focus: "general", question: "", mbti: null, nickname: "测试", cardNickname: false };
beforeAll(async () => {
  if (!enabled) return;
  cacheDir = mkdtempSync(join(tmpdir(), "fate-mbti-test-"));
  // Hardcoded local sandbox, never .env.local or a production database.
  for (const [key, value] of Object.entries({ MYSQL_HOST: "127.0.0.1", MYSQL_PORT: "33379", MYSQL_DATABASE: "fate_integration_test", MYSQL_USER: "root", MYSQL_PASSWORD: "local-test-only", DAILY_MODEL_BUDGET_CNY: "50", IMAGE_PRICE_CNY: "0.25", IMAGE_PRICE_VERSION: "test-only", ADMIN_API_TOKEN: "local-test-admin-token-".repeat(2), MBTI_CACHE_DIR: ".data/test-mbti" })) vi.stubEnv(key, value);
  stopToolbox = await startFakeToolbox();
  await database().query("UPDATE fate_reading_history SET next_run_at=NULL").catch(() => {});
  // 清掉上次运行残留：同 session+同内容的 running 报告会被幂等去重命中，污染本轮断言
  await database().query("DELETE FROM fate_reading_history").catch(() => {});
  await database().query("DELETE FROM fate_operation_log").catch(() => {});
  for (const sql of readFileSync("db/schema.sql", "utf8").split(";").filter((part) => part.trim())) await database().query(sql);
  vi.stubEnv("MBTI_CACHE_DIR", cacheDir);
});
afterAll(async () => { if (enabled) await database().end(); if (stopToolbox) await stopToolbox(); if (cacheDir) rmSync(cacheDir, { recursive: true }); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it.skipIf(!enabled)("real MySQL: idempotency, ownership, independent completion, billing, portrait versions, followups, metrics", async () => {
  const visitor = requestVisitor(new Request("http://localhost", { headers: { "user-agent": "Mozilla/5.0 (Linux; Android 14; TestPhone) Mobile MicroMessenger/8.0" } }), { screenWidth: 390 });
  const id = await createReport(input, session, "127.0.0.9", visitor);
  const ids = await Promise.all([createReport(input, session, "127.0.0.9"), createReport({ ...input, requestId: randomUUID() }, session, "127.0.0.9")]);
  expect(ids).toEqual([id, id]);
  await expect(createReport({ ...input, nickname: "different" }, session, "127.0.0.9")).rejects.toThrow();
  await expect(snapshot(id, "b".repeat(32))).rejects.toThrow();
  let current = await snapshot(id, session);
  const year = current.chart.annuals.currentYear + 1;
  expect(current.tasks[`annual_${year}`]?.status).toBe("idle");
  const first = await claimReportTask();
  expect(first?.key).toBe("identity");
  const p = (text: string, ref = "natal.day_master") => ({ text, basisRefs: [ref] });
  const payload = { schemaVersion: "reading-part.v1", personality: { status: "generated", summary: p("做事先稳住局面，也愿意为重要的事情持续投入。你看重责任与边界，遇到变化时先整理手头可用的资源，再决定下一步如何推进。"), strengths: [p("愿意把复杂任务分成具体步骤，再用稳定的节奏逐项完成。"), p("相处时重视承诺和分寸，也愿意把自己的观察清楚地说出来。")], blindSpots: [p("忙碌时容易把责任都揽在自己身上，记得提前明确分工和休息时间。")], relationshipAdvice: p("与伙伴交流时，先说清自己的期待和时间安排，再听听对方真正需要什么。共同商量可执行的边界，减少无声的猜测。"), cardSentence: p("山岳守衡，稳中自有天地。", "persona.title") }, zodiacNote: p("工作学习：面对新的任务或学习方向，先整理需要的信息，再选择一个能完成的小目标，让探索变成看得见的成果。\n人际关系：与伙伴聊到不同意见时，试着先问清对方的想法，坦率表达自己的边界，把沟通放到共同的问题上。\n日常生活：如果想尝试新的路线或活动，可以先留出明确的时间和预算，让新鲜感成为生活的小变化。", "zodiac.sign"), mbtiNote: null };
  // 只 mock 上游 AI 流；登录校验仍走假百宝箱 HTTP 服务
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => String(url).includes("/api/internal/auth/verify") ? realFetch(url as string, init) : new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(payload) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 200, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 100 } }) + '\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } })));
  await executeReportTask(first!, new AbortController());
  current = await snapshot(id, session);
  expect(current.tasks.identity?.status, current.tasks.identity?.error).toBe("completed");
  expect(current.reading.personality.summary?.text).toBe(payload.personality.summary.text);
  expect(current.tasks.fortune_current?.status).toBe("queued");
  const request = { requestId: randomUUID(), action: "year" as const, year };
  await Promise.all([mutateReport(id, session, request), mutateReport(id, session, request)]);
  await mutateReport(id, session, { ...request, requestId: randomUUID() });
  expect((await snapshot(id, session)).tasks[`annual_${year}`]?.version).toBe(2);
  await expect(mutateReport(id, session, { ...request, year: year - 1 })).rejects.toThrow();
  await expect(mutateReport(id, session, { requestId: randomUUID(), action: "year", year: 1800 })).rejects.toThrow();
  await transaction(async (c) => { const row = await lockedReport(c, id); row.task_state.tasks.fortune_current!.status = "running"; await writeReport(c, row); });
  const ticket = await startCall(id, "fortune_current", 1, "text", 1000);
  await finishCall(ticket);
  const [calls] = await database().query<RowDataPacket[]>("SELECT * FROM fate_operation_log WHERE call_id=?", [ticket.id]);
  expect(calls[0]?.estimated_cost_cny).toBeNull();
  expect(calls[0]?.outcome).toBe("unknown");
  vi.stubEnv("DAILY_MODEL_BUDGET_CNY", "0.01");
  await expect(startCall(id, "fortune_current", 1, "text", 1000)).rejects.toThrow("今日生成额度");
  vi.stubEnv("DAILY_MODEL_BUDGET_CNY", "50");
  // A stale completion must not overwrite a cancelled task.
  await mutateReport(id, session, { requestId: randomUUID(), action: "cancel", task: "fortune_current" });
  await expect(startCall(id, "fortune_current", 1, "text", 1000)).rejects.toThrow("任务已取消");
  await transaction(async (c) => { const row = await lockedReport(c, id); row.task_state.tasks.portrait!.status = "running"; await writeReport(c, row); });
  const imageCall = await startCall(id, "portrait", 1, "image", 0);
  await finishCall(imageCall, undefined, true);
  const [imageCost] = await database().query<RowDataPacket[]>("SELECT estimated_cost_cny FROM fate_operation_log WHERE call_id=?", [imageCall.id]);
  expect(Number(imageCost[0]?.estimated_cost_cny)).toBe(0.25);
  const cookie = "tb_session=good";
  expect((await imageRoute(new Request("http://localhost", { headers: { cookie } }), { params: Promise.resolve({ id }) })).status).toBe(404);
  await transaction(async (c) => { const row = await lockedReport(c, id); row.task_state.tasks.portrait!.status = "completed"; row.task_state.imageVersion = 1; row.task_state.replacements = 3; await writeReport(c, row); });
  await expect(mutateReport(id, session, { requestId: randomUUID(), action: "portrait" })).rejects.toThrow("最多更换三张");
  for (let n = 0; n < 3; n++) await mutateReport(id, session, { requestId: randomUUID(), action: "followup", question: "问题" + n });
  await expect(mutateReport(id, session, { requestId: randomUUID(), action: "followup", question: "第四问" })).rejects.toThrow("最多追问三次");
  await feedback(id, session, "identity", "有帮助"); await feedback(id, session, "identity", "太笼统");
  const [feedbackRows] = await database().query<RowDataPacket[]>("SELECT * FROM fate_operation_log WHERE history_id=? AND event='feedback'", [id]);
  expect(feedbackRows).toHaveLength(1);
  const metrics = await metricsRoute(new Request("http://localhost/api/admin/metrics?reportId=" + id, { headers: { authorization: "Bearer " + process.env.ADMIN_API_TOKEN } }));
  expect(metrics.status).toBe(200);
  const body = await metrics.json();
  expect(body.costs.some((c: { unknownCosts: string }) => Number(c.unknownCosts) > 0)).toBe(true);
  const headers = { authorization: "Bearer " + process.env.ADMIN_API_TOKEN };
  const stats = await statsRoute(new Request("http://localhost/api/admin/stats", { headers }));
  expect(stats.status).toBe(200);
  expect((await stats.json()).audience.model.some((item: { name: string }) => item.name === "TestPhone")).toBe(true);
  const logs = await logsRoute(new Request("http://localhost/api/admin/logs?historyId=" + id + "&device=mobile", { headers }));
  expect(logs.status).toBe(200);
  expect((await logs.json()).items[0].metadata_json.visitor.screenWidth).toBe(390);
  // Simulate an expired lease; recovery must not silently resend a paid request.
  await mutateReport(id, session, { requestId: randomUUID(), action: "cancel" });
  await transaction(async (c) => { const row = await lockedReport(c, id); row.task_state.tasks.identity!.status = "running"; row.task_state.tasks.identity!.leaseUntil = Date.now() - 1; await writeReport(c, row); });
  await claimReportTask();
  expect((await snapshot(id, session)).tasks.identity?.status).toBe("interrupted");
  await executeReportTask(first!, new AbortController());
  expect((await snapshot(id, session)).tasks.identity?.status).toBe("interrupted");
}, 20000);

it.skipIf(!enabled)("MBTI concurrent requests share one paid call and persist only generic data", async () => {
  const ids = await Promise.all([0, 1].map((n) => createReport({ ...input, requestId: randomUUID(), mbti: "INTJ", nickname: "缓存测试" + n }, randomUUID().replaceAll("-", ""), "127.0.0.10")));
  const jobs = await Promise.all(ids.map((id) => transaction(async (c) => {
    const row = await lockedReport(c, id); row.task_state.tasks.mbti!.status = "running"; row.task_state.tasks.mbti!.attempt = 1;
    await writeReport(c, row); return { row, key: "mbti", version: 1 };
  })));
  const text = "习惯先整理信息和目标，再逐步形成自己的计划，也需要留出听取不同意见的空间。";
  const profile = { type: "INTJ", overview: text, strengths: text, blindSpots: text, communication: text, growth: text };
  const upstream = vi.fn(async () => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: JSON.stringify(profile) }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 100 } }) + '\n\ndata: [DONE]\n\n'));
  vi.stubGlobal("fetch", upstream);
  await Promise.all(jobs.map((job) => executeReportTask(job, new AbortController())));
  expect(upstream).toHaveBeenCalledTimes(1);
  for (const job of jobs) expect((await snapshot(job.row.id, job.row.session_id)).reading.mbtiProfile).toEqual(profile);
  const saved = readFileSync(join(cacheDir!, "INTJ.json"), "utf8");
  expect(JSON.parse(saved).profile).toEqual(profile);
  expect(saved).not.toContain("缓存测试");
  expect(saved).not.toContain("1999");
}, 20000);

it.skipIf(!enabled)("failed upstream releases concurrency while retaining unknown cost reservation", async () => {
  const sid = randomUUID().replaceAll("-", "");
  const id = await createReport({ ...input, requestId: randomUUID() }, sid, "127.0.0.11");
  const job = await transaction(async (c) => {
    const row = await lockedReport(c, id); row.task_state.tasks.identity!.status = "running";
    await writeReport(c, row); return { row, key: "identity", version: 1 };
  });
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("upstream unavailable"); }));
  await executeReportTask(job, new AbortController());
  const [calls] = await database().query<RowDataPacket[]>("SELECT outcome,estimated_cost_cny,metadata_json FROM fate_operation_log WHERE history_id=? AND call_id IS NOT NULL", [id]);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.outcome).toBe("unknown");
  expect(calls[0]?.estimated_cost_cny).toBeNull();
  expect(Number(calls[0]?.metadata_json.reservedCny)).toBeGreaterThan(0);
  expect((await snapshot(id, sid)).tasks.identity?.status).toBe("failed");
}, 20000);

it.skipIf(!enabled)("daily metrics include legacy usage, completion, timings and audience report counts", async () => {
  const id = randomUUID(); const sid = randomUUID().replaceAll("-", "");
  try {
    await database().execute("INSERT INTO fate_reading_history (id,session_id,status,input_json,chart_json,image_data,created_at) VALUES (?,?,'complete','{}','{}',?, '2000-01-02 12:00:00')", [id,sid,Buffer.from([1])]);
    for (const [event,outcome,duration] of [["chart","success",100],["page_view","success",100],["reading","success",15000],["portrait","success",5000]] as const)
      await database().execute("INSERT INTO fate_operation_log (session_id,history_id,event,outcome,duration_ms,created_at) VALUES (?,?,?,?,?,'2000-01-02 12:00:00')", [sid,id,event,outcome,duration]);
    await database().execute("INSERT INTO fate_operation_log (session_id,history_id,event,outcome,model,prompt_tokens,completion_tokens,estimated_cost_cny,created_at) VALUES (?,?,'model_call','reported','legacy-model',100,200,0.1,'2000-01-02 12:00:00')", [sid,id]);
    const headers = { authorization: "Bearer " + process.env.ADMIN_API_TOKEN };
    const usage = await (await metricsRoute(new Request("http://localhost/api/admin/metrics?date=2000-01-02", { headers }))).json();
    expect(usage.total).toMatchObject({ calls:1, reports:1, completedReports:1, completionRate:1, estimatedCny:0.1 });
    expect(usage.costs[0]).toMatchObject({ model:"legacy-model",kind:"text",calls:1,legacyCalls:"1",promptTokens:"100",completionTokens:"200" });
    expect(usage.timing).toEqual(expect.arrayContaining([expect.objectContaining({metric:"reading_request",p50Ms:15000}),expect.objectContaining({metric:"image",p50Ms:5000})]));
    expect(usage.legacyPortraits).toEqual([{outcome:"success",count:1}]);
    const stats = await (await statsRoute(new Request("http://localhost/api/admin/stats?date=2000-01-02", { headers }))).json();
    expect(stats.audience.device[0]).toMatchObject({ name:"unknown",visits:"1",reports:1 });
  } finally {
    await database().execute("DELETE FROM fate_operation_log WHERE history_id=?", [id]);
    await database().execute("DELETE FROM fate_reading_history WHERE id=?", [id]);
  }
}, 20000);
