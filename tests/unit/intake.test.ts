// Intake: one extraction schema (Gemini schema generated from it),
// catalog matching and hold checks.
import { describe, expect, test } from "bun:test";
import {
  extractionSchema, geminiSchema, intakeReply, isEmptyDraft,
  resolveExtraction, statementLinesSchema, type Catalog,
} from "../../server/src/intake";
import { parseStatement } from "../../client/src/lib/parse";

const catalog: Catalog = {
  users: [
    { id: 1, name: "KP", aliases: "Khilan", active: true },
    { id: 2, name: "Hali", aliases: "", active: true },
  ],
  categories: [{ id: 10, name: "Groceries", aliases: "" }],
  paymentMethods: [
    { id: 20, label: "Chase Sapphire", last4: "1234", aliases: "" },
  ],
};

describe("geminiSchema generation", () => {
  test("extraction schema converts to Gemini OpenAPI subset", () => {
    const schema = geminiSchema(extractionSchema) as {
      type: string;
      required: string[];
      properties: Record<string, { type: string; enum?: string[] }>;
    };
    expect(schema.type).toBe("OBJECT");
    expect(schema.required).toContain("amountCents");
    expect(schema.required).toContain("confidence");
    expect(schema.required).toContain("outcome");
    expect(schema.required).toContain("message");
    expect(schema.properties.outcome?.enum)
      .toEqual(["transaction", "unreadable", "irrelevant"]);
    expect(schema.properties.amountCents?.type).toBe("INTEGER");
    expect(schema.properties.type?.enum).toEqual(["expense", "income", "transfer"]);
    expect(schema.properties.items?.type).toBe("ARRAY");
    const json = JSON.stringify(schema);
    expect(json).not.toContain("quantity");
    expect(json).not.toContain("unitCents");
    expect(json).not.toContain("splitNames");
    expect(json).toContain('"nullable":true');
  });
  test("statement schema converts with nested lines", () => {
    const schema = geminiSchema(statementLinesSchema) as {
      properties: { lines: { type: string; items: { required: string[] } } };
    };
    expect(schema.properties.lines.type).toBe("ARRAY");
    expect(schema.properties.lines.items.required)
      .toEqual(["date", "merchant", "amountCents"]);
  });
});

describe("resolveExtraction", () => {
  test("matches names/aliases/last4 to catalog ids, no holds", () => {
    const { draft, holds } = resolveExtraction({
      outcome: "transaction", message: "",
      type: "expense", date: "2026-12-01", merchant: "Trader Joe's",
      amountCents: 1000, taxCents: 0, tipCents: 0,
      categoryNames: ["grocery"], paidByName: "Khilan",
      paymentMethodName: "card ending 1234",
      splits: [
        { name: "KP", amountCents: 700 },
        { name: "Hali", amountCents: null },
      ], items: [], note: "",
      confidence: "high",
    }, catalog);
    expect(draft.paidById).toBe(1);
    expect(draft.categoryIds).toEqual([10]);
    expect(draft.paymentMethodId).toBe(20);
    expect(draft.splits).toEqual([
      { userId: 1, amountCents: 700 }, { userId: 2, amountCents: null },
    ]);
    expect(holds).toEqual([]);
  });
  test("unknown names become holds, never guesses", () => {
    const { draft, holds } = resolveExtraction({
      outcome: "transaction", message: "",
      type: "expense", date: "", merchant: "",
      amountCents: 0, taxCents: 0, tipCents: 0,
      categoryNames: ["Spaceships"], paidByName: "Zorg",
      paymentMethodName: "", splits: [{ name: "Nobody", amountCents: null }], items: [],
      note: "", confidence: "low",
    }, catalog);
    expect(draft.paidById).toBeNull();
    expect(holds.length).toBeGreaterThan(3);
  });
});

