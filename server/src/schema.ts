// Splitt canonical schema. Money is always integer cents.
// One transaction row + its split rows + its item rows (+ item assignments).
// Flags (incomplete / no-split / duplicate / mismatch) are computed, never stored.
import { bigint, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
  // @handle shown in Admin (Edit User); unique, checked in saveUser.
  username: text("username").notNull().default(""),
  email: text("email").notNull().default(""),
  // Admin-generated backup sign-in code (482-910). Admin-only surface:
  // getState only sends it to admins, and it is never written to logs.
  oneTimeCode: text("one_time_code").notNull().default(""),
  // admin/member take part in transactions; developer never does
  // and sees every transaction (visibility rule, security.ts).
  role: text("role", { enum: ["admin", "member", "developer"] }).notNull().default("member"),
  // Clerk user id (sub) once linked; "" = not linked yet. Sign-in is
  // Clerk password/Gmail; the one-time code is backup + first link.
  clerkUserId: text("clerk_user_id").notNull().default(""),
  color: text("color").notNull().default("#FF6B1A"),
  // Uploaded profile image (blob key, "" = initials avatar).
  avatarBlobKey: text("avatar_blob_key").notNull().default(""),
  aliases: text("aliases").notNull().default(""), // comma-separated, for intake matching
  // A person can be in splits without having an account / app access.
  hasAccount: integer("has_account").notNull().default(1),
  active: integer("active").notNull().default(1),
  // Admin People drag order; ties break by id.
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
});

export const categories = pgTable("categories", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  name: text("name").notNull(),
  icon: text("icon").notNull().default("tag"),
  color: text("color").notNull().default("#FF6B1A"),
  aliases: text("aliases").notNull().default(""),
  // Deactivated categories leave pickers/intake matching; history stays.
  active: integer("active").notNull().default(1),
});

export const paymentMethods = pgTable("payment_methods", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  ownerId: integer("owner_id"),
  label: text("label").notNull(),
  last4: text("last4").notNull().default(""),
  color: text("color").notNull().default("#16130F"),
  // Card-face style: watermark icon key from the Style picker
  // (plane / gem / landmark / banknote / flame / zap / cart / home),
  // "" = plain rich colour with no watermark.
  styleIcon: text("style_icon").notNull().default(""),
  aliases: text("aliases").notNull().default(""),
  // Whether statement lines can be reconciled against this method
  // (cards/bank yes, cash no) — replaces the old "type" question in forms.
  reconcilable: integer("reconcilable").notNull().default(1),
  active: integer("active").notNull().default(1),
  replacedById: integer("replaced_by_id"),
});

export const transactions = pgTable("transactions", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  type: text("type", { enum: ["expense", "income", "transfer"] }).notNull().default("expense"),
  date: text("date").notNull().default(""), // YYYY-MM-DD, blank = not yet known
  merchant: text("merchant").notNull().default(""),
  amountCents: integer("amount_cents").notNull().default(0),
  taxCents: integer("tax_cents").notNull().default(0),
  tipCents: integer("tip_cents").notNull().default(0),
  paidById: integer("paid_by_id"),
  paymentMethodId: integer("payment_method_id"),
  source: text("source", { enum: ["manual", "ai", "statement"] }).notNull().default("manual"),
  note: text("note").notNull().default(""),
  createdById: integer("created_by_id"),
  needsReview: integer("needs_review").notNull().default(0),
  duplicateOk: integer("duplicate_ok").notNull().default(0), // user chose "keep both"
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
});

// Ordered categories per transaction; position 0 is the primary (the only
// one shown in rows and used for category grouping). This table is the
// one source — there is no mirrored category column on transactions.
export const transactionCategories = pgTable("transaction_categories", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  transactionId: integer("transaction_id").notNull(),
  categoryId: integer("category_id").notNull(),
  position: integer("position").notNull().default(0),
});

export const attachments = pgTable("attachments", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  transactionId: integer("transaction_id").notNull(),
  blobKey: text("blob_key").notNull(),
  name: text("name").notNull().default(""),
  mimeType: text("mime_type").notNull().default(""),
  // The transaction's default image: shown as its icon/preview.
  // At most one per transaction (enforced in setDefaultAttachment).
  isDefault: integer("is_default").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
});

export const splits = pgTable("splits", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  transactionId: integer("transaction_id").notNull(),
  userId: integer("user_id").notNull(),
  amountCents: integer("amount_cents").notNull().default(0),
});

export const items = pgTable("items", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  transactionId: integer("transaction_id").notNull(),
  name: text("name").notNull().default(""),
  quantity: integer("quantity").notNull().default(1),
  unitCents: integer("unit_cents").notNull().default(0),
});

