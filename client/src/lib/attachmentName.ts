// Display name for an attachment. Camera/share-sheet uploads often
// arrive named by a raw UUID (F6E5339B-…-….jpg) — never show that;
// fall back to a clean "Attachment N". Human names pass through.
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const HEX_BLOB_RE = /^[0-9a-f]{16,}$/i;

export function cleanAttachmentName(name: string, index: number): string {
  const trimmed = name.trim();
  const base = trimmed.replace(/\.[a-z0-9]{2,5}$/i, "");
  if (!trimmed || UUID_RE.test(trimmed) || HEX_BLOB_RE.test(base)) {
    return `Attachment ${index + 1}`;
  }
  return trimmed;
}
