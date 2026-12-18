# Splitt

Split + personal-finance app for close friends. AI intake (describe /
photo / statement), one Ledger, itemised splits, debt settlement.
Bank data enters by statement upload only — never Plaid/live bank.

## Run / deploy (Vercel)

- Client: Vite + React (`client/`), built to `dist/`.
- API: one Vercel Function, `POST /api/actions/<name>`, dispatching
  `server/src/actions.ts`.
- Database: Postgres on Supabase. Run `supabase-schema.sql` once in
  the Supabase SQL editor, then set env vars (see `.env.example`)
  in Vercel: `DATABASE_URL`, `SUPABASE_URL`,
  `SUPABASE_SERVICE_ROLE_KEY`. Create a private Storage bucket named
  `splitt-attachments` for receipt/avatar uploads.
- Sign-in: Clerk (email + password, or emailed code), server-side.
  Accounts are created by the admin; no public sign-up.
- Extraction: Gemini key connected in Admin → API Keys (stored
  server-side), or `GEMINI_API_KEY` env fallback.

First run seeds only the admin account via the `seedIfEmpty` action
(the app calls it on load).
