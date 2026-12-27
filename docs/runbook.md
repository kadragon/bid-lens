# Runbook

## Commands

```bash
pnpm dev              # Start cf dev and open the URL it prints
pnpm build            # Build the Worker locally with cf build
pnpm CI               # Typecheck, lint, and tests — same command as GitHub Actions
pnpm test             # vitest run (includes D1 integration)
pnpm test:watch       # vitest watch
pnpm typecheck        # tsc --noEmit
pnpm lint             # biome check .
pnpm lint:fix         # biome check --write .
pnpm filter:trial     # Compare draft filter rules on local samples — see below
pnpm migrate:local    # D1 migrations — local
pnpm migrate:remote   # D1 migrations — deployed environment
pnpm run deploy --dry-run  # Build and check the Worker without uploading it
pnpm run deploy       # Build and publish the Worker with cf deploy
```

pre-commit (lefthook) runs typecheck + lint + test in sequence; all three must be green for the commit to go through.

## Filter Rule Trial

Before saving a rule change in `/admin`, check which sample notices it flips:

```bash
pnpm filter:trial --samples test/fixtures/filter-samples.json --draft draft.json [--current current.json]
```

- `draft.json` / `current.json` are full `FilterRules` objects (all six camelCase keys, string arrays). `--current` defaults to `DEFAULT_RULES`, which can differ from the live D1 `filter_rules` — pass a snapshot to compare against production. Like production, patterns are trimmed, empty patterns are rejected, and an all-empty rule set falls back to `DEFAULT_RULES`.
- Samples are any JSON array of notices with `dmndInsttNm`, `bsnsDivNm`, `bidNtceNm`, `bidprcPsblIndstrytyNm` (raw KONEPS items fit).
- Output lists newly excluded / newly included notices with the deciding `rule_type` and keyword. It reads local files only (no network, no D1) and decides through `explainBid`, the same function `isTargetBid` uses.
- Results cover the samples only. Rejected notices are never stored, so the D1 table cannot reveal what a rule drops.
- Runs on Node's built-in TypeScript stripping; `scripts/` is outside `tsconfig` (no Node types), so the script stays thin (file reading, printing, exit codes). `compareRules` and the pure parse/validate functions (`parseFilterRules`, `parseFilterInputs`) live in `src/collector/filter.ts` and are tested in `test/filter.test.ts`.

## pnpm Configuration

Both GitHub Actions jobs install the `packageManager` spec from `package.json` with
`npm install` under `$RUNNER_TEMP/pnpm` before `setup-node` looks up the pnpm store.
Only the CI job enables symlinked executables for the frozen dependency install.
Cloudflare Workers Builds also reads `packageManager`. Keep the version in one place.
An older pnpm can fail `pnpm install --frozen-lockfile` with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`.

pnpm settings live in `pnpm-workspace.yaml` (`overrides`, `allowBuilds`). The `pnpm` field in
`package.json` is **not read** by pnpm ≥10 — moving settings there silently disables them.

## Env / Secrets

| Name                      | Kind       | Description                                                                                 |
| ------------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `OPEN_DATA_API_PROXY_URL` | secret     | Base URL of the KONEPS OpenAPI proxy                                                        |
| `OPEN_DATA_X_API_KEY`     | secret     | Value for the `x-api-key` header                                                            |
| `ADMIN_PASSWORD`          | secret     | Basic Auth password for `/admin` (username fixed to `admin`). Unset → `/admin` returns 503. |
| `DB`                      | D1 binding | The `bid-lens` database                                                                     |

**Local:** put secrets in `.dev.vars` (gitignored, never commit). See `.dev.vars.example`. Development mode loads the three names above. Missing values produce a warning, but local browsing still works. Production keeps existing Worker secrets without requiring new uploads.

```
# .dev.vars
OPEN_DATA_API_PROXY_URL=https://...
OPEN_DATA_X_API_KEY=...
ADMIN_PASSWORD=...
```

**Remote:** Run `pnpm exec cf workers secrets update NAME --worker bid-lens --type secret_text` for each secret you need to set. Replace `NAME` with a secret name from the table and enter the value at the prompt.

## Deployment

On a push to `main`, [GitHub Actions](../.github/workflows/ci.yml) runs `pnpm CI` and `pnpm build`. After it passes, the deploy job runs `pnpm migrate:remote` followed by `pnpm run deploy`. Both commands use the repository's copy of `cf` and authenticate with `CLOUDFLARE_API_TOKEN`.

The Worker and Vitest use [cloudflare.config.ts](../cloudflare.config.ts). Keep the D1 database ID in both migration scripts in [package.json](../package.json) in sync with the `DB` binding. The CLI reads `migrations/*.sql` and records applied files in `d1_migrations`. Only `migrate:local` passes `--local`. It shares the existing `.wrangler/state` directory with `pnpm dev` so local data survives the CLI change.

Workers Builds also deploys `main` independently of GitHub Actions. Leave the build command empty and set the production deploy command to `pnpm run deploy` at the repository root. This builds the Worker as part of deployment. Workers Builds does not wait for the GitHub Actions migration step.

Cron `0 0 * * *` (UTC) runs the `scheduled` handler automatically.

## Incident Response

- **Cron run recorded as failed:** at least one of the two days could not be collected. The error names the dates; the days that worked are saved. The next run retries only the newer day, so collect a failed older day again from `/admin`.
- **Zero rows collected:** check whether the proxy returned an XML error envelope (it can happen even with `type=json`). `client.ts` handles that case, but the key or URL may have expired — verify the secrets.
- **D1 migration failure:** reproduce locally with `migrate:local` and fix there. Never edit an existing migration; add a new file.
- **Deploy aborted because of conflicts:** Non-interactive `cf deploy` can stop after a script API upload or conflicting dashboard edits. Check both deployment logs, the active Worker version and the D1 ledger before retrying. GitHub Actions may already have applied migrations. Compare remote settings with `cloudflare.config.ts` and reconcile intended changes through review. If an override is still necessary, obtain approval for a one-off deployment after checking the traffic split. Never add `--force` to automated deployments, as it can replace a traffic split and overwrite remote changes. Verify the active version and migration status afterward.
- **Commit blocked by type/lint errors:** run `pnpm typecheck` or `pnpm lint:fix` directly to see the cause.

## Inspecting Data

```bash
# Local
pnpm exec cf d1 raw 376cdbc3-2667-4f46-93c9-dd9ad0ef40e5 --local --persist-to .wrangler/state --sql "SELECT COUNT(*) FROM bids"
# Remote
pnpm exec cf d1 raw 376cdbc3-2667-4f46-93c9-dd9ad0ef40e5 --sql "SELECT COUNT(*) FROM bids"
```
