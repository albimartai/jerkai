# JerkAI

A personal health dashboard for Albert and the friends he invites. It lands biometric data from disconnected sources (Fitdays smart scale, Whoop, via Apple Health) into one Postgres store and turns a noisy daily body fat reading into a trustworthy trend.

This repo is also a portfolio artifact: it is built in public, with the same secret hygiene and code quality expected of production work. No real biometric data is ever exposed publicly.

## Stack

- **Frontend / API:** Next.js (App Router, TypeScript), React Server Components for data fetching
- **Database:** Neon Postgres (production branch + dev branch)
- **Hosting:** Vercel (Production on `main`, Preview on every other branch), custom domain `jerkai.app`
- **Migrations:** [node-pg-migrate](https://github.com/salsita/node-pg-migrate)
- **Secret hygiene:** `.env.local` gitignored from the first commit, GitHub secret scanning, and a [gitleaks](https://github.com/gitleaks/gitleaks) pre-commit hook via husky

## Local development

```bash
npm install                 # also installs the husky pre-commit hook
cp .env.example .env.local  # fill in the Neon dev-branch connection string
npm run migrate             # apply migrations
npm run seed:dev            # insert a sample reading (dev only)
npm run dev                 # http://localhost:3000
```

The pre-commit hook requires gitleaks on your PATH (`brew install gitleaks`).

## Database

One migration-managed schema, applied to both Neon branches. `biometric_readings` stores one row per source/metric/date in a tall shape, so metrics from different sources join on a shared date key.

Log Meal (`docs/prd/archive/log-meal.md`) added the first write path since ingest, in two tables. `daily_targets` stays insert-only. `manual_macro_entries` gained in-place edit and hard-delete in the Edit & Delete Meal fast-follow (`docs/prd/edit-delete-meal.md`):

- `manual_macro_entries` — one row per logged meal: `meal_type` (breakfast/lunch/dinner/snack), `entry_date`, optional `description`, `calories` (required) plus optional `protein_g`/`carbs_g`/`fat_g`, persisted exactly as typed — the app never estimates or derives a macro. `idempotency_key` is unique, so a retried/double-tapped submit is a no-op rather than a duplicate row. `created_at` is set once, at insert. `updated_at` (added by Edit & Delete Meal, `docs/prd/edit-delete-meal.md`) defaults to the insert-time value and is bumped only when an in-place edit actually changes a value (a no-op save leaves it untouched); a delete is a hard delete of the row, not a tombstone.
- `daily_targets` — effective-dated daily targets (`calories_target` and `protein_target_g` required, `carbs_target_g`/`fat_target_g` optional). Changing a target inserts a new row with a later `effective_date`; existing rows are never updated, so which target governed a past day never changes. "Which target is in force on day X" is resolved by one pure function, `lib/targets.ts#resolveTargetForDate`.

Unified-schema conventions (verified against real ingested history, 2026-07-14):

- **Timezone:** `reading_date` is the device-local calendar day. Health Auto Export sends timestamps as local time with an explicit UTC offset (`yyyy-MM-dd HH:mm:ss ±HHMM`), and the leading date component is stored as-is. It is never derived from UTC, so a reading taken shortly after midnight local time lands on the correct local day. The parser rejects UTC/ISO-8601 date formats outright, so a format change would fail loudly (ingest error + alert) rather than silently shifting evening readings to the next UTC day.
- **Units:** `value` and `unit` are stored exactly as sent, never converted. Weight and lean body mass arrive uniformly in `lb` across all history.
- **Raw data:** `raw_payload` preserves each data point exactly as received. Normalization is always additive, never a replacement, the same principle the dashboard applies by showing raw readings alongside computed trends.
- **Cumulative metrics:** step count arrives as many interval samples per day, split across "Since Last Sync" runs, so its daily `value` is a sum over samples merged by timestamp (`raw_payload` holds every contributing sample under `points`). Merging is idempotent: a full re-send replaces sample-for-sample instead of double-counting, and an incremental batch adds only what it newly carries.

- `npm run migrate` applies pending migrations (uses `DATABASE_URL` from `.env.local`)
- `npm run migrate:create <name>` scaffolds a new migration
- `npm run migrate:prod` applies pending migrations to the production Neon branch — run automatically by the `migrate-production` CI job on every merge to `main` (after tests pass), using the `PRODUCTION_DATABASE_URL` repo secret. Before this existed, migrations reached the dev branch (used by local dev and Preview deployments) but never production, so a merged migration file did not mean production's schema was actually up to date — this is why every migration-adding slice must confirm the CI job went green, not just that the file landed on `main`.

## Environments

| Environment | Vercel | Neon branch |
|---|---|---|
| Production (`main`) | jerkai.app | `production` |
| Preview (branches/PRs) | `*.vercel.app` preview URLs | `dev` |
| Demo (`demo.jerkai.app`) | same Vercel project as Production, host-based rewrite issued by `proxy.ts` to the `/demo` route subtree | none — reads only a committed synthetic fixture (`lib/demo/synthetic-data.ts`), never the database |

Preview deployments never touch production data.

On `jerkai.app`, a visitor without a valid session who requests the bare root `/` is served the demo's Body page in place (a rewrite to `/demo/body` made in the `authorized` callback, `docs/prd/serve-demo-at-root.md`); a visitor with a session sees their own Body ledger. Every other gated path (`/body`, `/engine`, `/fuel`, `/daily`, `/connect`) still redirects a signed-out visitor to `/signin`. Demo pages carry a Sign in link to `https://jerkai.app/signin`.

The demo (`docs/prd/public-demo.md`) is a deliberately public, unauthenticated surface, rendering the real dashboard UI over synthetic data only. It structurally cannot reach the database — the `/demo` route tree imports no DB-touching module, a property checked by `tests/unit/demo-isolation.test.ts`, not just configured. Routing for the `demo.jerkai.app` host is handled entirely inside `proxy.ts` (both the session-gate exclusion for direct `/demo/*` paths and the host-based rewrite for the bare domain) rather than split across `proxy.ts` and a `next.config.ts` rewrite — Proxy always runs before any `next.config.js` rewrite in Next's execution order, so a rewrite declared there would never get a chance to fire once the session gate had already run on the original path. `jerkai.app/demo/body` and `/demo/daily` work without the custom domain; `demo.jerkai.app` additionally requires a one-time Vercel domain alias + DNS record (a manual step, not part of any deploy).

The demo also carries a static About surface at `demo.jerkai.app/about` (`/demo/about`, `docs/prd/demo-about.md`), linked from the demo nav: it explains what JerkAI is, that the data is synthetic, and that the write-side features are excluded by design rather than unfinished. It is a plain server component with no data import at all — not even the synthetic fixture — and the isolation guard enumerates the `app/demo` route segments from disk, so any demo route added later is covered by it automatically.

## Related repos

[`jerkai-mcp`](https://github.com/albimartai/jerkai-mcp) is a separate repo holding a local, read-only [Model Context Protocol](https://modelcontextprotocol.io) server that speaks JSON-RPC over stdio, so an MCP-connected chat client can ask what JerkAI tracks. It ships one tool today, `list_available_metrics`, which reports the biometric axes and the source system each comes from. It opens no database connection and holds no credential of any kind, and it reads no value out of `biometric_readings` — every coverage field it returns is `null` rather than a guess. What it does consume is this repo's metric registry: it carries byte-pinned copies of `lib/dashboard/types.ts` and `lib/dashboard/strain.ts` under `src/vendor/`, checked against a locked commit recorded in its own `vendor.lock.json`.

Those two files therefore have a consumer outside this repo. Changing either one breaks nothing here and fails no check in either repo; picking the change up is a deliberate step taken over in `jerkai-mcp` — re-copy the two files and bump the lock. See `docs/codebase.md` §6 for why the drift check does not catch this on its own.
