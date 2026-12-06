# Backlog

Known issues not yet filed or fixed. When you pick one up, open a GitHub issue for it and delete the line here in the same PR.

## Tooling and CI
- **Clerk FAPI flake.** Authenticated E2E can fail wholesale at `clerk.signIn()` with "FAPI request failed after 4 attempts". Re-run the same commit.
- `deno check` cannot run on the edge functions (`npm:openai` resolution via `jsr:@supabase/functions-js`), and `tsconfig.json` excludes `supabase/functions`, so the edge functions have no type gate.
- Moving the Supabase CLI from the 2.122.1 pin to v3 needs `db push --yes` and `--remote` in `.github/workflows/migrate-prod.yml`, in its own PR.
