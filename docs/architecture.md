# Architecture

## Overview

A single Cloudflare Worker with two entry points:

- `fetch` — HTTP requests (web UI + JSON API)
- `scheduled` — Cron (UTC 00:00 = KST 09:00) daily collection

## Module Boundaries

```
src/
  index.ts          # Entry point: fetch + scheduled handlers. Top of the dependency direction.
  types.ts          # Env binding types (DB, secrets)
  collector/        # External data collection — 나라장터 (KONEPS) OpenAPI
    client.ts       #   fetch + pagination + XML error-envelope handling
    collect.ts      #   collection orchestration — client → filter → repo, and the date lists to collect
    filter.ts       #   isTargetBid — pure function, no external dependencies
    types.ts        #   BidItem, API response types
  db/
    repo.ts         #   D1 upsert / search queries. SQL lives here only.
  web/
    routes.ts       #   HTTP routes (Hono)
    search-query.ts #   Search URL parameters — request parsing and pagination links
    page.ts         #   HTML document shell shared by both pages — head, font, color tokens, escapeHtml
    render.ts       #   Bid list HTML templates (server-rendered, no SPA)
    admin.ts        #   Admin routes — login gate, filter-rule CRUD, manual collection
    admin-session.ts #  Admin session cookie and Basic login check, shared by routes.ts and admin.ts
    render-admin.ts #   Admin HTML templates
    favicon.ts      #   Inline favicon SVG constant
  util/
    date.ts         #   kstDateIso — the only place KST "today" is computed
```

**Dependency direction:** `index` → {`collector`, `db`, `web`}. `web` → `db` (search). `collector` → `db` (upsert). `filter.ts` is pure — it imports no other module, which keeps it trivially testable. It is consumed by `collector/collect.ts`, `db/repo.ts`, and `web/render.ts`, so its exported signatures (`isTargetBid`, `classifySegments`, `groupRules`, `DEFAULT_RULES`, `FilterRules`, `RuleType`) are a shared contract.

**SQL isolation:** every D1 query lives in `db/repo.ts`. Routes and the collector call repo functions instead.

## Data Flow

**Collection (`scheduled`):**
`client.ts` paginated fetch → only items passing `filter.isTargetBid` → `repo.upsertBids` (a notice whose PK already exists is overwritten with the latest values, except that a missing proposal request file keeps the stored one).

**Search (`fetch`):**
`routes.ts` passes query parameters to `repo`, which selects the latest revision per notice with a window function. Title and institution filters match literal substrings directly in `bids` using `instr(lower(column), lower(?)) > 0` (ASCII case ignored). The HTML route requests recovery to the last available page for stale page links. The results include revision history for HTML badges and JSON clients.

## D1 Schema

Table `bids`, defined in `migrations/0001_initial.sql`.

- **PK `(bid_ntce_no, bid_ntce_ord)`** — notice number + revision. The core of upsert deduplication. Never change it.
- Indexes: `bid_ntce_date`, `dmnd_instt_nm`, `bid_clse_date` (search and sort paths).
- `collected_at` — collection timestamp (NOT NULL).
- Amounts: `asign_bdgt_amt`, `presmpt_prce` as INTEGER.

Schema changes go in a new `migrations/000N_*.sql` (never edit an existing file) and are verified with `pnpm migrate:local`.

## Known Constraints

- Retention keeps everything: closed and cancelled notices stay searchable so past projects can still be analyzed.
- The proxy can return an XML error envelope even when `type=json` is requested — handled in `client.ts`.