describe("canonical extraction shape", () => {
  test("multi-category order kept; item line as printed, single amount", () => {
    const { draft, holds } = resolveExtraction({
      outcome: "transaction", message: "",
      type: "expense", date: "2026-12-01", merchant: "Cafe",
      amountCents: 1200, taxCents: 0, tipCents: 0,
      categoryNames: ["grocery", "grocery"], paidByName: "KP",
      paymentMethodName: "Chase Sapphire",
      splits: [{ name: "KP", amountCents: null }, { name: "Hali", amountCents: null }],
      items: [{
        name: "2x Coffee", amountCents: 1200,
        assignments: [
          { name: "KP", amountCents: null },
          { name: "Hali", amountCents: null },
        ],
      }],
      note: "", confidence: "high",
    }, catalog);
    expect(draft.categoryIds).toEqual([10]);
    expect(draft.items[0]).toEqual({
      name: "2x Coffee", amountCents: 1200,
      assignments: [
        { userId: 1, amountCents: null }, { userId: 2, amountCents: null },
      ],
    });
    expect(holds).toEqual([]);
  });
});

describe("parseStatement (CSV)", () => {
  test("header + signed amounts", () => {
    const lines = parseStatement([
      "Date,Description,Amount",
      "12/01/2026,TRADER JOES,-45.67",
      "12/02/2026,PAYMENT,100.00",
    ].join("\n"));
    expect(lines).toEqual([
      { date: "2026-12-01", merchant: "TRADER JOES", amountCents: -4567 },
      { date: "2026-12-02", merchant: "PAYMENT", amountCents: 10000 },
    ]);
  });
  test("debit/credit columns and quoted commas", () => {
    const lines = parseStatement([
      "Date,Description,Debit,Credit",
      '2026-12-01,"Coffee, Inc",5.50,',
    ].join("\n"));
    expect(lines).toEqual([
      { date: "2026-12-01", merchant: "Coffee, Inc", amountCents: -550 },
    ]);
  });
});

describe("unreadable / irrelevant replies", () => {
  test("the model's chat reply is kept, trimmed and capped", () => {
    expect(intakeReply("irrelevant", "  That's a selfie — send a receipt instead. "))
      .toBe("That's a selfie — send a receipt instead.");
    expect(intakeReply("unreadable", "x".repeat(500)).length).toBe(400);
  });
  test("a missing reply falls back to plain guidance, no form", () => {
    expect(intakeReply("unreadable", "")).toContain("clearer");
    expect(intakeReply("irrelevant", "")).toContain("don't see a transaction");
  });
  test("an empty transaction draft counts as no transaction", () => {
    const { draft } = resolveExtraction({
      outcome: "transaction", message: "", type: "expense", date: "",
      merchant: "", amountCents: 0, taxCents: 0, tipCents: 0,
      categoryNames: [], paidByName: "", paymentMethodName: "",
      splits: [], items: [], note: "", confidence: "low",
    }, catalog);
    expect(isEmptyDraft(draft)).toBe(true);
  });
});

import { diffFields } from "../../server/src/actions";

describe("log old → new diff blocks", () => {
  const labels = { name: "name", amount: "amount" };
  test("create diffs from —, delete diffs to —", () => {
    expect(diffFields(null, { name: "Coffee", amount: "$5.00" }, labels))
      .toEqual([
        { field: "name", old: "—", new: "Coffee" },
        { field: "amount", old: "—", new: "$5.00" },
      ]);
    expect(diffFields({ name: "Coffee", amount: "$5.00" }, null, labels))
      .toEqual([
        { field: "name", old: "Coffee", new: "—" },
        { field: "amount", old: "$5.00", new: "—" },
      ]);
  });
  test("update keeps only changed fields", () => {
    expect(diffFields(
      { name: "Coffee", amount: "$5.00" },
      { name: "Coffee", amount: "$6.00" }, labels))
      .toEqual([{ field: "amount", old: "$5.00", new: "$6.00" }]);
  });
});
