import { strict as assert } from 'node:assert';
import { test } from 'node:test';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore explicit .js import for Node after compilation
import { selectRecurringTemplates, ensureRecurringSeriesId, isSameRecurringSeries, applyRecurringEdit, canonicalMerchantKey } from '../src/utils/recurring.js';
// @ts-ignore explicit .js import for Node after compilation
import { applyBankAmount } from '../src/utils/bankMatch.js';
import type { Transaction } from '../src/types.js';

function tx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? Math.random().toString(36).slice(2),
    date: '2026-10-05',
    merchant: 'Optimum',
    categories: [{ category: 'Internet', amount: overrides.amount ?? 90 }],
    amount: 90,
    notes: '',
    recurring: true,
    recurringInterval: 'Monthly',
    userId: 'ray',
    isIncome: false,
    taxMetadata: [],
    entityId: 'e1',
    ...overrides,
  };
}

let n = 0;
const fixedId = () => `new-${++n}`;

test('amount change: the most recent amount wins and only one copy is made', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ date: '2026-10-05', amount: 90, recurringSeriesId: 'S' })] },
    { month: '2026-11', transactions: [tx({ date: '2026-11-05', amount: 95, recurringSeriesId: 'S' })] },
  ];
  const templates = selectRecurringTemplates(budgets, fixedId);
  assert.equal(templates.length, 1);
  assert.equal(templates[0].amount, 95);
  assert.equal(templates[0].recurringSeriesId, 'S');
});

test('existing duplicates in the latest month fold into one copy, preferring the bank-cleared one', () => {
  const budgets = [
    {
      month: '2026-11',
      transactions: [
        tx({ id: 'old', amount: 90, recurringSeriesId: 'S' }),
        tx({ id: 'new', amount: 95, recurringSeriesId: 'S', status: 'C' }),
      ],
    },
  ];
  const templates = selectRecurringTemplates(budgets, fixedId);
  assert.equal(templates.length, 1);
  assert.equal(templates[0].id, 'new');
});

test('deleting the latest copy stops the series', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ recurringSeriesId: 'S' })] },
    { month: '2026-11', transactions: [tx({ recurringSeriesId: 'S', deleted: true })] },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 0);
});

test('unchecking recurring on the latest copy stops the series', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ recurringSeriesId: 'S' })] },
    { month: '2026-11', transactions: [tx({ recurringSeriesId: 'S', recurring: false })] },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 0);
});

test('a monthly copy missing from a later budget (removed outright) stops the series', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ recurringSeriesId: 'S' })] },
    { month: '2026-11', transactions: [] },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 0);
});

test('a quarterly bill is not stopped by the months in between', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ recurringSeriesId: 'Q', recurringInterval: 'Quarterly' })] },
    { month: '2026-11', transactions: [] },
    { month: '2026-12', transactions: [] },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 1);
});

test('a quarterly bill missing from its due month stops', () => {
  const budgets = [
    { month: '2026-07', transactions: [tx({ recurringSeriesId: 'Q', recurringInterval: 'Quarterly', date: '2026-07-05' })] },
    { month: '2026-10', transactions: [] },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 0);
});

test('id-less rows from older app builds join the series that shares their merchant key', () => {
  const budgets = [
    { month: '2026-10', transactions: [tx({ merchant: 'OPTIMUM ', amount: 90 })] },
    { month: '2026-11', transactions: [tx({ merchant: 'Optimum', amount: 95, recurringSeriesId: 'S' })] },
  ];
  const templates = selectRecurringTemplates(budgets, fixedId);
  assert.equal(templates.length, 1);
  assert.equal(templates[0].amount, 95);
});

test('same merchant on different days of the month stays two series (e.g. two paychecks)', () => {
  const budgets = [
    {
      month: '2026-11',
      transactions: [
        tx({ merchant: 'Flippen Payroll', isIncome: true, date: '2026-11-01', amount: 4000 }),
        tx({ merchant: 'Flippen Payroll', isIncome: true, date: '2026-11-15', amount: 4000 }),
      ],
    },
  ];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 2);
});

test('a legacy group gets one new series id', () => {
  const budgets = [{ month: '2026-11', transactions: [tx({})] }];
  const [template] = selectRecurringTemplates(budgets, () => 'assigned');
  assert.equal(template.recurringSeriesId, 'assigned');
});

test('one-time rows from the same merchant are ignored', () => {
  const budgets = [{ month: '2026-11', transactions: [tx({ recurring: false })] }];
  assert.equal(selectRecurringTemplates(budgets, fixedId).length, 0);
});

test('ensureRecurringSeriesId only assigns to recurring rows without an id', () => {
  assert.equal(ensureRecurringSeriesId(tx({}), () => 'x').recurringSeriesId, 'x');
  assert.equal(ensureRecurringSeriesId(tx({ recurringSeriesId: 'S' }), () => 'x').recurringSeriesId, 'S');
  assert.equal(ensureRecurringSeriesId(tx({ recurring: false }), () => 'x').recurringSeriesId, undefined);
});

test('isSameRecurringSeries and applyRecurringEdit', () => {
  const edited = tx({ id: 'a', amount: 95, recurringSeriesId: 'S', categories: [{ category: 'Internet', amount: 95 }] });
  const copy = tx({ id: 'b', amount: 90, recurringSeriesId: 'S', date: '2026-12-05', budgetMonth: '2026-12' });
  assert.equal(isSameRecurringSeries(copy, edited), true);
  assert.equal(isSameRecurringSeries(tx({ recurringSeriesId: 'T' }), edited), false);
  const updated = applyRecurringEdit(copy, edited);
  assert.equal(updated.id, 'b');
  assert.equal(updated.date, '2026-12-05');
  assert.equal(updated.amount, 95);
  assert.equal(updated.categories[0].amount, 95);
});

test('canonicalMerchantKey folds case, spacing and curly apostrophes', () => {
  assert.equal(canonicalMerchantKey('  McDonald’s   Store '), "mcdonald's store");
  assert.equal(canonicalMerchantKey(''), '(no payee)');
});

test('applyBankAmount: single split takes the bank amount', () => {
  const r = applyBankAmount(tx({ amount: 90 }), 95.37);
  assert.equal(r.amountChanged, true);
  assert.equal(r.transaction.amount, 95.37);
  assert.equal(r.transaction.categories[0].amount, 95.37);
});

test('applyBankAmount: split transactions are left alone and flagged', () => {
  const split = tx({ amount: 90, categories: [{ category: 'A', amount: 50 }, { category: 'B', amount: 40 }] });
  const r = applyBankAmount(split, 95);
  assert.equal(r.amountChanged, false);
  assert.equal(r.splitLeftUnchanged, true);
  assert.equal(r.transaction.amount, 90);
});

test('applyBankAmount: equal amounts and transfers are unchanged', () => {
  assert.equal(applyBankAmount(tx({ amount: 90 }), 90).amountChanged, false);
  assert.equal(applyBankAmount(tx({ amount: 90, transactionType: 'transfer' }), 95).amountChanged, false);
});
