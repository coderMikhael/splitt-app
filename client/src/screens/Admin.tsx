// Admin screen: People, API keys, Logs — admin role only (enforced
// again server-side in auth.ts; this guard keeps members out of the UI).
// Layouts follow the liked UI review: All/Accounts/Split-only people
// filters, Edit User with username + access + one-time code, masked
// key rows, and a searchable/filterable/sortable/
// paginated logs table with a detail sheet (Filter Target / Raw
// JSON / Copy JSON / Changes diff).
import { useState } from "react";
import { Plus, ShieldCheck } from "lucide-react";



import type { State, User } from "../lib/types";
import { Avatar, Chip, EmptyState, PAGE_FRAME, Segmented } from "../components/ui";
import { staggerStyle, useScreenVars } from "../components/motion";

import { useIsDesktop } from "../lib/useMediaQuery";
import { SessionsSection } from "./admin/Sessions";
import { KeysSection } from "./admin/Keys";
import { LogsSection } from "./admin/Logs";
import { UserSheet } from "./admin/UserSheet";


type Tab = "users" | "sessions" | "keys" | "logs";

function accessLabel(user: User): string {
  if (!user.hasAccount) return "Split-only";
  return user.role === "admin" ? "Account (Admin)" : "Account (User)";
}

export function Admin({ state, currentUser, onChanged }: {
  state: State; currentUser: User; onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("users");
  const tabVars = useScreenVars(["users", "sessions", "keys", "logs"] as const, tab);
  const [editingUser, setEditingUser] = useState<User | "new" | null>(null);
  const [peopleFilter, setPeopleFilter] = useState<"all" | "accounts" | "split">("all");
  const isDesktop = useIsDesktop();

  if (currentUser.role !== "admin") {
    return (
      <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
        <div className="mt-8">
          <EmptyState title="Admin only">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck size={15} />
              {currentUser.name}
            </span>
          </EmptyState>
        </div>
      </div>
    );
  }

  const accounts = state.users.filter((u) => u.hasAccount);
  const splitOnly = state.users.filter((u) => !u.hasAccount);
  const shownUsers = peopleFilter === "accounts" ? accounts
    : peopleFilter === "split" ? splitOnly : state.users;

  return (
    <div className={`${PAGE_FRAME} pt-5 pb-36 lg:pb-20`}>
      <div className="max-w-lg">
        <Segmented<Tab> label="Admin section" value={tab} onChange={setTab}
          options={[
            { value: "users", label: "People" },
            { value: "sessions", label: "Sessions" },
            { value: "keys", label: "API Keys" },
            { value: "logs", label: "Logs" },
          ]} />
      </div>

      <div key={tab} className="animate-screen-in" style={tabVars}>
      {tab === "users" && (
        <div className="max-w-2xl lg:max-w-none">
          <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Filter people">
            <Chip active={peopleFilter === "all"} onClick={() => setPeopleFilter("all")}>
              All {state.users.length}
            </Chip>
            <Chip active={peopleFilter === "accounts"} onClick={() => setPeopleFilter("accounts")}>
              Accounts {accounts.length}
            </Chip>
            <Chip active={peopleFilter === "split"} onClick={() => setPeopleFilter("split")}>
              Split-only {splitOnly.length}
            </Chip>
          </div>
          {isDesktop ? (
          <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
            <table className="w-full text-left text-sm" aria-label="People">
              <thead>
                <tr className="border-b border-[var(--border)] text-[13px] text-[var(--field-label)]">
                  <th className="px-5 py-4 font-semibold">Person</th>
                  <th className="px-5 py-4 font-semibold">Username</th>
                  <th className="px-5 py-4 font-semibold">Email</th>
                  <th className="px-5 py-4 font-semibold">Access</th>
                  <th className="px-5 py-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {shownUsers.map((user, ui) => (
                  <tr key={user.id} onClick={() => setEditingUser(user)} style={staggerStyle(ui)}
                    className={`cursor-pointer border-b border-[var(--border)] transition last:border-0 hover:bg-[var(--field-hover)] ${user.active ? "" : "opacity-45"}`}>
                    <td className="px-5 py-4">
                      <span className="flex items-center gap-2.5 font-display font-bold text-[var(--text)]">
                        <Avatar user={user} size={32} /> {user.name}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-[var(--dim)]">
                      {user.username ? `@${user.username}` : "—"}
                    </td>
                    <td className="px-5 py-4 text-[var(--dim)]">{user.email || "—"}</td>
                    <td className="px-5 py-4"><Chip active={user.hasAccount && user.role === "admin"}>{accessLabel(user)}</Chip></td>
                    <td className="px-5 py-4 text-[var(--dim)]">{user.active ? "Active" : "Inactive"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          ) : (
          <div className="mt-4 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-sm">
            {shownUsers.length === 0 && (
              <p className="px-4 py-6 text-center text-sm font-semibold text-[var(--dim)]">
                No one here yet.
              </p>
            )}
            {shownUsers.map((user, i) => (
              <button key={user.id} type="button" onClick={() => setEditingUser(user)}
                aria-label={`Edit user ${user.name}`} style={staggerStyle(i)}
                className={`animate-fade flex w-full items-center gap-3 px-4 py-3.5 text-left ${
                  i > 0 ? "border-t border-[var(--border)]" : ""
                } ${user.active ? "" : "opacity-45"}`}>
                <Avatar user={user} size={40} />
                <span className="min-w-0 flex-1">
                  <span className="font-display block truncate font-bold text-[var(--text)]">
                    {user.name}
                    {user.username && (
                      <span className="ml-2 text-sm font-semibold text-[var(--dim)]">
                        @{user.username}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-sm text-[var(--dim)]">
                    {user.hasAccount ? user.email || "No email" : "Split-only"}
                  </span>
                </span>
                <Chip active={user.hasAccount && user.role === "admin"}>
                  {accessLabel(user)}
                </Chip>
                {!user.active && <Chip tone="flag">inactive</Chip>}
              </button>
            ))}
          </div>
          )}
          <button type="button" onClick={() => setEditingUser("new")}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--field-dark)] py-3 font-display font-bold text-[var(--on-field-dark)] transition active:scale-[0.99]">
            <Plus size={17} strokeWidth={2.8} /> Add person
          </button>
        </div>
      )}

      {tab === "sessions" && (
        <SessionsSection state={state} currentUser={currentUser}
          onChanged={onChanged} />
      )}

      {tab === "keys" && (
        <KeysSection state={state} currentUser={currentUser} onChanged={onChanged} />
      )}

      {tab === "logs" && <LogsSection state={state} />}
      </div>

      {editingUser && (
        <UserSheet state={state} currentUser={currentUser}
          user={editingUser === "new" ? null : editingUser}
          onClose={() => setEditingUser(null)}
          onSaved={() => { setEditingUser(null); onChanged(); }}
          onChanged={onChanged} />
      )}
    </div>
  );
}

