import type { Transaction } from '../types';

/**
 * "Bank wins" when a budget transaction is matched to a bank row: the bank's
 * posted amount replaces the budget estimate, so the next month's recurring
 * copy (which copies the most recent instance) carries the real amount.
 *
 * Only a transaction with a single category split is changed (the split moves
 * with it). A split transaction keeps its amounts, because there is no safe
 * way to decide which category absorbs the difference; `splitLeftUnchanged`
 * tells the caller to say so. Transfers are never changed.
 */
export function applyBankAmount(
  transaction: Transaction,
  bankAmount: number,
): { transaction: Transaction; amountChanged: boolean; splitLeftUnchanged: boolean } {
  const bank = Math.abs(Number(bankAmount) || 0);
  const current = Number(transaction.amount) || 0;
  const differs = bank > 0 && Math.round(bank * 100) !== Math.round(current * 100);

  if (!differs || transaction.transactionType === 'transfer') {
    return { transaction, amountChanged: false, splitLeftUnchanged: false };
  }

  const categories = transaction.categories || [];
  if (categories.length > 1) {
    return { transaction, amountChanged: false, splitLeftUnchanged: true };
  }

  return {
    transaction: {
      ...transaction,
      amount: bank,
      categories: categories.length === 1 ? [{ ...categories[0], amount: bank }] : categories,
    },
    amountChanged: true,
    splitLeftUnchanged: false,
  };
}
