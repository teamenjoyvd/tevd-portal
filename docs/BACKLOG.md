# Backlog

Known issues not yet filed or fixed. When you pick one up, open a GitHub issue for it and delete the line here in the same PR.

## Tooling and CI
- **Clerk FAPI flake.** Authenticated E2E can fail wholesale at `clerk.signIn()` with "FAPI request failed after 4 attempts". Re-run the same commit.
- Moving the Supabase CLI from the 2.122.1 pin to v3 needs `db push --yes` and `--remote` in `.github/workflows/migrate-prod.yml`, in its own PR.
