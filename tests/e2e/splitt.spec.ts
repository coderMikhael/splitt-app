// Splitt core-flow E2E. One test per flow; every project (phone /
// tablet / desktop) runs the whole file. Selectors are accessible
// names only — the same names the audit probe drives.
//
// Sign-in is Clerk only and accounts are created by the admin, so
// authenticated flows need a real admin-created test account:
//   SPLITT_E2E_EMAIL=... SPLITT_E2E_PASSWORD=... bunx playwright test
// Without those env vars they skip; the login-screen tests always run.
// Run against a sandbox copy only (see playwright.config).
import { expect, test, type Page } from "@playwright/test";

const unique = () => `E2E ${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const email = process.env.SPLITT_E2E_EMAIL ?? "";
const password = process.env.SPLITT_E2E_PASSWORD ?? "";

async function signIn(page: Page) {
  test.skip(!email || !password,
    "Set SPLITT_E2E_EMAIL / SPLITT_E2E_PASSWORD (admin-created account)");
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Ledger" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add" })).toBeVisible();
}

test("login: Clerk sign-in + Send code, no sign-up anywhere", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Splitt" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Send code" })).toBeVisible();
  await expect(page.getByText(/create account|sign up/i)).toHaveCount(0);
  await expect(page.getByText("Accounts are created by the admin")).toBeVisible();
});

test("login: Send code without an email explains itself", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("alert"))
    .toContainText("Enter your email first");
});

test("authenticated: ledger, add, config tabs", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("button", { name: "Capture" })).toBeVisible();
  await page.getByRole("button", { name: "Config" }).click();
  await expect(page.getByRole("button", { name: "Ledger" })).toBeVisible();
  await page.getByRole("button", { name: "Ledger" }).click();
});

test("authenticated: add expense lands in the ledger, then delete", async ({ page }) => {
  await signIn(page);
  const merchant = unique();
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByRole("button", { name: "expense", exact: true }).click();
  await page.getByLabel("Merchant").fill(merchant);
  await page.getByLabel("Date").fill(new Date().toISOString().slice(0, 10));
  await page.getByLabel("Amount", { exact: true }).fill("12.34");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText(merchant)).toBeVisible();
  await page.getByText(merchant).first().click();
  const edit = page.getByRole("button", { name: /^Edit/ }).first();
  if (await edit.isVisible().catch(() => false)) await edit.click();
  const del = page.getByRole("button", { name: "Delete", exact: true });
  if (await del.isVisible().catch(() => false)) {
    await del.click();
    const confirm = page.getByRole("button", { name: /Delete|Confirm/ }).last();
    if (await confirm.isVisible().catch(() => false)) await confirm.click();
  }
});
