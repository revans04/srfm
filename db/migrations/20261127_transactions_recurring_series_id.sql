-- ============================================================================
-- Migration: Add `recurring_series_id` to transactions.
--
-- Background. New-month creation (q-srfm/src/utils/budget.ts) found recurring
-- templates by grouping on merchant + AMOUNT + interval + user + income. Since
-- the 12-month lookback (2026-08-07), changing a recurring bill's amount left
-- the old-amount instance in an earlier month as its own group, so the next
-- month got two copies (Optimum, Verizon, YouTube Premium).
--
-- Fix. Every copy of a recurring bill carries the same `recurring_series_id`.
-- New-month creation groups by series, and the most recent instance wins
-- (amount, merchant, date). If that instance is deleted or no longer
-- recurring, the series stops.
--
-- Backfill. Existing recurring rows are grouped into series by:
--   entity, canonical merchant (same transform as ReportsService
--   PayeeCanonicalExpr, lower-cased), interval, income vs expense, and for
--   Monthly / Quarterly / Bi-Annually / Yearly the day of the month.
-- Amount and user are intentionally NOT part of the key, so the old-amount and
-- new-amount duplicates fold into one series. Day of month keeps two bills
-- with the same merchant on different days (e.g. paychecks on the 1st and
-- 15th) as separate series.
--
-- Deploy order. The API's transaction SELECT / upsert reference this column
-- unconditionally. Run this migration BEFORE deploying the API change.
--
-- Safe to re-run (IF NOT EXISTS guards; backfill only fills NULLs).
--
-- Preview before running (read-only): see the PREVIEW query at the bottom.
-- ============================================================================

BEGIN;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS recurring_series_id UUID NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_recurring_series_id
  ON transactions(recurring_series_id)
  WHERE recurring_series_id IS NOT NULL;

WITH keyed AS (
    SELECT t.id,
           t.entity_id,
           LOWER(COALESCE(NULLIF(TRIM(regexp_replace(regexp_replace(t.merchant,
                 '[‘’`´ʼ′]', '''', 'g'), '\s+', ' ', 'g')), ''), '(No payee)')) AS merchant_key,
           COALESCE(t.recurring_interval, 'Monthly') AS interval_key,
           t.is_income,
           CASE WHEN COALESCE(t.recurring_interval, 'Monthly') IN ('Monthly', 'Quarterly', 'Bi-Annually', 'Yearly')
                THEN EXTRACT(DAY FROM t.date)::int
                ELSE NULL END AS day_key
    FROM transactions t
    WHERE t.recurring = TRUE
      AND t.recurring_series_id IS NULL
),
series AS (
    SELECT entity_id, merchant_key, interval_key, is_income, day_key,
           gen_random_uuid() AS series_id
    FROM (SELECT DISTINCT entity_id, merchant_key, interval_key, is_income, day_key FROM keyed) k
)
UPDATE transactions t
SET recurring_series_id = s.series_id
FROM keyed k
JOIN series s
  ON s.entity_id IS NOT DISTINCT FROM k.entity_id
 AND s.merchant_key = k.merchant_key
 AND s.interval_key = k.interval_key
 AND s.is_income = k.is_income
 AND s.day_key IS NOT DISTINCT FROM k.day_key
WHERE t.id = k.id;

COMMIT;

-- ----------------------------------------------------------------------------
-- PREVIEW (read-only; run before the migration to see the proposed series).
-- One row per proposed series: how many recurring rows it would collect, the
-- distinct amounts seen, and the most rows that land in any single month
-- (max_per_month > 1 on a monthly bill = duplicates the fix will fold, or two
-- genuinely separate bills that would be merged; check those by name).
-- ----------------------------------------------------------------------------
-- WITH keyed AS (
--     SELECT t.budget_month, t.amount, t.deleted, t.entity_id,
--            LOWER(COALESCE(NULLIF(TRIM(regexp_replace(regexp_replace(t.merchant,
--                  '[‘’`´ʼ′]', '''', 'g'), '\s+', ' ', 'g')), ''), '(No payee)')) AS merchant_key,
--            COALESCE(t.recurring_interval, 'Monthly') AS interval_key,
--            t.is_income,
--            CASE WHEN COALESCE(t.recurring_interval, 'Monthly') IN ('Monthly', 'Quarterly', 'Bi-Annually', 'Yearly')
--                 THEN EXTRACT(DAY FROM t.date)::int END AS day_key
--     FROM transactions t
--     WHERE t.recurring = TRUE
-- ), per_month AS (
--     SELECT entity_id, merchant_key, interval_key, is_income, day_key, budget_month,
--            COUNT(*) FILTER (WHERE NOT COALESCE(deleted, FALSE)) AS live_rows
--     FROM keyed
--     GROUP BY 1, 2, 3, 4, 5, 6
-- )
-- SELECT k.merchant_key, k.interval_key, k.is_income, k.day_key,
--        COUNT(*) AS rows_in_series,
--        ARRAY_AGG(DISTINCT k.amount ORDER BY k.amount) AS amounts_seen,
--        MIN(k.budget_month) AS first_month, MAX(k.budget_month) AS last_month,
--        (SELECT MAX(p.live_rows) FROM per_month p
--          WHERE p.entity_id IS NOT DISTINCT FROM k.entity_id AND p.merchant_key = k.merchant_key
--            AND p.interval_key = k.interval_key AND p.is_income = k.is_income
--            AND p.day_key IS NOT DISTINCT FROM k.day_key) AS max_per_month
-- FROM keyed k
-- GROUP BY k.entity_id, k.merchant_key, k.interval_key, k.is_income, k.day_key
-- ORDER BY max_per_month DESC, k.merchant_key;

-- ----------------------------------------------------------------------------
-- DUPLICATE COPIES (read-only; run AFTER the migration). Budget transactions in
-- the current or future months where one series has more than one live copy in
-- the same month. These are the extra copies the bug already created; delete
-- the wrong-amount one in the app.
-- ----------------------------------------------------------------------------
SELECT t.budget_month, t.merchant, t.recurring_interval, t.amount, t.date, t.status, t.id
FROM transactions t
JOIN (
    SELECT recurring_series_id, budget_month
    FROM transactions
    WHERE recurring_series_id IS NOT NULL
      AND NOT COALESCE(deleted, FALSE)
      AND recurring_interval IN ('Monthly', 'Quarterly', 'Bi-Annually', 'Yearly')
      AND budget_month >= to_char(now() AT TIME ZONE 'America/Chicago', 'YYYY-MM')
    GROUP BY recurring_series_id, budget_month
    HAVING COUNT(*) > 1
) d ON d.recurring_series_id = t.recurring_series_id AND d.budget_month = t.budget_month
WHERE NOT COALESCE(t.deleted, FALSE)
ORDER BY t.budget_month, t.merchant, t.amount;
