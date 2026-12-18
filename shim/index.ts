// Portable stand-in for the Muse space SDK surface Splitt uses.
// On Vercel there is no Muse runtime: actions are plain handlers
// dispatched by api/actions.ts, ctx is built in server/src/runtime.ts.
import { z } from "zod";
export { z };

export interface Ctx {
  db<T = unknown>(): any;
  blobs: {
    put(key: string, bytes: Uint8Array, opts: { contentType: string }): Promise<void>;
    delete(key: string): Promise<void>;
    getUrl(key: string): Promise<string>;
  };
  executePrivileged(contract: any, args: any): Promise<any>;
  inference: { complete(prompt: string, opts: any): Promise<any> };
  invalidateQueries(): void;
}

export interface ActionDef<Req extends z.ZodTypeAny = z.ZodTypeAny, Res extends z.ZodTypeAny = z.ZodTypeAny> {
  description?: string;
  request: Req;
  response: Res;
  privileged?: unknown[];
  handler(ctx: Ctx, args: z.infer<Req>): Promise<z.infer<Res>>;
}
export type ActionsModule = Record<string, ActionDef<any, any>>;
export const defineAction = <Req extends z.ZodTypeAny, Res extends z.ZodTypeAny>(
  def: ActionDef<Req, Res>,
): ActionDef<Req, Res> => def;

export const definePrivilegedContracts = <T extends Record<string, any>>(contracts: T): T =>
  Object.fromEntries(Object.entries(contracts).map(([name, c]) => [name, { ...c, name }])) as T;
export const definePrivilegedHandlers = (_contracts: any, handlers: any) => handlers;
