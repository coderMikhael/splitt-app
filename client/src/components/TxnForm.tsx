// The ONE form. Every intake (describe / photo / voice / statement / manual)
// fills this same draft; saving is the only decision, and it is the user's.
// Layout: attachment on top (consistent with transaction detail),
// then type segmented, compact Date | Amount, Vendor, Categories,
// Payments collapse-line, and the ONE itemization table where all
// splitting happens (SplitEditor: tap a name to enable, type an
// amount to fix it, the rest redistributes). Note, flag, and the
// Delete | Cancel + Submit/Save footer close the form.
// Categories are a search/multi-select/create field (CategoryField).
import { useMemo, useRef, useState } from "react";
import { Flag, Paperclip, Plus, X } from "lucide-react";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { splitPeople, type State, type Transaction, type TxnType } from "../lib/types";
import {
customSplit, evenSplit, itemIsCustom, itemTotalCents, itemisedSplit,
} from "../lib/money";
import { AttachmentViewer } from "./AttachmentViewer";
import { cleanAttachmentName } from "../lib/attachmentName";
import {
Field, MoneyInput, Segmented, SwitchRow, focusFieldControl,
FormFooter, btnXsClass, errorClass, inputClass,
  useAutoVanish
} from "./ui";
import { staggerStyle, useScreenVars } from "./motion";
import { splitKind } from "./SplitTable";
import { CategoryField } from "./CategoryField";
import {
SplitEditor, blankItem, type DraftItem, type SplitMode,
} from "./SplitEditor";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

export interface TxnDraft {
  id: number | null;
  type: TxnType;
  date: string;
  merchant: string;
  amountCents: number;
  taxCents: number;
  tipCents: number;
  /** Ordered; first selected is primary (shown in rows, used for grouping). */
  categoryIds: number[];
  paidById: number | null;
  paymentMethodId: number | null;
  source: Transaction["source"];
  note: string;
  needsReview: boolean;
  duplicateOk: boolean;
  splitUserIds: number[];
  splitMode: SplitMode;
  /** Exact cents per person in Custom mode; must sum to the total. */
  customSplits: Record<number, number>;
  /** People whose total was typed in the table (fixed); the remainder
   *  redistributes equally over the other enabled people. */
  lockedSplitIds: number[];
  items: DraftItem[];
  /** Hold checks from intake extraction; cleared by fixing the form. */
  holds: string[];
  /** New attachments to upload on save. */
  newAttachments: Array<{ name: string; mimeType: string; dataBase64: string }>;
  /** Attachments already saved (preview; remove by id). */
  existingAttachments: Array<{ id: number; name: string; mimeType: string; url: string }>;
  removeAttachmentIds: number[];
}

const todayIso = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const blankDraft = (
  type: TxnType = "expense",
  paidById: number | null = null,
): TxnDraft => ({
  // A new entry is dated today unless the person changes it —
  // never a blank mm/dd/yyyy they have to fill in first.
  id: null, type, date: todayIso(), merchant: "", amountCents: 0, taxCents: 0, tipCents: 0,
  categoryIds: [], paidById, paymentMethodId: null, source: "manual",
  note: "", needsReview: false, duplicateOk: false, splitUserIds: [],
  // By items is the default split method, with one blank row to fill in.
  splitMode: "items",
  customSplits: {}, lockedSplitIds: [],
  items: type === "expense" ? [blankItem()] : [], holds: [],
  newAttachments: [], existingAttachments: [], removeAttachmentIds: [],
});

export const draftFromTransaction = (t: Transaction): TxnDraft => {
  // Open on the method that actually produced the saved split, so editing
  // never silently recalculates custom amounts from items (or vice versa).
  const kind = splitKind(t.items, t.taxCents, t.tipCents, t.amountCents, t.splits);
  const splitMode: SplitMode =
    kind === "custom" ? "custom"
    : kind === "equal" ? "even"
    : "items";
  return {
    id: t.id, type: t.type, date: t.date, merchant: t.merchant,
    amountCents: t.amountCents, taxCents: t.taxCents, tipCents: t.tipCents,
    categoryIds: t.categoryIds,
    paidById: t.paidById, paymentMethodId: t.paymentMethodId,
    source: t.source, note: t.note, needsReview: t.needsReview, duplicateOk: t.duplicateOk,
    // Selected people: everyone in the saved split, plus anyone only
    // assigned to an item (split not locked in yet).
    splitUserIds: [...new Set([
      ...t.splits.map((s) => s.userId),
      ...t.items.flatMap((i) => i.assignments.map((a) => a.userId)),
    ])],
    splitMode,
    customSplits: Object.fromEntries(t.splits.map((s) => [s.userId, s.amountCents])),
    lockedSplitIds: [],
    holds: [],
    items: t.items.length > 0
      ? t.items.map((i) => ({
          name: i.name, quantity: 1, unitCents: i.quantity * i.unitCents,
          assignments: i.assignments,
        }))
      : splitMode === "items" ? [blankItem()] : [],
    newAttachments: [],
    existingAttachments: t.attachments,
    removeAttachmentIds: [],
  };
};

