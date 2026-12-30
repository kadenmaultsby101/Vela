# Database migrations

Every `NN_name.sql` file in this folder is a database migration — a one-time
change to the Supabase Postgres schema (new table, new column, new index, new
RLS policy, etc.). `schema.sql` is the full-schema reference; the runner skips
it.

## How they get applied

**Automatic (normal path):** when a PR touching `vela/database/**.sql` is
merged to `main`, the GitHub Action in `.github/workflows/migrate.yml` runs
`vela/scripts/migrate.mjs`. That script:

1. Connects to the Supabase Postgres database using `SUPABASE_DB_URL`.
2. Ensures a `public._vela_migrations` tracking table exists.
3. Lists every `.sql` file here, sorted alphabetically.
4. Applies the ones that aren't yet in the tracking table.
5. Wraps each in a transaction — all or nothing per file.

No clicks required. Open Supabase → Table Editor → `_vela_migrations` to see
what's been run and when.

**Manual (emergency path):**

```bash
cd vela
npm install          # one-time: installs pg
SUPABASE_DB_URL='postgres://…' npm run migrate
```

## One-time setup (Kaden)

1. **Get the Postgres connection string from Supabase.**
   - Supabase dashboard → your project → **Project Settings** → **Database**
   - Scroll to **Connection string** → pick **URI** format.
   - It looks like `postgres://postgres.xxxx:PASSWORD@aws-...supabase.com:6543/postgres`.
   - You'll be prompted to confirm your database password; save the full URL.

2. **Add it as a GitHub repository secret.**
   - Go to the repo on GitHub → **Settings** → **Secrets and variables** →
     **Actions** → **New repository secret**.
   - Name: `SUPABASE_DB_URL`
   - Value: the full URI from step 1.
   - Save.

3. **Done.** Next time a PR touches a `.sql` file here, GitHub Actions will
   apply it automatically on merge. Watch the run in the repo's **Actions**
   tab.

## Writing a new migration

- Pick the next unused number (currently up to `09_`).
- Make the file idempotent: use `create table if not exists`,
  `alter table ... add column if not exists`, `drop policy if exists` before
  `create policy`, etc. So re-running is always safe.
- Do NOT edit an already-applied migration file — the runner tracks it by
  filename, so edits won't re-apply. Make a new migration instead.
- Open a PR. Review, merge, migration auto-applies. Deploy follows.
