// Playwright E2E for Splitt core flows at phone / tablet / desktop.
//
// Run against a SANDBOX copy only — never the shipped data:
//   SPLITT_E2E_URL=<sandbox artifact url> bunx playwright test -c tests/e2e
// The audit/probe session URL is such a sandbox (writes never ship).
// Tests also use unique merchant names and delete what they create,
// so a run leaves no residue even if pointed at a shared copy.
// Failure screenshots + traces land in tests/e2e/test-results/.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  timeout: 60_000,
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results",
  use: {
    baseURL: process.env.SPLITT_E2E_URL ?? "http://localhost:0",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "phone",
      use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    },
    {
      name: "tablet",
      use: { viewport: { width: 820, height: 1180 }, hasTouch: true },
    },
    {
      name: "desktop",
      use: { viewport: { width: 1440, height: 900 } },
    },
  ],
});
