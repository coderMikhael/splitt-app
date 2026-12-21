// POST /api/mcp — MCP-compatible bookkeeper endpoint (JSON-RPC 2.0,
// streamable HTTP, stateless). Every request needs the account
// holder's personal token: Authorization: Bearer splitt_pat_…
// No token / invalid token = 401, tools never listed unauthenticated.
import { ensureSchema, makeCtx } from "../server/src/runtime.js";
import {
  BOOKKEEPER_TOOLS, callBookkeeperTool, resolveBookkeeperActor,
} from "../server/src/bookkeeper.js";

export const config = { maxDuration: 120 };

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const auth = String(req.headers?.authorization ?? "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const body = req.body ?? {};
  const id = body.id ?? null;
  const reply = (result: unknown) =>
    res.status(200).json({ jsonrpc: "2.0", id, result });
  const rpcError = (code: number, message: string) =>
    res.status(200).json({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    await ensureSchema();
    const ctx = makeCtx();
    const actor = token ? await resolveBookkeeperActor(ctx, token) : null;
    if (!actor) {
      res.setHeader?.("WWW-Authenticate", "Bearer");
      res.setHeader?.("Cache-Control", "no-store");
      return res.status(401).json({
        jsonrpc: "2.0", id,
        error: { code: -32001, message: "Valid bookkeeper token required." },
      });
    }
    switch (body.method) {
      case "initialize":
        return reply({
          protocolVersion: body.params?.protocolVersion ?? "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "splitt-bookkeeper", version: "1.0.0" },
        });
      case "notifications/initialized":
      case "notifications/cancelled":
        return res.status(202).end();
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: BOOKKEEPER_TOOLS });
      case "tools/call": {
        const name = String(body.params?.name ?? "");
        const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
        const result = await callBookkeeperTool(ctx, actor, name, args);
        return reply({
          content: [{ type: "text", text: result.text }],
          isError: result.isError ?? false,
        });
      }
      default:
        return rpcError(-32601, `Unknown method: ${String(body.method ?? "")}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    console.error("mcp error:", message.slice(0, 300));
    const plain = message && message.length <= 240
      && !/insert into|failed query|params:|postgres|DATABASE_URL|splitt_pat_/i.test(message)
      ? message : "Something went wrong — try again.";
    return reply({
      content: [{ type: "text", text: plain }],
      isError: true,
    });
  }
}
