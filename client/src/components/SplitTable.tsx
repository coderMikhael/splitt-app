import { staggerStyle } from "./motion";
// The split is a table. Header row: merchant name, then one column per
// person. Below it, one row per item with each person's value for that
// item in their column (— when they are not included in the item), then
// subtotal / tax / tip / discount-extra rows, and a Total footer row.
// Every column sums top to bottom into that person's total — there is
// no separate "who owes what" block anywhere; the table is the split.
// The form's editor (SplitEditor) inputs through item cards — typing
// into matrix cells is bad on a phone — and reuses this table's
// geometry only for its read-only totals summary.
import type { CSSProperties } from "react";
import type { TxnType, User } from "../lib/types";
import {
evenSplit, fmt, fmtCell, itemIsCustom, itemisedBreakdown, splitsMatchItems, userById,
type ItemAssignment,
} from "../lib/money";
import { Avatar, AvatarStack } from "./ui";

export interface BreakdownItem {
  name: string;
  quantity: number;
  unitCents: number;
  assignments: ItemAssignment[];
}

export interface BreakdownSplit { userId: number; amountCents: number }

export type SplitKind = "items" | "equal" | "custom" | "none";

/** How the saved split was built — inferred from the numbers, never stored. */
export function splitKind(
  items: BreakdownItem[],
  taxCents: number,
  tipCents: number,
  amountCents: number,
  splits: BreakdownSplit[],
): SplitKind {
  if (splits.length === 0) return "none";
  if (splitsMatchItems(items, taxCents, tipCents, amountCents, splits)) return "items";
  const even = evenSplit(splits.map((s) => s.userId), amountCents);
  if (splits.every((s) => even.get(s.userId) === s.amountCents)) return "equal";
  return "custom";
}

/* Shared table geometry — detail and editor must line up identically.
   The item column is frozen (sticky) and the people columns scroll
   sideways under it: every person column keeps its full fixed width
   (--split-person-w in theme.css) instead of being squeezed to fit,
   so the table is wider than the sheet and the wrapper scrolls.
   The frozen column carries an opaque background on every row so
   people columns slide underneath it, never through it. */
export const tableWrapClass =
  "overflow-x-auto overscroll-x-contain rounded-[14px] border border-[var(--border)] bg-[var(--surface)] [scrollbar-width:thin]";
export const splitTableClass = "table-fixed border-collapse text-sm";
/** Table width from the column count: full sheet width when everyone
    fits, wider (scrollable) when they don't. */
export const splitTableStyle = (personCount: number): CSSProperties => ({
  width: `max(100%, calc(var(--split-first-w) + ${personCount} * var(--split-person-w)))`,
});
export const firstColClass =
  "sticky left-0 z-[1] w-[var(--split-first-w)] min-w-[var(--split-first-w)] max-w-[var(--split-first-w)] px-3 py-3 text-left align-middle shadow-[1px_0_0_var(--border),6px_0_8px_-6px_rgba(0,0,0,0.25)] sm:px-4";
export const personColClass =
  "w-[var(--split-person-w)] min-w-[var(--split-person-w)] px-2 py-3 text-right align-middle sm:px-3";
export const headRowClass = "bg-[var(--surface-2)]";
export const rowBorderClass = "border-t border-[var(--border)]";

/** Person column header content: avatar over name ("You" for yourself). */
export function PersonHeadContent({ user, current }: { user: User | undefined; current: boolean }) {
  return (
    <span className="flex flex-col items-center gap-1.5 py-0.5">
      <Avatar user={user} size={26} />
      <span className={`w-full truncate text-center text-[11px] leading-tight font-bold sm:text-xs ${
        current ? "text-[var(--accent)]" : "text-[var(--text)]"
      }`}>
        {current ? "You" : user?.name ?? "?"}
      </span>
    </span>
  );
}

/** Column order: you first, then everyone else in roster order. */
export function orderColumns(users: User[], involvedIds: number[], currentUserId: number): User[] {
  const involved = new Set(involvedIds);
  const cols = users.filter((u) => involved.has(u.id));
  return [
    ...cols.filter((u) => u.id === currentUserId),
    ...cols.filter((u) => u.id !== currentUserId),
  ];
}