/** Resolve the draft's split mode into concrete per-person cents. */
export function draftSplits(draft: TxnDraft): Array<{ userId: number; amountCents: number }> {
  if (draft.type === "income") {
    const owner = draft.splitUserIds[0] ?? draft.paidById;
    return owner === null || owner === undefined
      ? [] : [{ userId: owner, amountCents: draft.amountCents }];
  }
  if (draft.splitMode === "items") {
    const realItems = draft.items.filter(
      (i) => i.name.trim() !== "" || i.unitCents > 0,
    );
    if (realItems.length > 0) {
      // Reconciled to the charged total: items + tax + tip differences
      // (discounts/fees) spread proportionally, exact to the cent.
      return [...itemisedSplit(
        realItems, draft.taxCents, draft.tipCents, draft.amountCents,
      ).entries()].map(([userId, amountCents]) => ({ userId, amountCents }));
    }
    // Nothing itemised yet: the selected people share equally.
    const people = [...new Set([
      ...draft.splitUserIds,
      ...draft.items.flatMap((i) => i.assignments.map((a) => a.userId)),
    ])];
    if (people.length > 0) {
      return [...evenSplit(people, draft.amountCents).entries()]
        .map(([userId, amountCents]) => ({ userId, amountCents }));
    }
    return [];
  }
  if (draft.splitMode === "custom") {
    // Custom totals belong to the selected people only — someone
    // toggled out of the split must not reappear via an old item
    // assignment with a $0 row.
    const people = [...new Set(draft.splitUserIds)];
    const fixed = new Map(
      draft.lockedSplitIds
        .filter((id) => people.includes(id))
        .map((id) => [id, draft.customSplits[id] ?? 0]),
    );
    if (fixed.size === 0) {
      return people.map((userId) => ({
        userId, amountCents: draft.customSplits[userId] ?? 0,
      }));
    }
    return [...customSplit(people, fixed, draft.amountCents).shares.entries()]
      .map(([userId, amountCents]) => ({ userId, amountCents }));
  }
  return [...evenSplit(draft.splitUserIds, draft.amountCents).entries()]
    .map(([userId, amountCents]) => ({ userId, amountCents }));
}

