// A full reconciliation file can list one loan more than once: KCB Mopesa's has a loan on a
// "before 60" tab and again on "61-90", and its collections are the sum of the two. These helpers
// make sure that sum is compared with what is already recorded ONCE. Comparing row by row (first
// row replaces the total, later rows add to it) credited the later row again on every upload.

import { dayRangeOfSource } from './commission';
import type { ReconciliationRow } from './excel';

export const loanKey = (row: ReconciliationRow) =>
  row.loanRef ? `ref:${row.loanRef}` : row.phone ? `phone:${row.phone}` : `row:${row.rowNumber}`;

const age = (row: ReconciliationRow) => dayRangeOfSource(row)?.from ?? Number.MAX_SAFE_INTEGER;

/** Youngest aging band first: money already recorded belongs to the earlier days of a loan. */
export const byAge = (a: ReconciliationRow, b: ReconciliationRow) => age(a) - age(b);

/** Puts each loan's rows next to each other, so a processing batch never splits them. */
export function groupRowsByLoan(rows: ReconciliationRow[]): ReconciliationRow[] {
  const groups = new Map<string, ReconciliationRow[]>();
  for (const row of rows) {
    const group = groups.get(loanKey(row));
    if (group) group.push(row);
    else groups.set(loanKey(row), [row]);
  }
  return [...groups.values()].flatMap((group) => group.sort(byAge));
}

/**
 * Splits one debtor's figures from a full file into what is newly paid per row. The file's total
 * for the debtor is the sum of the rows; only the part above `alreadyPaid` is new, and it is
 * taken from the rows beyond the point already recorded.
 */
export function allocateFileTotal(
  rows: ReconciliationRow[],
  alreadyPaid: number
): Map<ReconciliationRow, { paidAmount: number; cumulativePaid: number }> {
  const sorted = [...rows].sort(byAge);
  const total = sorted.reduce((sum, row) => sum + row.amount, 0);
  const result = new Map<ReconciliationRow, { paidAmount: number; cumulativePaid: number }>();
  let running = 0;
  let recorded = alreadyPaid;
  sorted.forEach((row, i) => {
    const start = running;
    running += row.amount;
    const paidAmount = Math.max(0, running - Math.max(start, alreadyPaid));
    // The last row leaves the debtor on exactly the file's total, even if that is lower than before.
    recorded = i === sorted.length - 1 ? total : recorded + paidAmount;
    result.set(row, { paidAmount, cumulativePaid: recorded });
  });
  return result;
}
