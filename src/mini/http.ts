import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { appendBounded } from "./log.ts";
import { authorized, type mini } from "./relay.ts";
import { dailyDefinitions } from "./schema.ts";

export function relayServer(
  local: boolean,
  key: string,
  relay: ReturnType<typeof mini>,
  file: string,
) {
  return createServer(async (req, res) => {
    const at = Date.now();
    const start = performance.now();
    const authenticated = authorized(local, req.headers, key);
    let tool: string | null = null;
    // The response emits close both after a normal finish and on an early disconnect.
    res.once("close", () => {
      try {
        appendBounded(file, {
          id: randomBytes(6).toString("hex"),
          at,
          local,
          authenticated,
          tool,
          status: res.headersSent ? res.statusCode : null,
          outcome: res.writableFinished ? "finish" : "close",
          durationMs: Math.round(performance.now() - start),
        });
      } catch {
        console.error("HTTP log failed");
      }
    });
    let id = null;
    try {
      if (req.method !== "POST" || !authenticated) {
        res.writeHead(401).end();
        return;
      }
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 131072) throw Error();
      }
      const data = JSON.parse(body);
      if (local) {
        if (req.url !== "/send") throw Error();
        res.end(JSON.stringify(await relay.send(data)));
        return;
      }
      if (req.url !== "/mcp" || data.jsonrpc !== "2.0") throw Error();
      if (data.method === "tools/call")
        tool = dailyDefinitions.find(({ name }) => name === data.params?.name)?.name ?? null;
      if (data.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      id = data.id;
      if (typeof id !== "number" && typeof id !== "string") throw Error();
      if (data.params) delete data.params._meta;
      const result = await relay.call(data.method, data.params);
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch {
      res
        .writeHead(local ? 400 : 200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "rejected" } }));
    }
  });
}
