// Config sheets: card detail, payment method, category (same UI).
import { Fragment, useMemo, useState } from "react";
import { Ban, Check, Search, Trash2 } from "lucide-react";
import { api } from "../../api";
import { actionFields } from "@hatch/space-sdk/fields";
import type { Actions } from "../../../../server/src/actions";
import { splitPeople, type Category, type PaymentMethod, type State, type User } from "../../lib/types";
import { fmt, userById } from "../../lib/money";
import {
  CategoryIcon, Field, FormFooter, Pagination, Sheet, SwitchRow,
  errorClass, inputClass, searchIcons, searchInputClass, searchWrapClass,
  useAutoVanish
} from "../../components/ui";
import { HoldToConfirm, staggerStyle } from "../../components/motion";
import {
  VERB_STYLES, formatLogTime, logDisplayId, logVerb, parseLogChanges,
} from "../../lib/logs";
import { LogChanges } from "../../components/LogChanges";
import {
  CARD_COLORS, CARD_ICON_OPTIONS, CardFace, cardBackground, PencilIcon, STYLE_ICONS, cardIdLabel, cardSubLine,
} from "./Card";

const FIELDS = actionFields<typeof Actions>();

export function CardDetailSheet({ state, currentUser, method, onClose, onEdit, onReplace, onChanged }: {
  state: State; currentUser: User; method: PaymentMethod;
  onClose: () => void; onEdit: () => void; onReplace: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const owner = userById(state.users, method.ownerId);
  const replacement = state.paymentMethods.find((m) => m.id === method.replacedById);
  const replaces = state.paymentMethods.find((m) => m.replacedById === method.id);
  const logs = state.logs.filter(
    (l) => l.entityType === "payment_method" && l.entityId === method.id,
  );
  const cardTxns = state.transactions
    .filter((t) => t.paymentMethodId === method.id)
    .sort((a, b) => b.date.localeCompare(a.date));
  const lastTxn = cardTxns.find((t) => t.date);

  const toggleActive = async () => {
    setBusy(true);
    setError("");
    try {
      if (method.active) {
        await api.deactivatePaymentMethod({ actorId: currentUser.id, id: method.id });
      } else {
        await api.savePaymentMethod({
          actorId: currentUser.id, id: method.id, ownerId: method.ownerId,
          label: method.label, last4: method.last4,
          color: method.color, styleIcon: method.styleIcon, aliases: method.aliases,
          reconcilable: method.reconcilable, active: true,
        });
      }
      onChanged();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update — try again.");
      setBusy(false);
    }
  };

  return (
    <Sheet title={method.label} onClose={onClose} fit>
      <div className="space-y-4">
        <div className="mx-auto w-full max-w-[430px]" style={{ boxShadow: "var(--shadow-card)" }}>
          <CardFace label={method.label} last4={method.last4} color={method.color}
            styleIcon={method.styleIcon} owner={owner}
            dimmed={!method.active}
            idLabel={cardIdLabel(method)} subLine={cardSubLine(state, method)} />
        </div>

        <div className="flex gap-2">
          <button type="button" onClick={onEdit}
            className="min-h-11 flex-1 rounded-full bg-[var(--field-dark)] text-sm font-bold text-[var(--on-field-dark)] transition active:scale-95">
            Edit
          </button>
          <button type="button" onClick={onReplace}
            className="min-h-11 flex-1 rounded-full bg-[var(--field-subtle)] text-sm font-bold text-[var(--field-ink)] transition active:scale-95">
            Replace
          </button>
          {method.active ? (
            <HoldToConfirm onConfirm={() => void toggleActive()} disabled={busy}
              ariaLabel={`Archive ${method.label}`}
              className="min-h-11 flex-1 rounded-full bg-[var(--field-danger-bg)] text-sm font-bold text-[var(--field-danger-ink)] disabled:opacity-40">
              {busy ? "…" : "Hold to archive"}
            </HoldToConfirm>
          ) : (
            <button type="button" onClick={() => void toggleActive()} disabled={busy}
              className="min-h-11 flex-1 rounded-full bg-[var(--field-danger-bg)] text-sm font-bold text-[var(--field-danger-ink)] transition active:scale-95 disabled:opacity-40">
              {busy ? "…" : "Restore"}
            </button>
          )}
        </div>
        {error && <p role="alert" className={errorClass}>{error}</p>}

        <div className="flex items-center gap-3.5 rounded-2xl bg-[var(--surface-2)] px-5 py-4">
          <span className="font-display text-2xl font-extrabold text-[var(--text)]">
            {cardTxns.length}
          </span>
          <span className="min-w-0 flex-1 text-sm text-[var(--dim)]">
            {cardTxns.length === 1 ? "transaction" : "transactions"} on this card
            {lastTxn && (
              <span className="block truncate">
                Last: {lastTxn.merchant || "Untitled"} · {lastTxn.date}
              </span>
            )}
          </span>
          <span className="flex shrink-0 flex-col items-end gap-1.5">
            <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 text-xs font-bold text-[var(--field-label)]">
              {method.reconcilable ? "Reconcilable" : "Not reconcilable"}
            </span>
            {!method.active && (
              <span className="rounded-full bg-[var(--flag-bg)] px-2.5 py-1 text-xs font-bold text-[var(--flag-text)]">
                {replacement ? `Replaced by ${replacement.label}` : "Archived"}
              </span>
            )}
          </span>
        </div>
        {replaces && (
          <p className="text-sm text-[var(--dim)]">
            Replaces {replaces.label}{replaces.last4 ? ` ••${replaces.last4}` : ""}.
          </p>
        )}

        {cardTxns.length > 0 && (
          <div>
            <h3 className="font-display mb-2 text-sm font-bold text-[var(--text)]">
              Latest transactions
            </h3>
            <div className="overflow-hidden rounded-[var(--radius)] border border-[var(--field-border)]">
              {cardTxns.slice(0, 5).map((t, i) => (
                <div key={t.id} style={staggerStyle(i)}
                  className={`animate-fade flex items-center gap-3.5 px-5 py-4 ${i > 0 ? "border-t border-[var(--field-border)]" : ""}`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-[var(--text)]">
                      {t.merchant || "Untitled"}
                    </span>
                    <span className="block text-[13px] text-[var(--dim)]">{t.date || "No date"}</span>
                  </span>
                  <span className="money shrink-0 font-bold text-[var(--text)]">
                    {t.type === "income" ? "+" : "−"}{fmt(t.amountCents)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div>
          <h3 className="font-display mb-2 text-sm font-bold text-[var(--text)]">
            Card logs
          </h3>
          {logs.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">No logs</p>
          ) : (
            <div className="overflow-hidden rounded-[var(--radius)] border border-[var(--field-border)]">
              {logs.map((log, i) => (
                <div key={log.id} style={staggerStyle(i)} className={`animate-fade px-5 py-4 ${i > 0 ? "border-t border-[var(--field-border)]" : ""}`}>
                  <p className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2">
                      <span className="rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide"
                        style={{
                          backgroundColor: VERB_STYLES[logVerb(log)].bg,
                          color: VERB_STYLES[logVerb(log)].fg,
                        }}>
                        {logVerb(log)}
                      </span>
                      <span className="font-mono text-xs font-semibold text-[var(--dim)]">
                        {logDisplayId(log)}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-[var(--dim)]">
                      {formatLogTime(log.createdAt)}
                    </span>
                  </p>
                  <p className="mt-1 text-sm text-[var(--dim)]">{log.actor} · {log.detail}</p>
                  {parseLogChanges(log).length > 0 && (
                    <div className="mt-2">
                      <LogChanges changes={parseLogChanges(log)} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export function MethodSheet({ state, currentUser, method, replacing = false, onClose, onSaved }: {
  state: State; currentUser: User; method: PaymentMethod | null;
  replacing?: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [label, setLabel] = useState(replacing ? "" : method?.label ?? "");
  const [last4, setLast4] = useState(replacing ? "" : method?.last4 ?? "");
  const [ownerId, setOwnerId] = useState<number | null>(
    method?.ownerId ?? currentUser.id,
  );
  const [color, setColor] = useState(method?.color ?? CARD_COLORS[0]?.color ?? "#1B2436");
  const [styleIcon, setStyleIcon] = useState(method?.styleIcon ?? "");
  // Aliases stay stored for intake matching but are not edited here.
  const aliases = method?.aliases ?? "";
  const [reconcilable, setReconcilable] = useState(method?.reconcilable ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));

  const save = async () => {
    if (!label.trim()) { setError("Give it a name first."); return; }
    const clash = state.paymentMethods.find((m) =>
      m.id !== method?.id && m.active
      && m.label.trim().toLowerCase() === label.trim().toLowerCase());
    if (clash) {
      setError(`“${clash.label}” already exists — names must be unique.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (replacing && method) {
        await api.replacePaymentMethod({
          actorId: currentUser.id, id: method.id, label, last4, color, styleIcon, aliases, reconcilable,
        });
      } else {
        await api.savePaymentMethod({
          actorId: currentUser.id, id: method?.id ?? null, ownerId, label,
          last4, color, styleIcon, aliases, reconcilable,
          active: method?.active ?? true,
        });
      }
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save — try again.");
      setBusy(false);
    }
  };

  return (
    <Sheet title={replacing ? `Replace ${method?.label ?? "card"}` : method ? "Edit Card" : "Add Card"}
      onClose={onClose} fit>
      <div className="space-y-[18px]">
        {/* Live preview: name, last 4, colour and owner land on the
            card as you type, exactly where they'll sit when saved. */}
        <div className="mx-auto w-full max-w-[430px]" aria-hidden>
          <CardFace label={label.trim() || "Card Name"} last4={last4} color={color}
            styleIcon={styleIcon}
            owner={userById(state.users, replacing ? method?.ownerId ?? null : ownerId)}
            idLabel={method && !replacing ? cardIdLabel(method) : undefined} />
        </div>
        {/* Colour and icon are separate pickers: plain colours
            only here, icons only below — neither changes the other. */}
        <Field label="Color">
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="Card color">
            {CARD_COLORS.map((option, oi) => {
              const selected = color === option.color;
              return (
                <button key={option.label} type="button"
                  aria-label={`Color ${option.label}`} aria-pressed={selected}
                  onClick={() => setColor(option.color)}
                  className="animate-pop-in h-11 rounded-[14px] transition active:scale-95"
                  style={{
                    ...staggerStyle(oi),
                    ...cardBackground(option.color),
                    boxShadow: selected
                      ? `0 0 0 3px var(--surface), 0 0 0 5.5px ${option.color}99` : undefined,
                  }} />
              );
            })}
          </div>
        </Field>
        <Field label="Icon">
          <div className="grid grid-cols-5 gap-2" role="group" aria-label="Card icon">
            {CARD_ICON_OPTIONS.map((option, oi) => {
              const Icon = STYLE_ICONS[option.icon] ?? Ban;
              const selected = styleIcon === option.icon;
              return (
                <button key={option.label} type="button"
                  aria-label={`Icon ${option.label}`} aria-pressed={selected}
                  onClick={() => setStyleIcon(option.icon)}
                  style={staggerStyle(oi)}
                  className={`animate-pop-in grid h-11 place-items-center rounded-[14px] transition active:scale-95 ${
                    selected
                      ? "bg-[var(--field-dark)] text-[var(--on-field-dark)]"
                      : "bg-[var(--field-subtle)] text-[var(--field-ink)]"
                  }`}>
                  <span key={selected ? "on" : "off"} className={selected ? "animate-icon-pop grid place-items-center" : "grid place-items-center"}>
                    <Icon size={19} aria-hidden />
                  </span>
                </button>
              );
            })}
          </div>
        </Field>
        <Field label="Name">
          <input {...FIELDS.savePaymentMethod.label} aria-label="Payment method name" className={inputClass} value={label}
            autoComplete="off" autoCorrect="off"
            onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Last 4">
            <input {...FIELDS.savePaymentMethod.last4} aria-label="Last 4 digits" className={inputClass} inputMode="numeric"
              value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ""))} />
          </Field>
          {!replacing && (
            <Field label="Owner">
              <select aria-label="Owner" className={inputClass} value={ownerId ?? ""}
                onChange={(e) => setOwnerId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">Shared</option>
                {splitPeople(state.users).filter((u) => u.active).map((u) => (
                  <option key={u.id} value={u.id}>{u.name}{u.hasAccount ? "" : " (no account)"}</option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <SwitchRow label="Reconcilable"
          checked={reconcilable} onChange={setReconcilable} />
        {error && <p role="alert" className={`${errorClass} sticky bottom-3 z-10 shadow-lg`}>{error}</p>}
        <FormFooter onCancel={onClose} onSubmit={() => void save()} disabled={busy}
          submitLabel={replacing ? "Replace card" : "Save"} busy={busy} />
        {method && !replacing && (
          <button type="button"
            onClick={() => void api.deletePaymentMethod({ actorId: currentUser.id, id: method.id }).then(onSaved)}
            className="flex w-full items-center justify-center gap-1.5 py-2 text-sm font-bold text-[var(--danger)]">
            <Trash2 size={15} /> Delete payment method
          </button>
        )}
      </div>
    </Sheet>
  );
}

export function CategorySheet({ state, currentUser, category, onClose, onSaved }: {
  state: State; currentUser: User; category: Category | null;
  onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(category?.name ?? "");
  const [icon, setIcon] = useState(category?.icon ?? "tag");
  const [color, setColor] = useState(category?.color ?? "#FF6B1A");
  const aliases = category?.aliases ?? "";
  // Icon/color open a proper picker sheet (industry pattern:
  // searchable icon grid / colour swatches in their own surface),
  // never expanding inside the form and pushing it around.
  const [picker, setPicker] = useState<"icon" | "color" | null>(null);
  const openPicker = (which: "icon" | "color") => setPicker(which);
  const [iconSearch, setIconSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useAutoVanish(error, () => setError(""));
  const [logPage, setLogPage] = useState(1);
  const [logPerPage, setLogPerPage] = useState(5);
  const txnCount = category
    ? state.transactions.filter(
        (t) => t.categoryIds.includes(category.id),
      ).length
    : 0;
  const auditLogs = category
    ? state.logs.filter((l) => l.entityType === "category" && l.entityId === category.id)
    : [];
  const pagedLogs = auditLogs.slice((logPage - 1) * logPerPage, logPage * logPerPage);

  const usedBy = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of state.categories) {
      if (c.id !== category?.id) map.set(c.icon, c.name);
    }
    return map;
  }, [state.categories, category?.id]);
  const icons = searchIcons(iconSearch);

  const save = async () => {
    if (!name.trim()) { setError("Give it a name first."); return; }
    const clash = state.categories.find((c) =>
      c.id !== category?.id
      && c.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (clash) {
      setError(`A category named “${clash.name}” already exists — category names must be unique.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.saveCategory({
        actorId: currentUser.id, id: category?.id ?? null, name, icon, color, aliases,
        active: category?.active ?? true,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save — try again.");
      setBusy(false);
    }
  };

  const toggleActive = async () => {
    if (!category) return;
    setBusy(true);
    setError("");
    try {
      await api.saveCategory({
        actorId: currentUser.id, id: category.id, name: category.name,
        icon: category.icon, color: category.color, aliases: category.aliases,
        active: !category.active,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't update — try again.");
      setBusy(false);
    }
  };

  return (
    <Sheet fit
      title={category ? (
        <span className="flex items-center gap-2">
          {category.name}
          <span className="rounded-full bg-[var(--field-subtle)] px-2 py-0.5 text-xs font-bold text-[var(--field-label)]">
            {txnCount} {txnCount === 1 ? "txn" : "txns"}
          </span>
        </span>
      ) : "Add category"}
      onClose={onClose}>
      <div className="space-y-3">
        <div className="flex items-center gap-3 rounded-[20px] px-4 py-3 transition-colors duration-200"
          style={{ backgroundColor: `${color}2e` }}>
          <button type="button" aria-haspopup="dialog"
            aria-label="Edit category icon"
            onClick={() => openPicker("icon")}
            className="relative shrink-0 rounded-2xl transition active:scale-95">
            <CategoryIcon icon={icon} color={color} size={46} />
            <span aria-hidden className="absolute -right-1.5 -bottom-1.5 grid h-5 w-5 place-items-center rounded-full bg-[var(--field-dark)] text-[var(--on-field-dark)]">
              <PencilIcon />
            </span>
          </button>
          <span className="min-w-0 flex-1">
            <span className="font-display block truncate text-lg leading-tight font-extrabold text-[var(--text)]">
              {name.trim() || "New category"}
            </span>
            <span className="block text-sm font-semibold text-[var(--dim)]">
              {category
                ? `${txnCount} ${txnCount === 1 ? "entry" : "entries"}${category.active ? "" : " · Inactive"}`
                : ""}
            </span>
          </span>
          <button type="button" aria-haspopup="dialog"
            aria-label="Edit category color"
            onClick={() => openPicker("color")}
            className="h-10 w-10 shrink-0 rounded-full ring-2 ring-white/70 transition active:scale-95"
            style={{ backgroundColor: color }} />
        </div>
        <Field label="Name">
          <input {...FIELDS.saveCategory.name} aria-label="Category name" className={inputClass} value={name}
            autoComplete="off" autoCorrect="off"
            onChange={(e) => setName(e.target.value)} />
        </Field>
        {category && (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-[var(--dim)]">
              Status:{" "}
              <span className="font-bold text-[var(--field-ink)]">
                {category.active ? "Active" : "Inactive"}
              </span>
            </p>
            {category.active ? (
              <HoldToConfirm disabled={busy} onConfirm={() => void toggleActive()}
                ariaLabel={`Deactivate ${category.name}`}
                className="rounded-full bg-[var(--field-danger-bg)] px-3.5 py-1.5 text-sm font-bold text-[var(--field-danger-ink)] disabled:opacity-40">
                Hold to deactivate
              </HoldToConfirm>
            ) : (
              <button type="button" disabled={busy} onClick={() => void toggleActive()}
                className="rounded-full bg-[#dcf2e3] px-3.5 py-1.5 text-sm font-bold text-[#15803d] transition active:scale-95 disabled:opacity-40">
                Reactivate
              </button>
            )}
          </div>
        )}
        {category && (
          <div>
            <p className="mb-2 text-sm font-semibold text-[var(--field-label)]">
              Audit Logs ({auditLogs.length})
            </p>
            {auditLogs.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">
                No logs
              </p>
            ) : (
              <div className="overflow-hidden rounded-[14px] border border-[var(--field-border)]">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--field-border)] text-[13px] text-[var(--field-label)]">
                      <th className="px-3 py-2.5 font-semibold">ID</th>
                      <th className="px-3 py-2.5 font-semibold">Actor</th>
                      <th className="px-3 py-2.5 font-semibold">Action</th>
                      <th className="px-3 py-2.5 font-semibold">Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedLogs.map((log) => (
                      <Fragment key={log.id}>
                      <tr className="border-b border-[var(--field-border)] last:border-0">
                        <td className="px-3 py-2.5 font-mono text-[13px] font-semibold whitespace-nowrap text-[var(--field-ink)]">
                          {logDisplayId(log)}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-[var(--field-ink)]">{log.actor}</td>
                        <td className="px-3 py-2.5">
                          <span className="rounded-full px-2 py-0.5 text-[11px] font-bold tracking-wide whitespace-nowrap"
                            style={{
                              backgroundColor: VERB_STYLES[logVerb(log)].bg,
                              color: VERB_STYLES[logVerb(log)].fg,
                            }}>
                            {logVerb(log)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-[var(--dim)]">{log.detail}</td>
                      </tr>
                      {parseLogChanges(log).length > 0 && (
                        <tr className="border-b border-[var(--field-border)] last:border-0">
                          <td colSpan={4} className="px-3 py-2.5">
                            <LogChanges changes={parseLogChanges(log)} />
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
                <div className="border-t border-[var(--field-border)]">
                  <Pagination total={auditLogs.length} page={logPage} perPage={logPerPage}
                    onPage={setLogPage} onPerPage={setLogPerPage}
                    perPageOptions={[5, 10, 25]} />
                </div>
              </div>
            )}
          </div>
        )}
        {error && <p role="alert" className={`${errorClass} sticky bottom-3 z-10 shadow-lg`}>{error}</p>}
        <FormFooter onCancel={onClose} onSubmit={() => void save()} disabled={busy}
          submitLabel="Save" busy={busy} />
        {category && (
          <button type="button"
            onClick={() => void api.deleteCategory({ actorId: currentUser.id, id: category.id }).then(onSaved)}
            className="flex w-full items-center justify-center gap-1.5 py-2 text-sm font-bold text-[var(--danger)]">
            <Trash2 size={15} /> Delete category
          </button>
        )}
      </div>
      {picker === "icon" && (
        <Sheet fit title="Icon" onClose={() => setPicker(null)}>
          <div className={`${searchWrapClass} mb-3`}>
            <Search size={16} className="shrink-0 text-[var(--field-placeholder)]" />
            <input aria-label="Search icons"
              className={searchInputClass}
              value={iconSearch} onChange={(e) => setIconSearch(e.target.value)} />
          </div>
          {icons.length === 0 ? (
            <p className="text-sm text-[var(--dim)]">No icons match “{iconSearch}”.</p>
          ) : (
            <div className="grid max-h-[52dvh] grid-cols-5 gap-2 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-6">
              {icons.map((key, ii) => {
                const takenBy = usedBy.get(key);
                return (
                  <button key={key} type="button" disabled={takenBy !== undefined}
                    aria-label={takenBy ? `Icon ${key}, already used by ${takenBy}` : `Icon ${key}`}
                    aria-pressed={icon === key}
                    title={takenBy ? `Used by ${takenBy}` : key}
                    onClick={() => { setIcon(key); setPicker(null); }}
                    className={`animate-pop-in relative grid place-items-center rounded-[20px] py-2 transition active:scale-95 ${
                      takenBy ? "opacity-25" : ""
                    }`}
                    style={icon === key
                      ? { ...staggerStyle(ii), backgroundColor: `${color}30`, boxShadow: `inset 0 0 0 2px ${color}66` }
                      : staggerStyle(ii)}>
                    <CategoryIcon icon={key} color={color} size={44} />
                    {icon === key && (
                      <span aria-hidden className="animate-pop-in absolute top-1 right-1 grid h-5 w-5 place-items-center rounded-full text-white shadow-sm" style={{ backgroundColor: color }}>
                        <Check size={12} strokeWidth={3} />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </Sheet>
      )}
      {picker === "color" && (
        <Sheet fit title="Color" onClose={() => setPicker(null)}>
          <div className="grid grid-cols-6 gap-2.5" role="group" aria-label="Category colors">
            {[
              "#FF6B1A", "#F59E0B", "#EAB308", "#84CC16", "#16A34A", "#0D9488",
              "#06B6D4", "#2563EB", "#4F46E5", "#8B5CF6", "#EC4899", "#DC2626",
              "#78716C", "#44403C", "#0F766E", "#BE185D", "#7C3AED", "#0369A1",
            ].map((c, ci) => (
              <button key={c} type="button" aria-label={`Category color ${c}`}
                aria-pressed={color.toLowerCase() === c.toLowerCase()}
                onClick={() => { setColor(c); setPicker(null); }}
                className="animate-pop-in grid aspect-square w-full place-items-center rounded-full text-white transition active:scale-90"
                style={{
                  ...staggerStyle(ci),
                  backgroundColor: c,
                  boxShadow: color.toLowerCase() === c.toLowerCase()
                    ? `0 0 0 3px var(--surface), 0 0 0 5.5px ${c}99` : undefined,
                }}>
                {color.toLowerCase() === c.toLowerCase() && (
                  <Check size={18} strokeWidth={3} aria-hidden />
                )}
              </button>
            ))}
          </div>
          <label className="mt-4 flex items-center gap-3 rounded-[14px] border border-[var(--field-border)] bg-[var(--surface)] px-3 py-2.5">
            <input type="color" aria-label="Custom category color"
              value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#FF6B1A"}
              onChange={(e) => setColor(e.target.value.toUpperCase())}
              className="h-10 w-12 shrink-0 cursor-pointer rounded-[10px] border border-[var(--field-border)] bg-transparent p-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold text-[var(--field-ink)]">Custom</span>
              <span className="block font-mono text-[13px] text-[var(--dim)]">{color.toUpperCase()}</span>
            </span>
            <CategoryIcon icon={icon} color={color} size={40} />
          </label>
          <button type="button" onClick={() => setPicker(null)}
            className="mt-3 w-full rounded-full bg-[var(--field-dark)] py-3 font-display font-bold text-[var(--on-field-dark)] transition active:scale-[0.99]">
            Done
          </button>
        </Sheet>
      )}
    </Sheet>
  );
}