/** The full read-only split table (transaction detail). */
export function SplitTable({
  merchant, users, currentUserId, type, amountCents, taxCents, tipCents,
  items, splits, bare = false,
}: {
  merchant: string;
  users: User[];
  currentUserId: number;
  type: TxnType;
  amountCents: number;
  taxCents: number;
  tipCents: number;
  items: BreakdownItem[];
  splits: BreakdownSplit[];
  /** Inside the receipt card (detail): no card chrome or title row of
   *  its own — the receipt header above it carries merchant + total,
   *  and the table head reads "Item" over numbered item rows. */
  bare?: boolean;
}) {
  const kind = splitKind(items, taxCents, tipCents, amountCents, splits);
  const breakdown = items.length > 0
    ? itemisedBreakdown(items, taxCents, tipCents, amountCents)
    : undefined;
  // Item rows are the split only when they really total into it. A split
  // set equally/custom afterwards keeps items as a reference list below
  // the table, so a column can never appear to sum to the wrong total.
  const itemsAreTheSplit = items.length > 0 && (kind === "items" || kind === "none");
  const title = type === "transfer" ? "Transfer" : type === "income" ? "Income" : "Split";
  const kindLabel = type !== "expense" ? ""
    : kind === "items" ? "by items"
    : kind === "equal" ? "equally"
    : kind === "custom" ? "custom amounts"
    : "not split yet";

  const involvedIds = itemsAreTheSplit
    ? [...splits.map((s) => s.userId),
       ...items.flatMap((i) => i.assignments.map((a) => a.userId))]
    : splits.map((s) => s.userId);
  const columns = orderColumns(users, involvedIds, currentUserId);
  const splitByUser = new Map(splits.map((s) => [s.userId, s.amountCents]));
  const personByUser = new Map((breakdown?.people ?? []).map((p) => [p.userId, p]));

  const cell = (userId: number, cents: number | undefined, bold = false) => (
    <td key={userId}
      className={`${personColClass} money text-[13px] sm:text-sm ${
        bold ? "font-extrabold text-[var(--text)]" : "font-semibold text-[var(--text)]"
      } ${cents === undefined ? "font-medium text-[var(--dim)]" : ""}`}
      style={userId === currentUserId
        ? { backgroundColor: `${userById(users, userId)?.color ?? "#888"}14` }
        : undefined}>
      {cents === undefined ? "—" : fmtCell(cents)}
    </td>
  );

  const remainderNet = breakdown
    ? breakdown.remainderCents + breakdown.unassignedCents
    : 0;
  const showRemainder = breakdown !== undefined
    && breakdown.people.some((p) => p.remainderCents !== 0);
  const showSubtotal = breakdown !== undefined
    && (breakdown.taxCents > 0 || breakdown.tipCents > 0 || showRemainder);

  const summaryRow = (
    label: string,
    labelAmount: number,
    value: (userId: number) => number | undefined,
    opts: { bold?: boolean; footer?: boolean } = {},
  ) => (
    <tr className={`${rowBorderClass} ${opts.footer ? "bg-[var(--surface-2)]" : ""}`}>
      <th scope="row"
        className={`${firstColClass} ${opts.footer ? "bg-[var(--surface-2)]" : "bg-[var(--surface)]"}`}>
        <span className={`block truncate ${opts.bold ? "font-display font-extrabold" : "font-semibold"} text-[var(--text)]`}>
          {label}
        </span>
        <span className="money block text-xs font-medium text-[var(--dim)]">
          {fmt(labelAmount)}
        </span>
      </th>
      {columns.map((u) => cell(u.id, value(u.id), opts.bold))}
    </tr>
  );

  return (
    <section aria-label={`${title}${kindLabel ? `, ${kindLabel}` : ""}`}
      className={bare ? "" : "mt-6 rounded-[var(--radius)] bg-[var(--surface)] p-3 shadow-sm sm:p-5"}>
      {!bare && (
        <div className="flex items-baseline justify-between gap-3 px-1 pb-3">
          <h3 className="font-display text-sm font-bold text-[var(--text)]">{title}</h3>
          {kindLabel && (
            <span className={`text-xs font-semibold ${
              kind === "none" ? "text-[var(--flag-text)]" : "text-[var(--dim)]"
            }`}>
              {kindLabel}
            </span>
          )}
        </div>
      )}

      {columns.length === 0 ? (
        <p className="px-1 pb-1 text-sm font-semibold text-[var(--flag-text)]">
          {type === "expense"
            ? "Not split yet"
            : "No one assigned yet"}
        </p>
      ) : (
        <div className={bare
          ? "overflow-x-auto overscroll-x-contain [scrollbar-width:thin]"
          : tableWrapClass}>
          <table className={splitTableClass} style={splitTableStyle(columns.length)}
            aria-label={`${merchant || title} split by person`}>
            <thead>
              <tr className={headRowClass}>
                <th scope="col" className={`${firstColClass} bg-[var(--surface-2)]`}>
                  <span className="block truncate font-display text-[13px] font-extrabold text-[var(--text)] sm:text-sm">
                    {bare ? (itemsAreTheSplit ? "Item" : title) : merchant || title}
                  </span>
                </th>
                {columns.map((u) => (
                  <th key={u.id} scope="col" className={personColClass}
                    style={u.id === currentUserId
                      ? { backgroundColor: `${u.color}14` } : undefined}>
                    <PersonHeadContent user={u} current={u.id === currentUserId} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {itemsAreTheSplit && breakdown ? (
                <>
                  {items.map((item, index) => {
                    const row = breakdown.rows[index];
                    if (!row) return null;
                    const shareByUser = new Map(
                      row.shares.map((s) => [s.userId, s.amountCents]),
                    );
                    return (
                      <tr key={index} style={staggerStyle(index)} className={`${rowBorderClass}`}>
                        <th scope="row" className={`${firstColClass} bg-[var(--surface)]`}>
                          {/* Receipt-style numbered item (mockup): peach
                              number chip, name, who's in it underneath —
                              the people columns still carry the money. */}
                          <span className="flex items-start gap-1.5">
                            <span aria-hidden
                              className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[var(--tile-peach)] text-[11px] font-extrabold text-[var(--flag-text)]">
                              {index + 1}
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[13px] leading-snug font-semibold text-[var(--text)] sm:text-sm">
                                {item.name || "Item"}{item.quantity > 1 ? ` ×${item.quantity}` : ""}
                              </span>
                              <span className="money block text-xs font-medium text-[var(--dim)]">
                                {fmt(row.totalCents)}
                                {itemIsCustom(item) && (
                                  <span className="ml-1 font-semibold text-[var(--accent)]">custom</span>
                                )}
                              </span>
                              {item.assignments.length === 0 ? (
                                <span className="block text-[11px] font-bold text-[var(--flag-text)]">
                                  not assigned
                                </span>
                              ) : (
                                <span className="block truncate text-[11px] font-medium text-[var(--dim)]">
                                  {columns.length > 1
                                    && item.assignments.length >= columns.length
                                    ? "Everyone"
                                    : item.assignments
                                      .map((a) => a.userId === currentUserId
                                        ? "You"
                                        : userById(users, a.userId)?.name ?? "?")
                                      .join(" · ")}
                                </span>
                              )}
                            </span>
                          </span>
                        </th>
                        {columns.map((u) => cell(u.id, shareByUser.get(u.id)))}
                      </tr>
                    );
                  })}
                  {showSubtotal && summaryRow(
                    "Subtotal", breakdown.subtotalCents,
                    (id) => personByUser.get(id)?.itemsCents,
                  )}
                  {breakdown.taxCents > 0 && summaryRow(
                    "Tax", breakdown.taxCents,
                    (id) => personByUser.get(id)?.taxCents,
                  )}
                  {breakdown.tipCents > 0 && summaryRow(
                    "Tip", breakdown.tipCents,
                    (id) => personByUser.get(id)?.tipCents,
                  )}
                  {showRemainder && summaryRow(
                    remainderNet < 0 ? "Discount" : "Extra / fees",
                    remainderNet,
                    (id) => personByUser.get(id)?.remainderCents,
                  )}
                  {summaryRow(
                    "Total", amountCents,
                    (id) => personByUser.get(id)?.totalCents ?? splitByUser.get(id),
                    { bold: true, footer: true },
                  )}
                </>
              ) : (
                summaryRow(
                  "Total", amountCents,
                  (id) => splitByUser.get(id),
                  { bold: true },
                )
              )}
            </tbody>
          </table>
        </div>
      )}

      {itemsAreTheSplit && breakdown && breakdown.unassignedCents > 0 && (
        <p className="px-1 pt-2 text-[13px] font-semibold text-[var(--flag-text)]">
          {fmt(breakdown.unassignedCents)} unassigned
        </p>
      )}
      {kind === "none" && columns.length > 0 && (
        <p className="px-1 pt-2 text-[13px] font-semibold text-[var(--flag-text)]">
          Not split
        </p>
      )}

      {items.length > 0 && !itemsAreTheSplit && (
        <div className="px-1 pt-3">
          <p className="text-xs font-bold tracking-wide text-[var(--dim)] uppercase">
            Items · for reference
          </p>
          <div className="mt-1 divide-y divide-[var(--border)]">
            {items.map((item, index) => (
              <div key={index} className="flex items-center gap-2.5 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium text-[var(--text)]">
                  {item.name || "Item"}{item.quantity > 1 ? ` ×${item.quantity}` : ""}
                </span>
                {item.assignments.length > 0 && (
                  <AvatarStack size={22}
                    users={item.assignments
                      .map((a) => userById(users, a.userId))
                      .filter((u) => u !== undefined)} />
                )}
                <span className="money font-semibold text-[var(--text)]">
                  {fmt(item.quantity * item.unitCents)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
