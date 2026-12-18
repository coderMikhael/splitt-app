# Splitt tests

Unit tests (money invariants, intake matching, statement parsing)
run anywhere, no account needed:

```sh
bun test tests/unit        # or: bun run test
```

Playwright E2E (`splitt.spec.ts`, phone / tablet / desktop projects
in `playwright.config.ts`) covers the login screen always, and
authenticated flows only with a real admin-created test account —
sign-in is Clerk only and there is no sign-up to create one with:

```sh
SPLITT_E2E_URL=<sandbox artifact url> \
SPLITT_E2E_EMAIL=<admin-created account> \
SPLITT_E2E_PASSWORD=<its password> \
bunx playwright test -c tests/e2e
```

Run E2E against a **sandbox copy only**, never the shipped data.
Created rows use a unique merchant and are deleted in-test.
Failure screenshots/traces go to `test-results/`.

Note: `@playwright/test` is not an artifact dependency, so the
runner itself runs outside the artifact build; the login flows are
also driven through the audit probe on each build.
