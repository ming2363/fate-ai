import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireSession } from "@/lib/server/report-session";
import { sessionIdForUser, userIdFromSession } from "@/lib/server/toolbox";

let server: http.Server;
beforeEach(async () => {
  server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const ok = req.headers["x-app-code"] === "fate" && JSON.parse(raw).sessionToken === "good";
    res.statusCode = ok ? 200 : 401;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(ok ? { userId: 42, username: "zm", nickname: "张明", role: "user" } : { code: "UNAUTHORIZED" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.TOOLBOX_INTERNAL_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.TOOLBOX_APP_CODE = "fate";
  process.env.TOOLBOX_APP_SECRET = "s";
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("知命使用百宝箱会话", () => {
  it("会话 id 与用户 id 可互转", () => {
    expect(sessionIdForUser(42)).toBe("00000000000000000000000000000042");
    expect(userIdFromSession("00000000000000000000000000000042")).toBe(42);
  });

  it("有效百宝箱 Cookie 返回会话 id，无效 401", async () => {
    const id = await requireSession(new Request("http://x", { headers: { cookie: "tb_session=good" } }));
    expect(id).toBe(sessionIdForUser(42));
    await expect(requireSession(new Request("http://x", { headers: { cookie: "tb_session=bad" } }))).rejects.toMatchObject({ status: 401 });
    await expect(requireSession(new Request("http://x"))).rejects.toMatchObject({ status: 401 });
  });
});
