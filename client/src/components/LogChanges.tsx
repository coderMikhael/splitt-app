// Old → new diff blocks for audit logs: each changed field is its
// own block, the old value in a red block, the new value in a green
// block below it — readable at a glance on a phone, no table squeeze.
import type { LogChange } from "../lib/logs";

export function LogChanges({ changes }: { changes: LogChange[] }) {
  if (changes.length === 0) return null;
  return (
    <div className="space-y-2.5">
      {changes.map((change) => (
        <div key={change.field}
          className="overflow-hidden rounded-[12px] border border-[var(--field-border)]">
          <p className="bg-[var(--field-subtle)] px-3 py-1.5 text-[12px] font-bold tracking-wide text-[var(--field-label)] uppercase">
            {change.field}
          </p>
          <p className="bg-[#fdecec] px-3 py-2 font-mono text-[13px] break-words text-[#991b1b] dark:bg-[#3a1a1a] dark:text-[#fca5a5]">
            <span aria-hidden className="mr-1.5 font-bold">−</span>
            <span className="sr-only">Old: </span>
            {change.old}
          </p>
          <p className="bg-[#e6f6ec] px-3 py-2 font-mono text-[13px] break-words text-[#166534] dark:bg-[#14301f] dark:text-[#86efac]">
            <span aria-hidden className="mr-1.5 font-bold">+</span>
            <span className="sr-only">New: </span>
            {change.new}
          </p>
        </div>
      ))}
    </div>
  );
}
