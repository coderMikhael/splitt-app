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
import { uniqueIds } from "./money.js";
import {
  canonicalIssues, canonicalTransactionInSchema, resolveSplits,
} from "./canonical.js";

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
  categoryNames: z.array(z.string()).describe("best-matching category names in order, first is primary; empty if none fits"),
  paidByName: z.string().describe("person who paid/sent, exactly as stated, empty if not stated"),
  paymentMethodName: z.string().describe("card/bank/cash as stated incl. last digits if given, empty if not stated"),
  splits: z.array(z.object({
    name: z.string().describe("person sharing this (or the transfer recipient), exactly as stated"),
    amountCents: z.number().int().min(0).nullable().describe("this person's share in whole cents ONLY when stated; null when not stated (they share the remainder equally) — never guess an amount"),
  })).describe("people sharing this, exactly as stated"),
  items: z.array(z.object({
    name: z.string().describe("receipt line exactly as printed, e.g. \"2x Coffee\" — kept exactly as printed"),
    amountCents: z.number().int().min(0).describe("the line total in whole cents"),
    assignments: z.array(z.object({
      name: z.string().describe("person this item is for, exactly as stated"),
      amountCents: z.number().int().min(0).nullable().describe("this person's amount for the item ONLY when stated; null = equal share"),
    })),
  })),
  note: z.string(),
  confidence: z.enum(["high", "medium", "low"]),
});
export type RawExtraction = z.infer<typeof extractionSchema>;

/** Resolved draft — the canonical record (canonical.ts) minus the
 *  system-set fields, catalog IDs only, ready to fill the one form.
 *  Split amounts stay nullable here: stated = exact, null = equal
 *  share of the remainder, resolved at save. */
export const resolvedDraftSchema = canonicalTransactionInSchema.omit({
  id: true, source: true, needsReview: true, duplicateOk: true,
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
    // Nullable (split amounts): anyOf [type, null] → type + nullable.
    if (Array.isArray(node.anyOf)) {
      const variants = node.anyOf as Array<Record<string, unknown>>;
      const real = variants.find((v) => v.type !== "null");
      if (real && variants.some((v) => v.type === "null")) {
        return { ...convert({ ...real, description: node.description }), nullable: true };
      }
    }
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
 * Resolve a raw extraction against the catalog into the canonical
 * record and run hold checks. `holds` are the readable diff —
 * unmatched names plus every canonical invariant that does not
 * add up; an empty list means it is ready to save as-is. Nothing
 * here guesses: unknown stays blank/null and is held for the form.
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
  const categoryIds: number[] = [];
  for (const name of raw.categoryNames) {
    const category = matchCategory(name, catalog);
    if (category) categoryIds.push(category.id);
    else holds.push(`Couldn't match category “${name}” — pick one.`);
  }
  const method = raw.paymentMethodName ? matchMethod(raw.paymentMethodName, catalog) : null;
  if (raw.paymentMethodName && !method) {
    holds.push(`Couldn't match payment method “${raw.paymentMethodName}” — pick one.`);
  }

  const splits: ResolvedDraft["splits"] = [];
  for (const split of raw.splits) {
    const user = matchUser(split.name, catalog);
    if (!user) {
      holds.push(`Couldn't match “${split.name}” to a person in the split.`);
    } else if (!splits.some((s) => s.userId === user.id)) {
      splits.push({
        userId: user.id,
        amountCents: split.amountCents === null
          ? null : Math.max(0, Math.round(split.amountCents) || 0),
      });
    }
  }

  const items = raw.items.map((item) => {
    const assignments: ResolvedDraft["items"][number]["assignments"] = [];
    for (const assignment of item.assignments) {
      const user = matchUser(assignment.name, catalog);
      if (!user) {
        holds.push(`Couldn't match “${assignment.name}” on item “${item.name || "item"}”.`);
      } else if (!assignments.some((a) => a.userId === user.id)) {
        assignments.push({
          userId: user.id,
          amountCents: assignment.amountCents === null
            ? null : Math.max(0, Math.round(assignment.amountCents) || 0),
        });
      }
    }
    return {
      name: item.name.trim(),
      amountCents: Math.max(0, Math.round(item.amountCents) || 0),
      assignments,
    };
  });

  const draft: ResolvedDraft = {
    type: raw.type,
    date: isValidDate(raw.date) ? raw.date : "",
    merchant: raw.merchant.trim(),
    amountCents: Math.max(0, Math.round(raw.amountCents) || 0),
    taxCents: Math.max(0, Math.round(raw.taxCents) || 0),
    tipCents: Math.max(0, Math.round(raw.tipCents) || 0),
    categoryIds: uniqueIds(categoryIds),
    paidById: paidBy?.id ?? null,
    paymentMethodId: method?.id ?? null,
    splits,
    items,
    note: raw.note.trim(),
  };

  if (raw.confidence === "low") holds.push("Low confidence reading — check every field.");
  // The canonical invariants are the hold checks — one list, the
  // same diff the bookkeeper and the form show. Splits resolve
  // first (stated exact, unstated equal) so the sum judged is the
  // sum that would save.
  holds.push(...canonicalIssues({
    ...draft, id: null, source: "ai", needsReview: false, duplicateOk: false,
    splits: resolveSplits(draft.splits, draft.amountCents),
  }));

  return { draft, holds: [...new Set(holds)] };
}
