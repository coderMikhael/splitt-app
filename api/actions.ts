// POST /api/actions/<name> — dispatch to server/src/actions.ts.
// One Vercel Function for every action; vercel.json rewrites
// /api/actions/:name here with ?name=.
import { Actions as actions } from "../server/src/actions.js";
import { ensureSchema, makeCtx } from "../server/src/runtime.js";

export const config = { maxDuration: 120 };

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const name = String(req.query?.name ?? "");
  const action = (actions as Record<string, any>)[name];
  if (!action) return res.status(404).json({ error: `Unknown action: ${name}` });
  try {
    await ensureSchema();
    const args = action.request.parse(req.body ?? {});
    const result = await action.handler(makeCtx(), args);
    return res.status(200).json(action.response.parse(result));
  } catch (error) {
    return res.status(400).json({ error: plainError(error) });
  }
}

/** Plain words only: raw DB/SQL/params/tokens never reach the UI. */
const RAW = /insert into|update \w+ set|delete from|select .* from|failed query|params:|relation .* does not exist|column .* does not exist|duplicate key|violates|constraint|postgres|pg_|ECONN|ENOTFOUND|fetch failed|eyJ[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]|AIza[A-Za-z0-9_-]+|\$\d+|DATABASE_URL|SUPABASE_|at .*\.(ts|js):\d+/i;
export function plainError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (!message || message.length > 240 || RAW.test(message)) {
    console.error("action error:", message.slice(0, 500));
    return "Something went wrong — try again.";
  }
  return message;
}
