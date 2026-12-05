import http from "node:http";
import type { AddressInfo } from "node:net";

// 假百宝箱：只接受 tb_session=good，返回用户 42；返回关闭函数
export async function startFakeToolbox(): Promise<() => Promise<void>> {
  const server = http.createServer(async (req, res) => {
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
  return () => new Promise<void>((r) => server.close(() => r()));
}
