-- Splitt on Supabase (project ref ipbtamlshumxoxonwwfx, us-east-1)
-- Run once in Supabase Dashboard -> SQL Editor. Mirrors
-- server/src/schema.ts exactly, plus foreign keys + indexes the
-- SQLite artifact DB could not enforce. Money = integer cents.
-- RLS is enabled with NO public policies: only the service role
-- (server-side) can read/write. Never expose the service key to a browser.

create table if not exists public.users (
  id bigint generated always as identity primary key,
  name text not null,
  username text not null default '',
  email text not null default '',
  one_time_code text not null default '',
  role text not null default 'member' check (role in ('admin','member','developer')),
  clerk_user_id text not null default '',
  color text not null default '#FF6B1A',
  avatar_blob_key text not null default '',
  aliases text not null default '',
  has_account smallint not null default 1,
  active smallint not null default 1,
  created_at timestamptz not null default now()
);
create unique index if not exists users_username_unique on public.users (lower(username)) where username <> '';
create unique index if not exists users_email_unique on public.users (lower(email)) where email <> '';
create unique index if not exists users_clerk_unique on public.users (clerk_user_id) where clerk_user_id <> '';

create table if not exists public.categories (
  id bigint generated always as identity primary key,
  name text not null,
  icon text not null default 'tag',
  color text not null default '#FF6B1A',
  aliases text not null default '',
  active smallint not null default 1
);

create table if not exists public.payment_methods (
  id bigint generated always as identity primary key,
  owner_id bigint references public.users(id),
  label text not null,
  last4 text not null default '',
  color text not null default '#16130F',
  style_icon text not null default '',
  aliases text not null default '',
  reconcilable smallint not null default 1,
  active smallint not null default 1,
  replaced_by_id bigint references public.payment_methods(id)
);

create table if not exists public.transactions (
  id bigint generated always as identity primary key,
  type text not null default 'expense' check (type in ('expense','income','transfer')),
  date text not null default '',
  merchant text not null default '',
  amount_cents bigint not null default 0,
  tax_cents bigint not null default 0,
  tip_cents bigint not null default 0,
  paid_by_id bigint references public.users(id),
  payment_method_id bigint references public.payment_methods(id),
  source text not null default 'manual' check (source in ('manual','ai','statement')),
  note text not null default '',
  created_by_id bigint references public.users(id),
  needs_review smallint not null default 0,
  duplicate_ok smallint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_transactions_date on public.transactions (date);

create table if not exists public.transaction_categories (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.transactions(id) on delete cascade,
  category_id bigint not null references public.categories(id),
  position int not null default 0,
  unique (transaction_id, category_id)
);
create index if not exists idx_txn_categories_transaction on public.transaction_categories (transaction_id);

create table if not exists public.attachments (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.transactions(id) on delete cascade,
  blob_key text not null,
  name text not null default '',
  mime_type text not null default '',
  is_default smallint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_attachments_transaction on public.attachments (transaction_id);

create table if not exists public.splits (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.transactions(id) on delete cascade,
  user_id bigint not null references public.users(id),
  amount_cents bigint not null default 0,
  unique (transaction_id, user_id)
);
create index if not exists idx_splits_transaction on public.splits (transaction_id);

create table if not exists public.items (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.transactions(id) on delete cascade,
  name text not null default '',
  quantity int not null default 1,
  unit_cents bigint not null default 0
);
create index if not exists idx_items_transaction on public.items (transaction_id);

create table if not exists public.item_assignments (
  id bigint generated always as identity primary key,
  item_id bigint not null references public.items(id) on delete cascade,
  user_id bigint not null references public.users(id),
  amount_cents bigint,
  unique (item_id, user_id)
);
create index if not exists idx_item_assignments_item on public.item_assignments (item_id);

create table if not exists public.api_keys (
  id bigint generated always as identity primary key,
  label text not null,
  provider text not null default 'splitt' check (provider in ('splitt','gemini')),
  prefix text not null,
  fingerprint text not null default '',
  created_at timestamptz not null default now(),
  revoked smallint not null default 0
);

create table if not exists public.logs (
  id bigint generated always as identity primary key,
  actor text not null default 'KP',
  action text not null,
  detail text not null default '',
  entity_type text not null default '',
  entity_id bigint,
  changes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_logs_created on public.logs (created_at);

create table if not exists public.user_preferences (
  user_id bigint primary key references public.users(id) on delete cascade,
  ledger_default text not null default '',
  row_icon text not null default 'attachment' check (row_icon in ('attachment','category'))
);

-- id stores the SHA-256 hash of the session id, never the raw id.
create table if not exists public.sessions (
  id text primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  device text not null default '',
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked smallint not null default 0
);
create index if not exists idx_sessions_user on public.sessions (user_id);

alter table public.users enable row level security;
alter table public.categories enable row level security;
alter table public.payment_methods enable row level security;
alter table public.transactions enable row level security;
alter table public.transaction_categories enable row level security;
alter table public.attachments enable row level security;
alter table public.splits enable row level security;
alter table public.items enable row level security;
alter table public.item_assignments enable row level security;
alter table public.api_keys enable row level security;
alter table public.logs enable row level security;
alter table public.user_preferences enable row level security;
alter table public.sessions enable row level security;

-- The one and only starting account: the admin.
insert into public.users (name, username, email, role, clerk_user_id, color, aliases)
values ('KP', 'kp', 'kbp232@gmail.com', 'admin',
        'user_3NcUyna11uoeB1nT5ZHqyuTXXrX', '#FF6B1A', 'Khilan')
on conflict do nothing;

-- Verify: expect users=1 (the admin), everything else 0.
select 'users' as tbl, count(*) from public.users
union all select 'categories', count(*) from public.categories
union all select 'payment_methods', count(*) from public.payment_methods
union all select 'transactions', count(*) from public.transactions
union all select 'splits', count(*) from public.splits
union all select 'items', count(*) from public.items
union all select 'logs', count(*) from public.logs
union all select 'sessions', count(*) from public.sessions;

-- Dec 18, 2026 additions (Gemini key storage + server-side sign-in).
alter table public.api_keys add column if not exists secret text not null default '';
create table if not exists public.sign_in_attempts (
  id text primary key,
  clerk_sign_in_id text not null default '',
  client_token text not null default '',
  factor text not null default 'first' check (factor in ('first','second')),
  session_token text not null default '',
  expires_at timestamptz not null
);
alter table public.sign_in_attempts enable row level security;

-- Passkey / Face ID device credentials: 30-day expiry from the
-- password/code sign-in that issued them; survives sign-out.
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

-- Developer role (Dec 18, 2026): never part of a transaction, sees all.
alter table public.users drop constraint if exists users_role_check;
alter table public.users add constraint users_role_check
  check (role in ('admin','member','developer'));

-- Fixed-window rate limits (security.ts): hashed bucket+subject keys.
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
