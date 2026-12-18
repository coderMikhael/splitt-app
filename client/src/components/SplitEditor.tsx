// The split lives in ONE table — there is no separate split block.
// Every person is a column. Tap a person's name/header to enable them
// for the transaction (they join every item in an equal split); tap
// again to remove them. Type an amount in any cell — an item cell or
// the Total row — and that amount stays fixed (accent ring, no label)
// while the remainder redistributes equally over everyone else who is
// enabled and not fixed. Item names, quantities and prices, tax and
// tip are all edited in the table's first column. Exact cents
// throughout: fixed shares stay exact, the rest always sums to the
// remainder (server/src/money.ts customSplit / itemShares).
import { AnimatedMoney, Collapse, staggerStyle } from "./motion";
import { useState } from "react";
import { Equal, Plus, X } from "lucide-react";
import type { User } from "../lib/types";
import {
customSplit, evenSplit, fmt, fmtCell, itemShares, itemTotalCents,
itemisedBreakdown, parseMoney, type ItemAssignment,
} from "../lib/money";
import { Avatar, MoneyInput, btnXsClass, focusFieldControl, inputBaseClass, textareaClass } from "./ui";
import {
firstColClass, headRowClass, personColClass, rowBorderClass,
splitTableClass, splitTableStyle, tableWrapClass,
} from "./SplitTable";

export interface DraftItem {
  name: string;
  quantity: number;
  unitCents: number;
  assignments: ItemAssignment[];
}

export const blankItem = (): DraftItem => ({
  name: "", quantity: 1, unitCents: 0, assignments: [],
});

export type SplitMode = "items" | "even" | "custom";

const isRealItem = (item: DraftItem) => item.name.trim() !== "" || item.unitCents > 0;

/** Cell input: fills the person column, fixed amounts get an accent ring. */
const cellInputClass = (fixed: boolean) =>
  `${inputBaseClass} money h-10 min-h-10 w-full px-1.5 text-right text-[13px] sm:text-sm ${
    fixed
      ? "border-[var(--accent)] bg-[var(--tile-peach)] font-extrabold shadow-[inset_0_0_0_1px_var(--accent)]"
      : "bg-[var(--field-bg)] font-semibold"
  }`;

