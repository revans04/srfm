import { v4 as uuidv4 } from 'uuid';
import type { Transaction } from '../types';

/**
 * Recurring series: which recurring bills a new month should copy forward.
 *
 * Every copy of one recurring bill shares `recurringSeriesId`
 * (transactions.recurring_series_id, migration 20261127). The new-month
 * logic groups by that id, so changing a bill's amount or merchant keeps it in
 * the same series and the most recent instance wins. Before this, grouping
 * used merchant + amount, and with the 12-month lookback an old-amount
 * instance in an earlier month became a second template (duplicate copies of
 * Optimum / Verizon / YouTube Premium).
 *
 * A series stops when:
 *   - every instance in its most recent month is deleted or no longer
 *     recurring, or
 *   - a budget exists for a later month in which the bill was due but no copy
 *     is there (it was removed outright, or unchecked by an older app build
 *     that doesn't send the series id).
 *
 * Rows without a series id (created by older app builds after the migration)
 * are grouped by the legacy key below, which mirrors the migration backfill,
 * and are joined to an existing series when one shares that key.
 */

type Interval = Transaction['recurringInterval'];

const INTERVAL_MONTHS: Record<Interval, number> = {
  Daily: 1,
  Weekly: 1,
  'Bi-Weekly': 1,
  Monthly: 1,
  Quarterly: 3,
  'Bi-Annually': 6,
  Yearly: 12,
};

// Intervals whose backfill/legacy key includes the day of the month, so two
// bills from one merchant on different days (paychecks on the 1st and 15th)
// stay separate series.
const DAY_KEYED_INTERVALS = new Set<Interval>(['Monthly', 'Quarterly', 'Bi-Annually', 'Yearly']);

/**
 * Mirror of the SQL merchant key in the migration backfill (and of
 * ReportsService PayeeCanonicalExpr, lower-cased): fold apostrophe variants,
 * collapse whitespace, trim, blank -> "(no payee)". Keep in lockstep.
 */
export function canonicalMerchantKey(merchant: string | undefined | null): string {
  const folded = (merchant ?? '').replace(/[‘’`´ʼ′]/g, "'").replace(/\s+/g, ' ').trim();
  return (folded || '(No payee)').toLowerCase();
}

export function recurringLegacyKey(trx: Transaction): string {
  const interval: Interval = trx.recurringInterval || 'Monthly';
  const day = DAY_KEYED_INTERVALS.has(interval) && trx.date ? String(Number(trx.date.slice(8, 10))) : '';
  return [trx.entityId ?? '', canonicalMerchantKey(trx.merchant), interval, trx.isIncome ? 'income' : 'expense', day].join('|');
}

/** Whole months from `from` to `to`, both `YYYY-MM`. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/** Give a recurring transaction a series id the first time it is saved as recurring. */
export function ensureRecurringSeriesId<T extends Transaction>(tx: T, newId: () => string = uuidv4): T {
  if (tx && tx.recurring && !tx.recurringSeriesId) {
    return { ...tx, recurringSeriesId: newId() };
  }
  return tx;
}

export interface MonthTransactions {
  month: string;
  transactions: Transaction[];
}

function isCleared(trx: Transaction): boolean {
  return trx.status === 'C' || trx.status === 'R';
}

/**
 * Picks one template per live recurring series from the given budgets (the
 * months before the month being created). Each returned template carries its
 * series id; a legacy group with no id yet gets one new id shared by all the
 * copies made from it.
 *
 * When the most recent month holds more than one live copy of a series (the
 * duplicates the old grouping created), the bank-cleared copy wins, then the
 * latest date.
 */
export function selectRecurringTemplates(budgets: MonthTransactions[], newId: () => string = uuidv4): Transaction[] {
  const sorted = [...budgets].sort((a, b) => a.month.localeCompare(b.month));
  const loadedMonths = sorted.map((b) => b.month);

  const inSeries = (trx: Transaction) => !!trx && (trx.recurring || !!trx.recurringSeriesId);

  // Pass 1: legacy key -> series id, so id-less rows join their series.
  const legacyToSeries = new Map<string, string>();
  sorted.forEach((budget) => {
    (budget.transactions || []).forEach((trx) => {
      if (inSeries(trx) && trx.recurringSeriesId) legacyToSeries.set(recurringLegacyKey(trx), trx.recurringSeriesId);
    });
  });

  // Pass 2: keep only each series' most recent month.
  const groups = new Map<string, { month: string; rows: Transaction[]; seriesId?: string }>();
  sorted.forEach((budget) => {
    (budget.transactions || []).forEach((trx) => {
      if (!inSeries(trx)) return;
      const legacy = recurringLegacyKey(trx);
      const seriesId = trx.recurringSeriesId ?? legacyToSeries.get(legacy);
      const key = seriesId ?? `legacy:${legacy}`;
      const group = groups.get(key);
      if (!group || budget.month > group.month) {
        groups.set(key, { month: budget.month, rows: [trx], seriesId });
      } else if (budget.month === group.month) {
        group.rows.push(trx);
      }
    });
  });

  const templates: Transaction[] = [];
  groups.forEach((group) => {
    const live = group.rows.filter((r) => r.recurring && !r.deleted);
    if (live.length === 0) return; // deleted or unchecked in its latest month: series stopped

    const chosen = [...live].sort((a, b) => {
      if (isCleared(a) !== isCleared(b)) return isCleared(a) ? -1 : 1;
      return (b.date || '').localeCompare(a.date || '');
    })[0];

    const step = INTERVAL_MONTHS[chosen.recurringInterval || 'Monthly'] ?? 1;
    const missedDueMonth = loadedMonths.some((m) => m > group.month && monthsBetween(group.month, m) % step === 0);
    if (missedDueMonth) return; // a later budget was due a copy and has none: series stopped

    templates.push({ ...chosen, recurringSeriesId: group.seriesId ?? newId() });
  });

  return templates;
}

/** True when `candidate` is a copy of the same recurring series as `source`. */
export function isSameRecurringSeries(candidate: Transaction, source: Transaction): boolean {
  if (!candidate || !source) return false;
  if (candidate.recurringSeriesId && source.recurringSeriesId) {
    return candidate.recurringSeriesId === source.recurringSeriesId;
  }
  // Rows written by older app builds may lack the id: fall back to the legacy key.
  return recurringLegacyKey(candidate) === recurringLegacyKey(source);
}

/**
 * Brings an existing future-month copy in line with an edited recurring
 * transaction: the edited amount, merchant, categories and recurrence win,
 * while the copy keeps its own id, month, date and bank-linkage fields.
 */
export function applyRecurringEdit(copy: Transaction, edited: Transaction): Transaction {
  return {
    ...copy,
    merchant: edited.merchant,
    amount: edited.amount,
    categories: (edited.categories || []).map((c) => ({ ...c })),
    notes: edited.notes,
    isIncome: edited.isIncome,
    transactionType: edited.transactionType,
    fundedByGoalId: edited.fundedByGoalId,
    recurring: edited.recurring,
    recurringInterval: edited.recurringInterval,
    recurringSeriesId: edited.recurringSeriesId ?? copy.recurringSeriesId,
  };
}
