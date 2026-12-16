# Backlog

Known issues not yet filed or fixed. When you pick one up, open a GitHub issue for it and delete the line here in the same PR.

## Tooling and CI
- **Clerk FAPI flake.** Authenticated E2E can fail wholesale at `clerk.signIn()` with "FAPI request failed after 4 attempts". Re-run the same commit.
- **False "DEV SERVER DOWN".** When the last test of a local run fails, `e2e/server-watchdog-reporter.ts` probes after Playwright has stopped the server, reports a crash and hides the real failure. Re-run with `--reporter=line` to see it.
