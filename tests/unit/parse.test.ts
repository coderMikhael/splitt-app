// Statement CSV parsing — Vendor is the merchant (never the
// date column), negative = expense, positive = credit/refund/
// payment. Run: bun test tests/unit
import { describe, expect, test } from "bun:test";
import { parseStatement } from "../../client/src/lib/parse";

describe("parseStatement Date,Vendor,Amount", () => {
  test("vendor becomes merchant, signs preserved", () => {
    const lines = parseStatement([
      "Date,Vendor,Amount",
      "09/13/2024,Pending Credit Transaction- POS Signature Return,0.25",
      "09/09/2024,Bill Payment from Bank of America,630.34",
      "09/12/2024,UBER *EATS 8005928996 CAUSA,-12.66",
      "09/07/2024,LOTTE PLAZA CATONSVILL CATONSVILLE MDUSA,-5.68",
    ].join("\n"));
    expect(lines).toEqual([
      {
        date: "2024-09-13",
        merchant: "Pending Credit Transaction- POS Signature Return",
        amountCents: 25,
      },
      {
        date: "2024-09-09",
        merchant: "Bill Payment from Bank of America",
        amountCents: 63034,
      },
      {
        date: "2024-09-12",
        merchant: "UBER *EATS 8005928996 CAUSA",
        amountCents: -1266,
      },
      {
        date: "2024-09-07",
        merchant: "LOTTE PLAZA CATONSVILL CATONSVILLE MDUSA",
        amountCents: -568,
      },
    ]);
  });

  test("merchant is never the date, whatever the header names", () => {
    const lines = parseStatement([
      "Date,Description,Amount",
      "08/14/2024,UBER EATS,-18.23",
    ].join("\n"));
    expect(lines[0]?.merchant).toBe("UBER EATS");
    // Unknown merchant header: fall back to the text cell,
    // not column 0.
    const fallback = parseStatement([
      "Date,Whatever,Amount",
      "08/14/2024,UBER EATS,-18.23",
    ].join("\n"));
    expect(fallback[0]?.merchant).toBe("UBER EATS");
    expect(fallback[0]?.amountCents).toBe(-1823);
  });

  test("quoted vendor with a comma, and unquoted extra commas", () => {
    const quoted = parseStatement([
      "Date,Vendor,Amount",
      '08/14/2024,"ACME, INC",-10.00',
    ].join("\n"));
    expect(quoted[0]).toEqual({
      date: "2024-08-14", merchant: "ACME, INC", amountCents: -1000,
    });
    const unquoted = parseStatement([
      "Date,Vendor,Amount",
      "08/14/2024,ACME, INC,-10.00",
    ].join("\n"));
    expect(unquoted[0]).toEqual({
      date: "2024-08-14", merchant: "ACME, INC", amountCents: -1000,
    });
  });

  test("debit/credit columns: credit positive, debit negative", () => {
    const lines = parseStatement([
      "Date,Description,Debit,Credit",
      "08/14/2024,UBER EATS,18.23,",
      "08/15/2024,Refund,,2.58",
    ].join("\n"));
    expect(lines.map((l) => l.amountCents)).toEqual([-1823, 258]);
  });

  test("parenthesised amounts are negative", () => {
    const lines = parseStatement([
      "Date,Vendor,Amount",
      "08/14/2024,UBER EATS,(18.23)",
    ].join("\n"));
    expect(lines[0]?.amountCents).toBe(-1823);
  });
});
