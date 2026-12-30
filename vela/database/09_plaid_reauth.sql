-- ============================================
-- Migration 09: Plaid re-auth tracking
-- ============================================
-- When a Plaid access token hits ITEM_LOGIN_REQUIRED (OAuth re-auth needed)
-- or similar auth errors, sync silently failed and the user had no way to
-- know their data was stale. This migration adds columns so sync can mark
-- items that need re-auth, and the UI can surface a banner + reconnect flow.
--
-- Columns are nullable with safe defaults. Safe to re-run.

alter table public.plaid_items
  add column if not exists needs_reauth boolean default false,
  add column if not exists reauth_detected_at timestamp with time zone,
  add column if not exists last_sync_error text,
  add column if not exists last_sync_at timestamp with time zone;

create index if not exists plaid_items_needs_reauth_idx
  on public.plaid_items (user_id, needs_reauth)
  where needs_reauth = true;