export function SplitEditor({
  users, currentUserId, payerId, merchant, amountCents, mode,
  items, onItemsChange, taxCents, tipCents, onTaxChange, onTipChange,
  onAmountChange, splitUserIds, customSplits, lockedSplitIds, onSplitChange,
  onModeChange,
}: {
  users: User[];
  currentUserId: number;
  payerId: number | null;
  merchant: string;
  amountCents: number;
  mode: SplitMode;
  items: DraftItem[];
  onItemsChange: (items: DraftItem[]) => void;
  taxCents: number;
  tipCents: number;
  onTaxChange: (cents: number) => void;
  onTipChange: (cents: number) => void;
  onAmountChange: (cents: number) => void;
  /** The enabled people, in the order they were enabled. */
  splitUserIds: number[];
  customSplits: Record<number, number>;
  /** People whose Total-row amount was typed (fixed); the rest of the
   *  total redistributes equally over the other enabled people. */
  lockedSplitIds: number[];
  onSplitChange: (
    splitUserIds: number[],
    customSplits: Record<number, number>,
    lockedSplitIds: number[],
  ) => void;
  /** Internal bookkeeping only — there is no mode picker in the UI.
   *  "items" = totals come from the item rows; "even"/"custom" = the
   *  Total row was typed directly (item rows stay as reference until
   *  an item cell is edited again). */
  onModeChange: (mode: SplitMode) => void;
}) {
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  // Enabled = explicitly enabled people, plus anyone an intake draft
  // already assigned to an item.
  const enabledIds = [...new Set([
    ...splitUserIds,
    ...items.flatMap((i) => i.assignments.map((a) => a.userId)),
  ])].filter((id) => users.some((u) => u.id === id));
  const isEnabled = (id: number) => enabledIds.includes(id);
  // Only added people are columns. Everyone else stays behind
  // + Add Person (one by one) or Fast Five — names are not
  // displayed until they are in the split.
  const columns = enabledIds
    .map((id) => users.find((u) => u.id === id))
    .filter((u) => u !== undefined);
  const notAdded = users.filter((u) => !isEnabled(u.id));
  const displayName = (u: User) => (u.id === currentUserId ? "You" : u.name);

  const realItems = items.filter(isRealItem);
  const breakdown = itemisedBreakdown(items, taxCents, tipCents, amountCents);
  const personByUser = new Map(breakdown.people.map((p) => [p.userId, p]));
  const itemsTotal = realItems.reduce((s, i) => s + itemTotalCents(i), 0)
    + taxCents + tipCents;
  const remainderNet = breakdown.remainderCents + breakdown.unassignedCents;
  const showRemainder = mode === "items" && realItems.length > 0
    && breakdown.people.some((p) => p.remainderCents !== 0);

  // Whole-total shares: from the items, or from the typed Total row
  // (fixed amounts exact, remainder equal over the rest).
  const totalShares = (): Map<number, number> => {
    if (mode === "items") {
      if (realItems.length > 0) {
        return new Map(breakdown.people.map((p) => [p.userId, p.totalCents]));
      }
      return evenSplit(enabledIds, amountCents);
    }
    if (mode === "even") return evenSplit(enabledIds, amountCents);
    const fixed = new Map(
      lockedSplitIds
        .filter((id) => enabledIds.includes(id))
        .map((id) => [id, customSplits[id] ?? 0]),
    );
    if (fixed.size === 0) {
      return new Map(enabledIds.map((id) => [id, customSplits[id] ?? 0]));
    }
    return customSplit(enabledIds, fixed, amountCents).shares;
  };
  const totals = totalShares();
  const totalsSum = [...totals.values()].reduce((a, b) => a + b, 0);

  /* ---- enable / disable a person (tap their header) ---- */
  const togglePerson = (userId: number) => {
    if (isEnabled(userId)) {
      const nextIds = enabledIds.filter((id) => id !== userId);
      const { [userId]: _dropped, ...restCustom } = customSplits;
      onSplitChange(
        nextIds, restCustom, lockedSplitIds.filter((id) => id !== userId),
      );
      onItemsChange(items.map((item) => ({
        ...item,
        assignments: item.assignments.filter((a) => a.userId !== userId),
      })));
      return;
    }
    onSplitChange([...enabledIds, userId], customSplits, lockedSplitIds);
    // Joining the transaction joins every item in the equal split;
    // fixed amounts on an item stay fixed and the remainder re-splits.
    onItemsChange(items.map((item) =>
      item.assignments.some((a) => a.userId === userId)
        ? item
        : { ...item, assignments: [...item.assignments, { userId, amountCents: null }] }));
  };

  const addPeople = (ids: number[]) => {
    const fresh = ids.filter((id) => !isEnabled(id)
      && users.some((u) => u.id === id));
    if (fresh.length === 0) return;
    onSplitChange([...enabledIds, ...fresh], customSplits, lockedSplitIds);
    onItemsChange(items.map((item) => ({
      ...item,
      assignments: [
        ...item.assignments,
        ...fresh
          .filter((id) => !item.assignments.some((a) => a.userId === id))
          .map((userId) => ({ userId, amountCents: null })),
      ],
    })));
  };
  // Fast Five is exactly these five people, in this order —
  // matched by full name or @handle, nobody else.
  const fastFive = () => {
    const five = [
      { name: "kp", username: "kp" },
      { name: "halina patel", username: "hp" },
      { name: "disha tailor", username: "dt" },
      { name: "amal merai", username: "am" },
      { name: "vats patel", username: "vp" },
    ];
    const ids = five
      .map((person) => users.find((u) =>
        u.name.trim().toLowerCase() === person.name
        || u.username.trim().toLowerCase() === person.username)?.id)
      .filter((id) => id !== undefined);
    addPeople(ids);
  };

  /* ---- item rows ---- */
  const setItem = (index: number, patch: Partial<DraftItem>) =>
    onItemsChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));

  const toggleInItem = (index: number, userId: number) => {
    const item = items[index];
    if (!item) return;
    if (item.assignments.some((a) => a.userId === userId)) {
      setItem(index, {
        assignments: item.assignments.filter((a) => a.userId !== userId),
      });
    } else {
      setItem(index, {
        assignments: [...item.assignments, { userId, amountCents: null }],
      });
    }
  };

  // Typing an item cell fixes that person's amount for the item; the
  // rest of the item redistributes equally (itemShares). Editing an
  // item cell also brings the totals back to coming from the items.
  const setItemAmount = (index: number, userId: number, cents: number) => {
    const item = items[index];
    if (!item) return;
    if (mode !== "items") {
      onModeChange("items");
      onSplitChange(enabledIds, {}, []);
    }
    setItem(index, {
      assignments: item.assignments.map((a) =>
        a.userId === userId ? { userId, amountCents: cents } : a),
    });
  };

  const addItem = () => {
    const fresh: DraftItem = {
      ...blankItem(),
      assignments: enabledIds.map((userId) => ({ userId, amountCents: null })),
    };
    if (mode !== "items") {
      onModeChange("items");
      onSplitChange(enabledIds, {}, []);
    }
    if (realItems.length === 0 && items.length > 0) {
      onItemsChange(items.map((item) => (isRealItem(item) ? item : fresh)));
    } else {
      onItemsChange([...items, fresh]);
    }
  };

  const removeItem = (index: number) =>
    onItemsChange(items.filter((_, i) => i !== index));

  /* ---- Total row ---- */
  // Typing a total fixes that person's amount; everyone else enabled
  // splits what is left equally. Enabling another person afterwards
  // re-splits that remainder among the unfixed people.
  const setTotalAmount = (userId: number, cents: number) => {
    const locked = [...new Set([...lockedSplitIds, userId])]
      .filter((id) => enabledIds.includes(id));
    const fixed = new Map(locked.map((id) => [
      id, id === userId ? cents : customSplits[id] ?? totals.get(id) ?? 0,
    ]));
    const shares = customSplit(enabledIds, fixed, amountCents).shares;
    onSplitChange(enabledIds, Object.fromEntries(shares), locked);
    if (mode !== "custom") onModeChange("custom");
  };

  // Equally: clear every fixed amount — item cells and totals alike.
  const equally = () => {
    if (enabledIds.length === 0) return;
    onItemsChange(items.map((item) => ({
      ...item,
      assignments: item.assignments.map((a) => ({ ...a, amountCents: null })),
    })));
    onSplitChange(enabledIds, {}, []);
    onModeChange(realItems.length > 0 ? "items" : "even");
  };

  // Paste receipt lines: "Milk $4.50" per line, optional leading
  // quantity ("2 x Paneer $8.98"). Pasted items are shared by the
  // enabled people, like any new item.
  const autoItemize = () => {
    const parsed: DraftItem[] = [];
    for (const line of pasteText.split("\n")) {
      const match = line.trim().match(/^(?:(\d+)\s*[x×]\s*)?(.+?)\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*$/);
      if (!match) continue;
      const quantity = Math.max(1, Number(match[1]) || 1);
      const name = (match[2] ?? "").trim();
      const lineCents = parseMoney(match[3] ?? "");
      if (!name || lineCents <= 0) continue;
      parsed.push({
        name, quantity,
        unitCents: Math.round(lineCents / quantity),
        assignments: enabledIds.map((userId) => ({ userId, amountCents: null })),
      });
    }
    if (parsed.length === 0) return;
    onItemsChange([...items.filter(isRealItem), ...parsed]);
    if (mode !== "items") {
      onModeChange("items");
      onSplitChange(enabledIds, {}, []);
    }
    setPasteText("");
    setPasteOpen(false);
  };

  /* ---- cells ---- */
  const summaryCell = (userId: number, cents: number | undefined) => (
    <td key={userId}
      className={`${personColClass} money text-[13px] font-semibold sm:text-sm ${
        cents === undefined || !isEnabled(userId)
          ? "font-medium text-[var(--dim)]" : "text-[var(--text)]"
      }`}
      style={userId === currentUserId && isEnabled(userId)
        ? { backgroundColor: `${columns.find((u) => u.id === userId)?.color ?? "#888"}14` }
        : undefined}>
      {cents === undefined || !isEnabled(userId) ? "—" : fmtCell(cents)}
    </td>
  );

  const summaryRow = (
    label: string,
    labelAmount: number,
    value: (userId: number) => number | undefined,
    extra?: React.ReactNode,
  ) => (
    <tr className={rowBorderClass}>
      <th scope="row" className={`${firstColClass} bg-[var(--surface)]`}>
        <span className="block truncate font-semibold text-[var(--text)]">{label}</span>
        <AnimatedMoney cents={labelAmount} format={fmt}
          className="block text-xs font-medium text-[var(--dim)]" />
        {extra}
      </th>
      {columns.map((u) => summaryCell(u.id, value(u.id)))}
    </tr>
  );

  const taxTipRow = (
    label: "Tax" | "Tip",
    cents: number,
    onChange: (cents: number) => void,
    value: (userId: number) => number | undefined,
  ) => (
    <tr className={rowBorderClass}>
      <th scope="row" className={`${firstColClass} bg-[var(--surface)]`}>
        <span className="flex items-center gap-1.5">
          <span className="font-semibold text-[var(--text)]">{label}</span>
          <MoneyInput ariaLabel={label}
            className={`${inputBaseClass} money h-9 min-h-9 w-[72px] px-1.5 text-right text-[13px]`}
            valueCents={cents} onChange={onChange} />
        </span>
      </th>
      {columns.map((u) => summaryCell(u.id, value(u.id)))}
    </tr>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="relative inline-flex">
          <select aria-label="Add person to split" value=""
            onChange={(e) => {
              if (e.target.value) addPeople([Number(e.target.value)]);
            }}
            className="min-h-9 appearance-none rounded-full bg-[var(--field-dark)] pr-8 pl-3.5 text-[12.5px] font-semibold text-[var(--on-field-dark)] outline-none transition active:scale-[0.96] min-[820px]:min-h-[30px]">
            <option value="">+ Add Person</option>
            {notAdded.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}{u.hasAccount ? "" : " (no account)"}
              </option>
            ))}
          </select>
        </span>
        <button type="button" className={btnXsClass} onClick={fastFive}
          aria-label="Fast Five: add KP, Halina Patel, Disha Tailor, Amal Merai and Vats Patel">
          Fast Five
        </button>
        <button type="button" className={btnXsClass}
          aria-label="Split equally among the added people"
          disabled={enabledIds.length === 0}
          onClick={equally}>
          <Equal size={14} /> Equally
        </button>
      </div>
      <div className={tableWrapClass}>
        <table className={splitTableClass} style={splitTableStyle(columns.length)}
          aria-label={`${merchant || "Split"} split table`}>
          <thead>
            <tr className={headRowClass}>
              <th scope="col" className={`${firstColClass} bg-[var(--surface-2)]`}>
                <span className="block truncate font-display text-[13px] font-extrabold text-[var(--text)] sm:text-sm">
                  {merchant || "Items"}
                </span>
                <span className="block text-[11px] font-medium text-[var(--dim)]">
                  <span key={enabledIds.length} className="animate-pop-in inline-block">
                  {enabledIds.length === 0
                    ? "No one added yet"
                    : `Split ${enabledIds.length} ${enabledIds.length === 1 ? "way" : "ways"}`}
                  </span>
                </span>
              </th>
              {columns.map((u) => {
                const enabled = isEnabled(u.id);
                return (
                  <th key={u.id} scope="col" className={`${personColClass} !py-1.5`}
                    style={enabled && u.id === currentUserId
                      ? { backgroundColor: `${u.color}14` } : undefined}>
                    <button type="button" aria-pressed={enabled}
                      aria-label={enabled
                        ? `Remove ${u.name} from this split`
                        : `Include ${u.name} in this split${u.id === payerId ? " (paid)" : ""}`}
                      onClick={() => togglePerson(u.id)}
                      className={`flex w-full flex-col items-center gap-0.5 rounded-[12px] px-1 py-1.5 transition duration-150 active:scale-[0.96] ${
                        enabled
                          ? "bg-[var(--surface)] shadow-sm"
                          : "opacity-45 saturate-50"
                      }`}
                      style={enabled
                        ? { boxShadow: `inset 0 0 0 1.5px ${u.color}, 0 1px 4px rgba(22,19,15,0.10)` }
                        : { boxShadow: "inset 0 0 0 1.5px var(--field-border-strong)" }}>
                      <span className="relative">
                        <Avatar user={u} size={26} />
                        <span aria-hidden key={enabled ? "on" : "off"}
                          className="animate-pop-in absolute -right-1.5 -bottom-1 grid h-4 w-4 place-items-center rounded-full bg-[var(--dim)] text-white">
                          <X size={10} strokeWidth={3.5} />
                        </span>
                      </span>
                      <span className={`w-full truncate text-center text-[11px] leading-tight font-bold sm:text-xs ${
                        enabled && u.id === currentUserId
                          ? "text-[var(--accent)]" : "text-[var(--text)]"
                      }`}>
                        {displayName(u)}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => {
              const total = itemTotalCents(item);
              const shares = itemShares(item);
              const itemLabel = item.name || `item ${index + 1}`;
              return (
                <tr key={index} style={staggerStyle(index)} className={`${rowBorderClass}`}>
                  <th scope="row" className={`${firstColClass} bg-[var(--surface)] !py-2`}>
                    <span className="flex items-center gap-1">
                      <input
                        aria-label={`Item ${index + 1} name`}
                        autoComplete="off"
                        enterKeyHint="next"
                        className="h-9 min-h-9 min-w-0 flex-1 border-0 border-b border-transparent bg-transparent px-0.5 text-[14px] font-semibold text-[var(--text)] outline-none transition-colors focus:border-[var(--field-dark)]"
                        value={item.name}
                        onChange={(e) => setItem(index, { name: e.target.value })} />
                      <button type="button"
                        aria-label={`Remove item ${index + 1}`}
                        onClick={() => removeItem(index)}
                        className="grid h-8 min-h-8 w-6 min-w-0 shrink-0 place-items-center rounded-full text-[var(--danger)] transition duration-150 active:scale-90">
                        <X size={14} />
                      </button>
                    </span>
                    <span className="mt-1 flex items-center gap-1">
                      <input
                        aria-label={`Item ${index + 1} quantity`}
                        inputMode="numeric"
                        autoComplete="off"
                        className={`${inputBaseClass} money h-8 min-h-8 w-9 px-0.5 text-center text-[13px]`}
                        value={item.quantity}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => setItem(index, {
                          quantity: Math.max(1, Number(e.target.value.replace(/[^0-9]/g, "")) || 1),
                        })} />
                      <span className="text-xs text-[var(--dim)]">×</span>
                      <MoneyInput
                        ariaLabel={`Item ${index + 1} price`}
                        className={`${inputBaseClass} money h-8 min-h-8 min-w-0 flex-1 px-1.5 text-right text-[13px]`}
                        valueCents={item.unitCents}
                        onChange={(unitCents) => setItem(index, { unitCents })} />
                    </span>
                    <span className="money mt-1 block text-xs font-bold text-[var(--dim)]">
                      {fmt(total)}
                      {item.assignments.length === 0 && total > 0 && (
                        <span className="ml-1.5 font-bold text-[var(--flag-text)]">
                          not assigned
                        </span>
                      )}
                    </span>
                  </th>
                  {columns.map((u) => {
                    const assignment = item.assignments.find((a) => a.userId === u.id);
                    if (!isEnabled(u.id)) {
                      return (
                        <td key={u.id} className={`${personColClass} text-center text-[var(--dim)] opacity-50`}>
                          —
                        </td>
                      );
                    }
                    if (!assignment) {
                      // The dash IS the control: tap it and this
                      // person joins this item, equal share.
                      return (
                        <td key={u.id} className={personColClass}>
                          <button type="button"
                            aria-label={`Include ${u.name} in ${itemLabel}`}
                            onClick={() => toggleInItem(index, u.id)}
                            className="grid h-10 w-full place-items-center rounded-[11px] text-lg font-semibold text-[var(--dim)] transition duration-150 hover:bg-[var(--field-hover)] active:scale-[0.96]">
                            —
                          </button>
                        </td>
                      );
                    }
                    const fixed = assignment.amountCents !== null;
                    return (
                      <td key={u.id} className={`${personColClass} relative`}
                        style={u.id === currentUserId
                          ? { backgroundColor: `${u.color}14` } : undefined}>
                        <span className="relative block">
                          <MoneyInput
                            ariaLabel={`${u.name} amount for ${itemLabel}`}
                            className={cellInputClass(fixed)}
                            valueCents={shares.get(u.id) ?? 0}
                            onChange={(cents) => setItemAmount(index, u.id, cents)} />
                          <button type="button"
                            aria-label={`Exclude ${u.name} from ${itemLabel}`}
                            onClick={() => toggleInItem(index, u.id)}
                            className="absolute -top-1.5 -right-1 grid h-[18px] min-h-[18px] w-[18px] place-items-center rounded-full bg-[var(--surface-2)] text-[var(--dim)] shadow-sm transition duration-150 active:scale-90">
                            <X size={10} strokeWidth={3} />
                          </button>
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}

            {realItems.length > 0 && mode === "items" && summaryRow(
              "Items", breakdown.subtotalCents,
              (id) => personByUser.get(id)?.itemsCents,
            )}
            {taxTipRow("Tax", taxCents, onTaxChange,
              (id) => mode === "items" ? personByUser.get(id)?.taxCents : undefined)}
            {taxTipRow("Tip", tipCents, onTipChange,
              (id) => mode === "items" ? personByUser.get(id)?.tipCents : undefined)}
            {showRemainder && summaryRow(
              remainderNet < 0 ? "Discount" : "Extra / fees",
              remainderNet,
              (id) => personByUser.get(id)?.remainderCents,
              <button type="button"
                aria-label="Use items total as the amount"
                onClick={() => onAmountChange(itemsTotal)}
                className="mt-0.5 inline-flex min-h-7 items-center rounded-full bg-[var(--surface-2)] px-2 text-[11px] font-bold whitespace-nowrap text-[var(--text)] transition duration-150 active:scale-[0.96]">
                Use items total
              </button>,
            )}

            {/* Total row: typing here fixes that person's total. */}
            <tr className={`${rowBorderClass} bg-[var(--surface-2)]`}>
              <th scope="row" className={`${firstColClass} bg-[var(--surface-2)]`}>
                <span className="block font-display font-extrabold text-[var(--text)]">Total</span>
                <AnimatedMoney cents={amountCents} format={fmt}
                  className="block text-xs font-medium text-[var(--dim)]" />
              </th>
              {columns.map((u) => {
                if (!isEnabled(u.id)) {
                  return (
                    <td key={u.id} className={`${personColClass} text-center text-[var(--dim)] opacity-50`}>
                      —
                    </td>
                  );
                }
                const fixed = mode === "custom" && lockedSplitIds.includes(u.id);
                return (
                  <td key={u.id} className={personColClass}
                    style={u.id === currentUserId
                      ? { backgroundColor: `${u.color}14` } : undefined}>
                    <MoneyInput
                      ariaLabel={`${u.name} total share`}
                      className={cellInputClass(fixed)}
                      valueCents={totals.get(u.id) ?? 0}
                      onChange={(cents) => setTotalAmount(u.id, cents)} />
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>

      {enabledIds.length > 0 && totalsSum !== amountCents && (
        <p role="alert" className="animate-error-in px-1 text-[13px] font-bold text-[var(--danger)]">
          {fmt(Math.abs(amountCents - totalsSum))}{" "}
          {totalsSum > amountCents ? "over" : "short"} — adjust a fixed amount
          or tap Equally.
        </p>
      )}
      {mode === "items" && breakdown.unassignedCents > 0 && (
        <p className="animate-error-in px-1 text-[13px] font-semibold text-[var(--flag-text)]">
          {fmt(breakdown.unassignedCents)} of items isn't assigned to anyone yet.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" className={btnXsClass} onClick={addItem}>
          <Plus size={14} /> Add Item
        </button>
        <button type="button" className={btnXsClass}
          aria-expanded={pasteOpen}
          onClick={() => setPasteOpen((open) => !open)}>
          Paste receipt lines
        </button>
      </div>
      <Collapse open={pasteOpen}>
        <div className="flex items-end gap-1.5">
          <div className="min-w-0 flex-1">
            <span className="mb-[5px] block text-[13px] font-semibold text-[var(--field-label)]" onClick={focusFieldControl}>
              Paste lines to auto-itemize
            </span>
            <textarea aria-label="Paste lines to auto-itemize" rows={3}
              className={`${textareaClass} resize-none`}
              value={pasteText} onChange={(e) => setPasteText(e.target.value)} />
          </div>
          <button type="button" className={btnXsClass} onClick={autoItemize}
            disabled={pasteText.trim() === ""}>
            Auto-itemize
          </button>
        </div>
      </Collapse>
    </div>
  );
}
