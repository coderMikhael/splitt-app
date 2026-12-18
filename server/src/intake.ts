// Intake matching — turns raw extraction (names as heard/seen) into catalog
// IDs, or says plainly what it could not match.
//
// Rules, from the repo input-engine:
//  - The model only extracts; it never invents IDs. Names are matched here
//    against the live config catalog (people / categories / payment
//    methods), including each entry's configured aliases.
//  - Unknown matches are flagged as holds for the form, never guessed.
//  - Hold checks run on every extraction: missing fields, totals that
//    don't reconcile, low confidence. The user clears holds in the one
//    form; nothing is saved behind their back.
//
// The extraction shapes live ONLY here as zod schemas: the Gemini
// structured-output schema is generated from them (geminiSchema), the
// built-in reader validates against them, and the action responses
// reuse them — one shape, never three hand-copied versions.
import { z } from "@hatch/space-sdk";
import { fmtCents, uniqueIds } from "./money.js";

export interface CatalogUser { id: number; name: string; aliases: string; active: boolean }
export interface CatalogCategory { id: number; name: string; aliases: string }
export interface CatalogMethod {
  id: number; label: string; last4: string; aliases: string;
}
export interface Catalog {
  users: CatalogUser[];
  categories: CatalogCategory[];
  paymentMethods: CatalogMethod[];
}

/**
 * What the model made of the input, decided before any extraction:
 * a real transaction to fill the form with, or no transaction at
 * all — unreadable (too blurry/dark/cropped to make out) or
 * irrelevant (no expense/income/transfer in it). The last two get
 * a chat-style reply in `message` and NO form: opening a blank
 * form for a selfie or a blurry photo is never the right answer.
 * Partly readable input with some real detail is still
 * "transaction" (low confidence + holds cover the gaps).
 */
export const intakeOutcomeSchema = z.enum([
  "transaction", "unreadable", "irrelevant",
]);
export type IntakeOutcome = z.infer<typeof intakeOutcomeSchema>;