export const itemAssignments = pgTable("item_assignments", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  itemId: integer("item_id").notNull(),
  userId: integer("user_id").notNull(),
  // Per-item split: null = equal share of the item; a value = this
  // person's custom amount for the item (custom amounts on one item
  // must sum to the item total — enforced before persist).
  amountCents: integer("amount_cents"),
});

export const apiKeys = pgTable("api_keys", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  label: text("label").notNull(),
  // "splitt" = generated here (shown once, only prefix kept).
  // "gemini" = pasted in Admin → API Keys and stored server-side:
  // the latest active Gemini row IS the key extraction runs on
  // (the artifact cannot reach Muse secure storage — verified
  // Dec 18, 2026). The secret is never returned to the client or
  // written to logs; only the masked fingerprint is shown.
  provider: text("provider", { enum: ["splitt", "gemini"] }).notNull().default("splitt"),
  prefix: text("prefix").notNull(),
  fingerprint: text("fingerprint").notNull().default(""),
  secret: text("secret").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  revoked: integer("revoked").notNull().default(0),
});

export const logs = pgTable("logs", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  actor: text("actor").notNull().default("KP"),
  action: text("action").notNull(),
  detail: text("detail").notNull().default(""),
  entityType: text("entity_type").notNull().default(""),
  entityId: integer("entity_id"),
  // Field-level diff as JSON [{field, old, new}] for the log detail
  // Changes table; "" when the mutation has no meaningful diff.
  changes: text("changes").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
});

// Per-person saved Ledger view (filters/sort/grouping) — the "Make default"
// choice. Session-only view state never lands here.
export const userPreferences = pgTable("user_preferences", {
  userId: integer("user_id").primaryKey(),
  ledgerDefault: text("ledger_default").notNull().default(""),
  // Home row icon: the attachment image or the category icon.
  rowIcon: text("row_icon", { enum: ["attachment", "category"] })
    .notNull().default("attachment"),
});

// In-flight emailed-code sign-ins. Password/code sign-in runs
// server-side against Clerk's Frontend API (browser ClerkJS cannot
// load in the sandboxed desktop window); the Clerk client token —
// and, once verified, the session JWT awaiting a first-time link
// code — live here for 15 minutes, never in the browser. The row
// is deleted the moment sign-in completes.
export const signInAttempts = pgTable("sign_in_attempts", {
  id: text("id").primaryKey(), // random handle the client holds
  clerkSignInId: text("clerk_sign_in_id").notNull().default(""),
  clientToken: text("client_token").notNull().default(""),
  factor: text("factor", { enum: ["first", "second"] })
    .notNull().default("first"),
  sessionToken: text("session_token").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
});

// Signed-in sessions (Admin → Sessions). A row is created by the
// email/username + one-time-code sign-in; ending a session (sign-out,
// admin kill, expiry) deletes the row — only active sessions remain,
// and a killed device is signed out on its next load.
export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  device: text("device").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  // 90 days from sign-in, pushed forward on use (sliding renewal).
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }),
  revoked: integer("revoked").notNull().default(0),
});

// Passkey device credentials (deviceCredential.ts).
// Issued only after a password or emailed-code sign-in, tied to
// the WebAuthn credential's public key, expiring 30 days later
// (passkey sign-in does not extend it). Survives sign-out; the
// raw device token is never stored, only its SHA-256 hash.
export const deviceCredentials = pgTable("device_credentials", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").notNull(),
  credentialId: text("credential_id").notNull(),
  publicKey: text("public_key").notNull(),
  alg: integer("alg").notNull(),
  device: text("device").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  challengeHash: text("challenge_hash").notNull().default(""),
  challengeExpiresAt: timestamp("challenge_expires_at", { withTimezone: true, mode: "date" }),
  revoked: integer("revoked").notNull().default(0),
});

// Fixed-window rate limits (security.ts): one row per hashed
// bucket+subject, window anchored at the first attempt.
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(), // SHA-256 of bucket + subject
  windowStartMs: bigint("window_start_ms", { mode: "number" }).notNull(),
  count: integer("count").notNull().default(0),
});

// Bookkeeper personal access tokens: one per account holder's own
// AI assistant. Raw token shown once at creation; only its SHA-256
// hash is stored. Scopes are space-separated ("read write").
export const personalTokens = pgTable("personal_tokens", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  userId: integer("user_id").notNull(),
  label: text("label").notNull().default(""),
  tokenHash: text("token_hash").notNull(),
  prefix: text("prefix").notNull().default(""),
  scopes: text("scopes").notNull().default("read write"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().$defaultFn(() => new Date()),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  revoked: integer("revoked").notNull().default(0),
});
