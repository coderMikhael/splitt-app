// Client-side save helpers — draft → action payload, in one place.
// The actor id comes from the auth seam (lib/auth.ts) via App; this
// module never decides identity itself.
import { api } from "../api";
import { draftSplits, type TxnDraft } from "../components/TxnForm";

export async function saveDraft(draft: TxnDraft, actorId: number): Promise<number> {
  const { id } = await api.saveTransaction({
    actorId,
    id: draft.id,
    type: draft.type,
    date: draft.date,
    merchant: draft.merchant,
    amountCents: draft.amountCents,
    taxCents: draft.taxCents,
    tipCents: draft.tipCents,
    categoryIds: draft.type === "transfer" ? [] : draft.categoryIds,
    paidById: draft.paidById,
    paymentMethodId: draft.paymentMethodId,
    source: draft.source,
    note: draft.note,
    needsReview: draft.needsReview,
    duplicateOk: draft.duplicateOk,
    attachmentsAdd: draft.newAttachments,
    removeAttachmentIds: draft.removeAttachmentIds,
    splits: draftSplits(draft),
    // Blank item rows (the by-items default starts with one) never save.
    items: draft.type === "expense"
      ? draft.items.filter((i) => i.name.trim() !== "" || i.amountCents > 0)
      : [],
  });
  return id;
}
