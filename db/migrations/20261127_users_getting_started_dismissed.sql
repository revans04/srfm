-- ============================================================================
-- Migration: Add `getting_started_dismissed_at` to users.
--
-- The sidebar "Getting Started" checklist can now be dismissed for good. The
-- dismissal is per user (not per family) and lives on the account, so it holds
-- on every device and survives app reinstalls. NULL = still showing.
--
-- Deploy order. The new /api/user/me/* endpoints read and write this column.
-- Run this migration BEFORE deploying the API change. (If the API goes out
-- first, those endpoints fail and the app falls back to hiding the card on the
-- device where it was dismissed only.)
--
-- Safe to re-run (IF NOT EXISTS guard).
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS getting_started_dismissed_at TIMESTAMPTZ NULL;