/** Raw extraction — names, exactly as the model heard them. */
export const extractionSchema = z.object({
  outcome: intakeOutcomeSchema.describe(
    "transaction only when the input shows or describes a real expense, income or transfer with at least some readable detail (merchant/source, amount or items); unreadable when it looks like a receipt/document but is too blurry, dark, cropped or low-resolution to make out the transaction; irrelevant when it contains no transaction at all (a person, scenery, a meme, general chat or a question)"),
  message: z.string().describe(
    "when outcome is unreadable or irrelevant: a friendly 1-2 sentence reply as in a regular chat — say what you see or why you cannot use it, and ask for a clearer receipt photo or a short description (amount, place, who was there); empty string when outcome is transaction"),
  type: z.enum(["expense", "income", "transfer"]),
  date: z.string().describe("YYYY-MM-DD, empty string if not stated"),
  merchant: z.string(),
  amountCents: z.number().int().min(0).describe("total in whole cents, 0 if unknown"),
  taxCents: z.number().int().min(0),
  tipCents: z.number().int().min(0),
  categoryName: z.string().describe("best-matching category name, empty if none fits"),
  paidByName: z.string().describe("person who paid/sent, exactly as stated, empty if not stated"),
  paymentMethodName: z.string().describe("card/bank/cash as stated incl. last digits if given, empty if not stated"),
  splitNames: z.array(z.string()).describe("people sharing this (or the transfer recipient), exactly as stated"),
  items: z.array(z.object({
    name: z.string(),
    quantity: z.number().int().min(1),
    unitCents: z.number().int().min(0),
    assignedNames: z.array(z.string()),
  })),
  note: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type RawExtraction = z.infer<typeof extractionSchema>;

/** Resolved draft — catalog IDs only, ready to fill the one form. */
export const resolvedDraftSchema = z.object({
  type: z.enum(["expense", "income", "transfer"]),
  date: z.string(),
  merchant: z.string(),
  amountCents: z.number(),
  taxCents: z.number(),
  tipCents: z.number(),
  categoryId: z.number().nullable(),
  paidById: z.number().nullable(),
  paymentMethodId: z.number().nullable(),
  splitUserIds: z.array(z.number()),
  items: z.array(z.object({
    name: z.string(), quantity: z.number(), unitCents: z.number(),
    assignments: z.array(z.object({
      userId: z.number(), amountCents: z.number().nullable(),
    })),
  })),
  note: z.string(),
});
export type ResolvedDraft = z.infer<typeof resolvedDraftSchema>;

/** One statement line — Gemini output, import input and UI row alike. */
export const statementLineSchema = z.object({
  date: z.string().max(10).describe("YYYY-MM-DD"),
  merchant: z.string().max(120),
  amountCents: z.number().int().describe(
    "signed whole cents: negative for money out (purchases, fees), positive for money in (payments, refunds, deposits)"),
});
export const statementLinesSchema = z.object({
  outcome: z.enum(["statement", "unreadable", "irrelevant"]).describe(
    "statement only when the file is a readable bank/card statement with transaction lines; unreadable when it looks like a statement but is too blurry, dark or cropped to read the lines; irrelevant when it is not a statement at all"),
  message: z.string().describe(
    "when outcome is unreadable or irrelevant: a friendly 1-2 sentence reply as in a regular chat — say what you see or why you cannot use it, and ask for a clearer statement photo/PDF or the CSV export; empty string when outcome is statement"),
  lines: z.array(statementLineSchema).max(500),
});

/**
 * Gemini structured-output schema (OpenAPI subset) generated from a
 * zod schema — types uppercased, constraints Gemini does not accept
 * dropped (zod re-validates the answer, so nothing is lost).
 */
export function geminiSchema(schema: z.ZodType): Record<string, unknown> {
  const convert = (node: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (typeof node.description === "string") out.description = node.description;
    if (Array.isArray(node.enum)) {
      out.type = "STRING";
      out.enum = node.enum;
      return out;
    }
    const type = String(node.type ?? "object").toUpperCase();
    out.type = type;
    if (type === "OBJECT") {
      const properties = (node.properties ?? {}) as Record<string, Record<string, unknown>>;
      out.properties = Object.fromEntries(
        Object.entries(properties).map(([key, value]) => [key, convert(value)]),
      );
      out.required = Object.keys(properties);
    }
    if (type === "ARRAY" && node.items) {
      out.items = convert(node.items as Record<string, unknown>);
    }
    return out;
  };
  return convert(z.toJSONSchema(schema) as Record<string, unknown>);
}

/** Chat reply shown when the model gives no usable message of its own. */
export function intakeReply(outcome: IntakeOutcome, message: string): string {
  const reply = message.trim().slice(0, 400);
  if (reply) return reply;
  return outcome === "unreadable"
    ? "I can't quite make that out — it looks too blurry or cropped to read the details. Could you try a clearer, straight-on photo of the receipt?"
    : "I don't see a transaction in that one. Send me a receipt photo, or just tell me the amount, place and who was there.";
}

/** A "transaction" with no merchant, amount or items is no transaction. */
export function isEmptyDraft(draft: ResolvedDraft): boolean {
  return !draft.merchant && draft.amountCents <= 0 && draft.items.length === 0;
}

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const aliasList = (aliases: string): string[] =>
  aliases.split(",").map((a) => a.trim()).filter(Boolean);

/**
 * Match a heard name against catalog entries by exact name, configured
 * alias, first name, or a unique prefix. Returns null when nothing matches
 * or the match is ambiguous — the caller flags it instead of guessing.
 */
function matchByName<T extends { id: number }>(
  heard: string,
  entries: T[],
  namesOf: (entry: T) => string[],
): T | null {
  const target = norm(heard);
  if (!target) return null;
  const exact = entries.filter((e) => namesOf(e).some((n) => norm(n) === target));
  if (exact.length === 1) return exact[0] ?? null;
  if (exact.length > 1) return null;
  const prefix = entries.filter((e) =>
    namesOf(e).some((n) => {
      const candidate = norm(n);
      return candidate.length >= 3
        && (candidate.startsWith(target) || target.startsWith(candidate));
    }));
  return prefix.length === 1 ? prefix[0] ?? null : null;
}

/** Built-in synonyms, so matching works before anyone configures aliases. */
const CATEGORY_SYNONYMS: Record<string, string[]> = {
  groceries: ["grocery", "supermarket", "market"],
  "food & drink": ["food", "restaurant", "dining", "cafe", "coffee", "lunch", "dinner", "breakfast"],
  "rent & home": ["rent", "lease", "home", "housing"],
  travel: ["gas", "fuel", "flight", "hotel", "uber", "lyft", "transport", "parking"],
  shopping: ["shop", "store", "clothes", "clothing"],
  "bills & utilities": ["bills", "utilities", "electric", "electricity", "internet", "phone", "water"],
  entertainment: ["movie", "movies", "cinema", "concert", "game", "games"],
  health: ["pharmacy", "doctor", "medical", "dental", "gym"],
  income: ["paycheck", "salary", "payroll", "refund"],
};

export function matchUser(heard: string, catalog: Catalog): CatalogUser | null {
  return matchByName(heard, catalog.users.filter((u) => u.active), (u) => [
    u.name,
    u.name.split(/\s+/)[0] ?? u.name,
    ...aliasList(u.aliases),
  ]);
}

function matchCategory(heard: string, catalog: Catalog): CatalogCategory | null {
  return matchByName(heard, catalog.categories, (c) => [
    c.name,
    ...aliasList(c.aliases),
    ...(CATEGORY_SYNONYMS[c.name.toLowerCase()] ?? []),
  ]);
}

function matchMethod(heard: string, catalog: Catalog): CatalogMethod | null {
  const digits = heard.replace(/\D/g, "");
  if (digits.length >= 4) {
    const byLast4 = catalog.paymentMethods.filter((m) => m.last4 && digits.endsWith(m.last4));
    if (byLast4.length === 1) return byLast4[0] ?? null;
  }
  return matchByName(heard, catalog.paymentMethods, (m) => [
    m.label,
    ...m.label.split(/\s+/).filter((w) => w.length >= 3),
    ...aliasList(m.aliases),
  ]);
}

const isValidDate = (iso: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

/**
 * Resolve a raw extraction against the catalog and run hold checks.
 * `holds` are plain-language reasons the draft needs the user's eyes;
 * an empty list means it is ready to save as-is.
 */
export function resolveExtraction(
  raw: RawExtraction,
  catalog: Catalog,
): { draft: ResolvedDraft; holds: string[] } {
  const holds: string[] = [];

  const paidBy = raw.paidByName ? matchUser(raw.paidByName, catalog) : null;
  if (raw.paidByName && !paidBy) {
    holds.push(`Couldn't match “${raw.paidByName}” to a person — pick who paid.`);
  }
  const category = raw.categoryName ? matchCategory(raw.categoryName, catalog) : null;
  if (raw.categoryName && !category) {
    holds.push(`Couldn't match category “${raw.categoryName}” — pick one.`);
  }
  const method = raw.paymentMethodName ? matchMethod(raw.paymentMethodName, catalog) : null;
  if (raw.paymentMethodName && !method) {
    holds.push(`Couldn't match payment method “${raw.paymentMethodName}” — pick one.`);
  }

  const splitUserIds: number[] = [];
  for (const name of raw.splitNames) {
    const user = matchUser(name, catalog);
    if (user) splitUserIds.push(user.id);
    else holds.push(`Couldn't match “${name}” to a person in the split.`);
  }

  const items = raw.items.map((item) => {
    const assignedUserIds: number[] = [];
    for (const name of item.assignedNames) {
      const user = matchUser(name, catalog);
      if (user) assignedUserIds.push(user.id);
      else holds.push(`Couldn't match “${name}” on item “${item.name || "item"}”.`);
    }
    return {
      name: item.name.trim(),
      quantity: Math.max(1, Math.round(item.quantity) || 1),
      unitCents: Math.max(0, Math.round(item.unitCents) || 0),
      // Extracted items split equally among the people named on them;
      // custom per-item amounts are set by hand in the form.
      assignments: uniqueIds(assignedUserIds)
        .map((userId) => ({ userId, amountCents: null })),
    };
  });

  const draft: ResolvedDraft = {
    type: raw.type,
    date: isValidDate(raw.date) ? raw.date : "",
    merchant: raw.merchant.trim(),
    amountCents: Math.max(0, Math.round(raw.amountCents) || 0),
    taxCents: Math.max(0, Math.round(raw.taxCents) || 0),
    tipCents: Math.max(0, Math.round(raw.tipCents) || 0),
    categoryId: category?.id ?? null,
    paidById: paidBy?.id ?? null,
    paymentMethodId: method?.id ?? null,
    splitUserIds: uniqueIds(splitUserIds),
    items,
    note: raw.note.trim(),
  };

  // Hold checks — the same completeness rules the Ledger flags enforce.
  if (raw.confidence === "low") holds.push("Low confidence reading — check every field.");
  if (!draft.date) holds.push("No date — add one.");
  if (draft.amountCents <= 0) holds.push("No amount — add one.");
  if (!draft.merchant) {
    holds.push(draft.type === "income" ? "No source — add one." : "No merchant — add one.");
  }
  if (draft.type !== "income" && draft.paidById === null && !raw.paidByName) {
    holds.push(draft.type === "transfer" ? "Who sent it?" : "Who paid?");
  }
  if (draft.type !== "transfer" && draft.categoryId === null && !raw.categoryName) {
    holds.push("No category — pick one.");
  }
  if (draft.type !== "transfer" && draft.paymentMethodId === null && !raw.paymentMethodName) {
    holds.push("No payment method — pick one.");
  }
  if (draft.type === "expense" && draft.splitUserIds.length === 0 && items.length === 0) {
    holds.push("Who is this split with?");
  }
  if (draft.type === "transfer" && draft.splitUserIds.length === 0) {
    holds.push("Who received it?");
  }
  if (draft.taxCents + draft.tipCents > draft.amountCents && draft.amountCents > 0) {
    holds.push(
      `Tax + tip (${fmtCents(draft.taxCents + draft.tipCents)}) is more than the total (${fmtCents(draft.amountCents)}).`,
    );
  }
  if (items.length > 0) {
    const itemsTotal = items.reduce((sum, i) => sum + i.quantity * i.unitCents, 0)
      + draft.taxCents + draft.tipCents;
    if (draft.amountCents > 0 && itemsTotal !== draft.amountCents) {
      holds.push(
        `Items + tax + tip is ${fmtCents(itemsTotal)}, total is ${fmtCents(draft.amountCents)} — the difference will be spread across the split.`,
      );
    }
    const unassigned = items.filter((i) => i.assignments.length === 0);
    if (unassigned.length > 0) {
      holds.push(
        `${unassigned.length} item${unassigned.length === 1 ? "" : "s"} not assigned to anyone yet.`,
      );
    }
  }

  return { draft, holds: [...new Set(holds)] };
}
