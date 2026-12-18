// Statement file parsing (CSV / TXT). The file itself is never stored —
// only the extracted lines leave this module.
// Sign convention (same as Gemini statement reading): negative =
// money out (expense), positive = money in (credit / refund /
// payment received). A Vendor/Description column is the merchant.
import { parseMoney } from "./money";
import type { StatementLine } from "./types";

const toIsoDate = (raw: string): string => {
  const s = raw.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (us) {
    const year = (us[3] ?? "").length === 2 ? `20${us[3]}` : us[3];
    return `${year}-${(us[1] ?? "").padStart(2, "0")}-${(us[2] ?? "").padStart(2, "0")}`;
  }
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
};

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}|^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/;
const NUMERIC_LIKE = /^[($-]?\s*[\d,]+\.\d{2}\)?$/;

const toCents = (raw: string): number => {
  const negative = /\(.*\)/.test(raw) || raw.trim().startsWith("-");
  return parseMoney(raw) * (negative ? -1 : 1);
};

/** Split one CSV row, respecting quoted fields. */
function splitRow(row: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of row) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { cells.push(current); current = ""; }
    else current += ch;
  }
  cells.push(current);
  return cells.map((c) => c.trim());
}

const MERCHANT_HEADER =
  /description|merchant|payee|vendor|name|memo|details|narrative|particulars/;

export function parseStatement(text: string): StatementLine[] {
  const rows = text.split(/\r?\n/).map((r) => r.trim()).filter(Boolean);
  if (rows.length === 0) return [];
  const header = splitRow(rows[0] ?? "").map((h) => h.toLowerCase());
  const hasHeader = header.some((h) =>
    /date|amount|description|merchant|payee|vendor/.test(h));
  const dateIdx = header.findIndex((h) => h.includes("date"));
  const merchantIdx = header.findIndex((h) => MERCHANT_HEADER.test(h));
  const amountIdx = header.findIndex((h) => h.includes("amount"));
  const debitIdx = header.findIndex((h) => h.includes("debit") || h.includes("withdrawal"));
  const creditIdx = header.findIndex((h) => h.includes("credit") || h.includes("deposit"));

  const lines: StatementLine[] = [];
  for (const row of rows.slice(hasHeader ? 1 : 0)) {
    const cells = splitRow(row);
    if (cells.length < 2) continue;
    // An unquoted comma inside the vendor name makes the row
    // longer than the header: the amount is still the last
    // cell, and the vendor is everything in between.
    const extra = hasHeader ? Math.max(0, cells.length - header.length) : 0;
    const amountCell = amountIdx >= 0
      ? (extra > 0 && amountIdx === header.length - 1
        ? cells[cells.length - 1] ?? ""
        : cells[amountIdx] ?? "")
      : "";
    const date = dateIdx >= 0
      ? toIsoDate(cells[dateIdx] ?? "")
      : toIsoDate(cells.find((c) => DATE_LIKE.test(c)) ?? "");
    let merchant = "";
    if (merchantIdx >= 0) {
      merchant = cells.slice(merchantIdx, merchantIdx + 1 + extra).join(", ");
    } else {
      // No recognised merchant header: first cell that is
      // neither the date nor a number — never the date column.
      merchant = cells.find((c, i) =>
        i !== dateIdx && i !== amountIdx && i !== debitIdx && i !== creditIdx
        && c !== "" && !DATE_LIKE.test(c) && !NUMERIC_LIKE.test(c)) ?? "";
    }
    merchant = merchant.replace(/\s+/g, " ").slice(0, 120);
    let amountCents = 0;
    if (amountIdx >= 0) amountCents = toCents(amountCell);
    else if (debitIdx >= 0 || creditIdx >= 0) {
      const debit = debitIdx >= 0 ? Math.abs(toCents(cells[debitIdx] ?? "")) : 0;
      const credit = creditIdx >= 0 ? Math.abs(toCents(cells[creditIdx] ?? "")) : 0;
      amountCents = credit - debit;
    } else {
      // No header: last numeric cell is the amount.
      for (let i = cells.length - 1; i >= 0; i -= 1) {
        const cents = toCents(cells[i] ?? "");
        if (cents !== 0) { amountCents = cents; break; }
      }
    }
    if (date && merchant && amountCents !== 0) lines.push({ date, merchant, amountCents });
  }
  return lines;
}

export const fmtDate = (iso: string): string => {
  if (!iso) return "No date";
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};


export const monthLabel = (key: string): string => {
  const d = new Date(`${key}-01T00:00:00`);
  return Number.isNaN(d.getTime()) ? key
    : d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
};
