// Vercel runtime for Splitt actions: Postgres (Supabase) via
// DATABASE_URL, attachments in Supabase Storage, privileged work
// (Gemini / image sanitize / PDF text) runs in-process.
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Ctx } from "@hatch/space-sdk";
import * as schema from "./schema.js";
import { privilegedHandlers } from "./privileged.js";

let pool: pg.Pool | null = null;
function db() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set — connect the Supabase database in Vercel env vars.");
  }
  pool ??= new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes("localhost") ? undefined : { rejectUnauthorized: false },
    max: 3,
  });
  const raw: any = drizzle(pool, { schema });
  // Drizzle pg has no .batch (SQLite/libsql API); run sequentially.
  raw.batch = async (items: any[]) => {
    const out = [];
    for (const item of items) out.push(await item);
    return out;
  };
  return raw;
}

const BUCKET = process.env.SUPABASE_STORAGE_BUCKET ?? "splitt-attachments";
function storageBase() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return { url, key };
}
const blobs: Ctx["blobs"] = {
  async put(key, bytes, opts) {
    const s = storageBase();
    if (!s) throw new Error("Attachment storage is not configured (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).");
    const res = await fetch(`${s.url}/storage/v1/object/${BUCKET}/${encodeURIComponent(key)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${s.key}`, apikey: s.key,
        "Content-Type": opts.contentType, "x-upsert": "true",
      },
      body: Buffer.from(bytes),
    });
    if (!res.ok) throw new Error(`Attachment upload failed (${res.status})`);
  },
  async delete(key) {
    const s = storageBase();
    if (!s) return;
    await fetch(`${s.url}/storage/v1/object/${BUCKET}/${encodeURIComponent(key)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${s.key}`, apikey: s.key },
    }).catch(() => undefined);
  },
  async getUrl(key) {
    const s = storageBase();
    if (!s || !key) return "";
    const res = await fetch(`${s.url}/storage/v1/object/sign/${BUCKET}/${encodeURIComponent(key)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${s.key}`, apikey: s.key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expiresIn: 3600 }),
    }).catch(() => null);
    if (!res?.ok) return "";
    const data = (await res.json().catch(() => ({}))) as { signedURL?: string };
    return data.signedURL ? `${s.url}/storage/v1${data.signedURL}` : "";
  },
};

let schemaReady: Promise<void> | null = null;
/** Idempotent Dec 18 additions, applied once per cold start so a
 *  Supabase project that never ran them still signs in. */
export function ensureSchema(): Promise<void> {
  schemaReady ??= (async () => {
    db(); // creates pool / throws plain config error if unset
    await pool!.query(`
      alter table public.api_keys add column if not exists secret text not null default '';
      alter table public.users add column if not exists sort_order integer not null default 0;
      alter table public.users drop constraint if exists users_role_check;
      alter table public.users add constraint users_role_check
        check (role in ('admin','member','developer'));
      update public.users set sort_order = id where sort_order = 0;
      create table if not exists public.sign_in_attempts (
        id text primary key,
        clerk_sign_in_id text not null default '',
        client_token text not null default '',
        factor text not null default 'first' check (factor in ('first','second')),
        session_token text not null default '',
        expires_at timestamptz not null
      );
      alter table public.sign_in_attempts enable row level security;
      create table if not exists public.device_credentials (
        token_hash text primary key,
        user_id integer not null,
        credential_id text not null,
        public_key text not null,
        alg integer not null,
        device text not null default '',
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        last_used_at timestamptz,
        challenge_hash text not null default '',
        challenge_expires_at timestamptz,
        revoked integer not null default 0
      );
      alter table public.device_credentials enable row level security;
      create table if not exists public.rate_limits (
        key text primary key,
        window_start_ms bigint not null,
        count integer not null default 0
      );
      alter table public.rate_limits enable row level security;
      create table if not exists public.personal_tokens (
        id bigint generated always as identity primary key,
        user_id integer not null,
        label text not null default '',
        token_hash text not null,
        prefix text not null default '',
        scopes text not null default 'read write',
        created_at timestamptz not null default now(),
        last_used_at timestamptz,
        revoked integer not null default 0
      );
      alter table public.personal_tokens enable row level security;
    `);
  })().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export function makeCtx(): Ctx {
  let cached: any = null;
  return {
    db: () => (cached ??= db()),
    blobs,
    executePrivileged: async (contract: any, args: any) => {
      const handler = (privilegedHandlers as any)[contract?.name];
      if (!handler) throw new Error(`Unknown privileged work: ${contract?.name}`);
      return handler(args);
    },
    inference: {
      complete: async () => {
        throw new Error("Built-in reader unavailable — connect a Gemini key in Admin → API Keys.");
      },
    },
    invalidateQueries: () => undefined,
  };
}
