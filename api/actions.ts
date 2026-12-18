// POST /api/actions/<name> — dispatch to server/src/actions.ts.
// One Vercel Function for every action; vercel.json rewrites
// /api/actions/:name here with ?name=.
import { Actions as actions } from "../server/src/actions.js";
import { makeCtx } from "../server/src/runtime.js";

export const config = { maxDuration: 120 };

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const name = String(req.query?.name ?? "");
  const action = (actions as Record<string, any>)[name];
  if (!action) return res.status(404).json({ error: `Unknown action: ${name}` });
  try {
    const args = action.request.parse(req.body ?? {});
    const result = await action.handler(makeCtx(), args);
    return res.status(200).json(action.response.parse(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Something went wrong";
    return res.status(400).json({ error: message });
  }
}
