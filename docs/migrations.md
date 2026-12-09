# Database migrations (versioned, rehearsed, recoverable)

Evolve an existing database through **versioned migrations**. The default
path is `data/app.db`; the schema-push command is for disposable fresh
checkouts only.

## Pieces

| Piece | Role |
|---|---|
| [drizzle/](../drizzle/) | Committed migration SQL and journal. The idempotent `0000` baseline initializes an empty database or adopts a compatible pre-migration schema. |
| [db-migrate.mjs](../scripts/db-migrate.mjs) | Refuses the default path without `--yes-production` before opening it; writes a `*.pre-migrate-*.snapshot` next to the target with `VACUUM INTO`, applies pending migrations and checks integrity. |
| [db-push-guard.mjs](../scripts/db-push-guard.mjs) | Blocks `npm run db:push` when `data/app.db` exists. [Drizzle Kit](../drizzle.config.ts) uses this fixed path; the test DB environment variable does not redirect schema push. |
| [verify-db-migrations.ts](../scripts/verify-db-migrations.ts) | Regression suite (`npm run test:db-migrations` inside the isolated gate): fresh init, forward upgrade, repeat runs, snapshot rollback, production refusal and push guard. |

## Changing the schema (developer workflow)

1. Edit `src/db/schema.ts`.
2. `npx drizzle-kit generate` → review the generated SQL in `drizzle/`, and
   make every created object idempotent (`IF NOT EXISTS` / `OR IGNORE`)
   before committing. drizzle-kit emits plain `CREATE`; that is not enough
   here, because CI's database is produced by `db:push` from the current
   schema and therefore already contains whatever the new migration creates —
   a plain `CREATE INDEX` aborts the forward-upgrade regression there.
   Idempotent increments also let an interrupted run (DDL done, journal row
   not yet written) finish on the next run instead of dying on "already
   exists".
3. Rehearse on an isolated copy of a SQLite-consistent snapshot for the
   version you are upgrading (see [Backup & restore](backup-restore.md)).
   A plain copy of a running app's `app.db` can miss WAL changes. Place the
   snapshot copy at `data/test-fixtures/rehearsal.db`, then run:
   ```bash
   node scripts/db-migrate.mjs --db data/test-fixtures/rehearsal.db
   ```
   Check integrity, relevant row counts, and affected workflows on the copy.
4. With separate authorization, a verified recovery copy and the app stopped,
   apply to the real database:
   ```bash
   node scripts/db-migrate.mjs --db data/app.db --yes-production
   ```
   A snapshot is written first — see rollback below.

## Rollback

The runner writes `<db>.pre-migrate-<timestamp>.snapshot` before applying
changes. Stop the app, retain the current database and any WAL/SHM sidecars
together, then restore the snapshot at `data/app.db` without reusing those
sidecars. Run the app version that matches the restored schema. See the
[restore checklist](backup-restore.md#恢复步骤).

## Why the baseline is idempotent

The baseline was designed to adopt the compatible pre-migration schema
checked in October 2026. `IF NOT EXISTS` does not verify or reconcile an
arbitrary older schema; verify the target version during rehearsal.

## CI

[CI](../.github/workflows/ci.yml) bootstraps a disposable database on an
empty checkout, seeds fixtures, runs the isolated full gate, then runs
`npm run build`. The migration suite creates scratch databases and takes
a read-only snapshot of the bootstrap database for its upgrade rehearsal.