export function TxnForm({
  state, initial, onSave, onCancel, onDelete, saving, currentUserId = -1,
}: {
  state: State;
  initial: TxnDraft;
  currentUserId?: number;
  onSave: (draft: TxnDraft) => void;
  onCancel?: () => void;
  onDelete?: () => void;
  saving: boolean;
}) {
  const [draft, setDraft] = useState<TxnDraft>(initial);
  const typeVars = useScreenVars(["expense", "income", "transfer"] as const, draft.type);
  const [formError, setFormError] = useState("");
  useAutoVanish(formError, () => setFormError(""));
  const set = (patch: Partial<TxnDraft>) => {
    setFormError("");
    setDraft((d) => ({ ...d, ...patch }));
  };
  // An empty form must never save a blank flagged entry: name the
  // missing pieces next to Submit instead of creating junk.
  const submit = () => {
    const missing: string[] = [];
    if (!draft.merchant.trim()) {
      missing.push(draft.type === "transfer" ? "who it is between" : "a vendor / name");
    }
    if (draft.amountCents <= 0) missing.push("an amount above $0");
    if (!draft.date) missing.push("a date");
    if (missing.length > 0) {
      setFormError(`Add ${missing.join(", ")} before saving.`);
      return;
    }
    onSave(draft);
  };
  // Developer is never payer or in a split — out of every picker.
  const users = splitPeople(state.users).filter((u) => u.active);
  const splits = useMemo(() => draftSplits(draft), [draft]);
  const splitTotal = splits.reduce((sum, s) => sum + s.amountCents, 0);
  // Totals invariant: a non-empty split must sum to the total exactly.
  // Typed (fixed) amounts on an item stay exact and the remainder
  // redistributes, so an item only breaks when fixed amounts exceed
  // it, or everyone is fixed and they don't cover it.
  const itemsImbalanced = draft.splitMode === "items" && draft.items.some((item) => {
    if (!itemIsCustom(item)) return false;
    const fixedTotal = item.assignments
      .reduce((s, a) => s + (a.amountCents ?? 0), 0);
    const hasUnfixed = item.assignments.some((a) => a.amountCents == null);
    return fixedTotal > itemTotalCents(item)
      || (!hasUnfixed && fixedTotal !== itemTotalCents(item));
  });
  const invariantBroken = itemsImbalanced
    || (splits.length > 0 && splitTotal !== draft.amountCents);

  const attachmentRef = useRef<HTMLInputElement>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const method = state.paymentMethods.find((m) => m.id === draft.paymentMethodId);
  // Preview filters methods to the payer's own; keep the selected one and
  // unowned methods visible, and fall back to all when the payer has none.
  const ownedMethods = state.paymentMethods.filter(
    (m) => (m.active || m.id === draft.paymentMethodId)
      && (m.ownerId === draft.paidById || m.ownerId === null || m.id === draft.paymentMethodId),
  );
  const methodOptions = ownedMethods.length > 0
    ? ownedMethods
    : state.paymentMethods.filter((m) => m.active || m.id === draft.paymentMethodId);

  const onAttachments = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const uploads = await Promise.all(Array.from(files).map(async (file) => {
      const { dataBase64, mimeType } = await fileToBase64(file);
      return { name: file.name, mimeType: mimeType || file.type, dataBase64 };
    }));
    setDraft((d) => ({ ...d, newAttachments: [...d.newAttachments, ...uploads] }));
  };
  const shownAttachments = [
    ...draft.existingAttachments
      .filter((a) => !draft.removeAttachmentIds.includes(a.id))
      .map((a) => ({ ...a, dataBase64: null as string | null, savedId: a.id as number | null })),
    ...draft.newAttachments.map((a, i) => ({
      id: -1 - i, name: a.name, mimeType: a.mimeType, url: "",
      dataBase64: a.dataBase64 as string | null, savedId: null as number | null,
    })),
  ];

  const personOptions = () => (
    <>
      <option value=""></option>
      {users.map((u) => (
        <option key={u.id} value={u.id}>{u.name}{u.hasAccount ? "" : " (no account)"}</option>
      ))}
    </>
  );
  const methodSelect = (label: string) => (
    <Field label={label}>
      <select aria-label={label} className={inputClass}
        value={draft.paymentMethodId ?? ""}
        onChange={(e) => set({ paymentMethodId: e.target.value ? Number(e.target.value) : null })}>
        <option value="">No method</option>
        {methodOptions.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}{m.last4 ? ` ••${m.last4}` : ""}{m.active ? "" : " (inactive)"}
          </option>
        ))}
      </select>
    </Field>
  );
  const compactLabel = "mb-1 block text-[12px] font-semibold text-[var(--field-label)]";
  const compactInput = `${inputClass} !h-[38px] !min-h-[38px] px-2.5`;

  const attachmentStrip = (
    <div>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-[13px] font-bold text-[var(--text)]">
          Attachments{shownAttachments.length > 0 ? ` (${shownAttachments.length})` : ""}
        </strong>
        <input ref={attachmentRef} type="file" multiple
          accept="image/*,application/pdf" className="hidden"
          aria-label="Add attachments"
          onChange={(e) => {
            void onAttachments(e.target.files);
            e.target.value = "";
          }} />
        <button type="button" onClick={() => attachmentRef.current?.click()}
          className={btnXsClass}>
          <Plus size={14} /> Add
        </button>
      </div>
      {shownAttachments.length > 0 && (
        <div className="mt-3 flex gap-2.5 overflow-x-auto pb-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {shownAttachments.map((att, i) => (
            <figure key={`${att.savedId ?? "new"}-${i}`} style={staggerStyle(i)}
              className="animate-pop-in relative w-24 shrink-0 overflow-hidden rounded-[12px] border border-[var(--field-border)]">
              <button type="button" onClick={() => setViewerIndex(i)}
                aria-label={`Open ${cleanAttachmentName(att.name, i)}`}
                className="block w-full">
                {att.mimeType.startsWith("image/") ? (
                  <img alt={cleanAttachmentName(att.name, i)}
                    src={att.dataBase64
                      ? `data:${att.mimeType};base64,${att.dataBase64}`
                      : att.url}
                    className="h-[72px] w-full bg-[var(--surface-2)] object-cover" />
                ) : (
                  <span className="grid h-[72px] w-full place-items-center bg-[var(--surface-2)] text-[var(--dim)]">
                    <Paperclip size={20} />
                  </span>
                )}
              </button>
              <figcaption className="truncate px-1.5 py-1 text-[11px] font-medium text-[var(--dim)]">
                {cleanAttachmentName(att.name, i)}
              </figcaption>
              <button type="button" aria-label={`Remove ${cleanAttachmentName(att.name, i)}`}
                onClick={() => {
                  if (att.savedId !== null) {
                    set({ removeAttachmentIds: [...draft.removeAttachmentIds, att.savedId] });
                  } else {
                    const newIndex = i - draft.existingAttachments
                      .filter((a) => !draft.removeAttachmentIds.includes(a.id)).length;
                    set({
                      newAttachments: draft.newAttachments
                        .filter((_, j) => j !== newIndex),
                    });
                  }
                }}
                className="absolute top-1 right-1 grid h-6 min-h-6 w-6 place-items-center rounded-full bg-black/55 text-white transition active:scale-90">
                <X size={12} strokeWidth={3} />
              </button>
            </figure>
          ))}
        </div>
      )}
    </div>
  );

  const fieldsColumn = (
    <div className="animate-row-in space-y-4" style={staggerStyle(0)}>
      {attachmentStrip}
      <Segmented
        label="Transaction type"
        value={draft.type}
        onChange={(type) => set({ type })}
        options={[
          { value: "expense", label: "Expense" },
          { value: "income", label: "Income" },
          { value: "transfer", label: "Transfer" },
        ]}
      />
      <div className="grid grid-cols-[1.15fr_1fr] gap-3">
        <div className="block min-w-0">
          <span className={compactLabel} onClick={focusFieldControl}>Date</span>
          <input aria-label="Date" type="date" className={compactInput}
            value={draft.date}
            onChange={(e) => set({ date: e.target.value })} />
        </div>
        <div className="block min-w-0">
          <span className={compactLabel} onClick={focusFieldControl}>Amount ($)</span>
          <MoneyInput ariaLabel="Amount"
            className={`${compactInput} money text-right tabular-nums`}
            valueCents={draft.amountCents}
            onChange={(amountCents) => set({ amountCents })} />
        </div>
      </div>
      <div className="block min-w-0">
        <span className={compactLabel} onClick={focusFieldControl}>
          {draft.type === "income" ? "Income Source" : draft.type === "transfer" ? "Label" : "Vendor"}
        </span>
        <input {...FIELDS.saveTransaction.merchant} aria-label="Merchant"
          className={compactInput} value={draft.merchant}
          list="vendor-suggestions" autoComplete="off"
          onChange={(e) => set({ merchant: e.target.value })} />
        <datalist id="vendor-suggestions">
          {[...new Set(state.transactions.map((t) => t.merchant).filter(Boolean))].map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      {draft.type !== "transfer" && (
        <CategoryField
          categories={state.categories.filter(
            (c) => c.active || draft.categoryIds.includes(c.id),
          )}
          selectedIds={draft.categoryIds}
          actorId={currentUserId}
          onChange={(categoryIds) => set({ categoryIds })}
        />
      )}
      {draft.type === "income" && (
        <div key="income" className="animate-screen-in grid grid-cols-2 gap-3" style={typeVars}>
          <Field label="Received by">
            <select aria-label="Received by" className={compactInput}
              value={draft.paidById ?? ""}
              onChange={(e) => set({ paidById: e.target.value ? Number(e.target.value) : null })}>
              {personOptions()}
            </select>
          </Field>
          {methodSelect("Received in")}
        </div>
      )}
      {draft.type === "transfer" && (
        <div key="transfer" className="animate-screen-in grid grid-cols-2 gap-3" style={typeVars}>
          <Field label="From">
            <select aria-label="From" className={compactInput}
              value={draft.paidById ?? ""}
              onChange={(e) => set({ paidById: e.target.value ? Number(e.target.value) : null })}>
              {personOptions()}
            </select>
          </Field>
          {methodSelect("From Method")}
          <Field label="To">
            <select aria-label="To" className={compactInput}
              value={draft.splitUserIds[0] ?? ""}
              onChange={(e) => set({
                splitUserIds: e.target.value ? [Number(e.target.value)] : [],
                splitMode: "even",
              })}>
              {personOptions()}
            </select>
          </Field>
        </div>
      )}
      {draft.type === "expense" && (
        <div key="expense" className="animate-screen-in grid grid-cols-2 gap-3" style={typeVars}>
          <div className="block min-w-0">
            <span className={compactLabel} onClick={focusFieldControl}>Paid By</span>
            <select aria-label="Paid by" className={compactInput}
              value={draft.paidById ?? ""}
              onChange={(e) => {
                const paidById = e.target.value ? Number(e.target.value) : null;
                const keepMethod = method
                  && (method.ownerId === paidById || method.ownerId === null);
                set({ paidById, paymentMethodId: keepMethod ? draft.paymentMethodId : null });
              }}>
              {personOptions()}
            </select>
          </div>
          <div className="block min-w-0">
            <span className={compactLabel} onClick={focusFieldControl}>Method</span>
            <select aria-label="Method" className={compactInput}
              value={draft.paymentMethodId ?? ""}
              onChange={(e) => set({
                paymentMethodId: e.target.value ? Number(e.target.value) : null,
              })}>
              <option value="">No method</option>
              {methodOptions.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}{m.last4 ? ` ••${m.last4}` : ""}{m.active ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="block min-w-0">
        <span className={compactLabel} onClick={focusFieldControl}>Note</span>
        <input {...FIELDS.saveTransaction.note} aria-label="Note"
          className={compactInput} value={draft.note}
          onChange={(e) => set({ note: e.target.value })} />
      </div>
      <SwitchRow label="Flag for review"
        checked={draft.needsReview}
        onChange={(needsReview) => set({ needsReview })} />
    </div>
  );

  const splitColumn = draft.type === "expense" ? (
    <div className="animate-row-in flex flex-col gap-3" style={staggerStyle(1)}>
      <SplitEditor
        users={users}
        currentUserId={currentUserId}
        payerId={draft.paidById}
        merchant={draft.merchant}
        amountCents={draft.amountCents}
        mode={draft.splitMode}
        items={draft.items}
        onItemsChange={(items) => set({ items })}
        taxCents={draft.taxCents}
        tipCents={draft.tipCents}
        onTaxChange={(taxCents) => set({ taxCents })}
        onTipChange={(tipCents) => set({ tipCents })}
        onAmountChange={(amountCents) => set({ amountCents })}
        splitUserIds={draft.splitUserIds}
        customSplits={draft.customSplits}
        lockedSplitIds={draft.lockedSplitIds}
        onSplitChange={(splitUserIds, customSplits, lockedSplitIds) =>
          set({ splitUserIds, customSplits, lockedSplitIds })}
        onModeChange={(splitMode) => set({
          splitMode,
          items: splitMode === "items" && draft.items.length === 0
            ? [blankItem()] : draft.items,
        })}
      />
      {itemsImbalanced && (
        <p role="alert" className={errorClass}>
          Fixed amounts on an item add up to more than the item —
          adjust one, or tap Equally to start over.
        </p>
      )}
    </div>
  ) : null;

  const viewerAtt = viewerIndex !== null ? shownAttachments[viewerIndex] : undefined;

  return (
    <div className="space-y-4">
      {draft.holds.length > 0 && (
        <div className="animate-toast-in rounded-[14px] border border-[var(--flag-border)] bg-[var(--flag-bg)] px-3 py-2.5">
          <p className="flex items-center gap-2 text-[13px] font-bold text-[var(--flag-text)]">
            <Flag size={14} /> Check before saving
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm font-medium text-[var(--flag-text)]">
            {draft.holds.map((hold, hi) => (
              <li key={hold} className="animate-chip-in" style={staggerStyle(hi)}>{hold}</li>
            ))}
          </ul>
        </div>
      )}
      {/* Desktop: fields left (2), split table right (3). */}
      <div className="space-y-5 lg:grid lg:grid-cols-5 lg:items-start lg:gap-8 lg:space-y-0">
        <div className="lg:col-span-2">{fieldsColumn}</div>
        {splitColumn && <div className="lg:col-span-3">{splitColumn}</div>}
      </div>
      {formError && <p role="alert" className={`${errorClass} sticky bottom-3 z-10 shadow-sm`}>{formError}</p>}
      <FormFooter
        onCancel={onCancel}
        submitLabel={draft.id === null ? "Submit" : "Save"} busy={saving}
        onSubmit={submit}
        disabled={saving || invariantBroken}
        left={onDelete ? (
          <button type="button" onClick={onDelete}
            className="inline-flex min-h-9 items-center rounded-full bg-[var(--field-danger-bg)] px-3 text-[12.5px] font-semibold text-[var(--field-danger-ink)] transition duration-150 active:scale-[0.96] min-[820px]:min-h-[30px]">
            Delete
          </button>
        ) : undefined}
      />
      {viewerAtt && (
        <AttachmentViewer
          attachment={{
            name: viewerAtt.name,
            mimeType: viewerAtt.mimeType,
            url: viewerAtt.dataBase64
              ? `data:${viewerAtt.mimeType};base64,${viewerAtt.dataBase64}`
              : viewerAtt.url,
          }}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </div>
  );
}
