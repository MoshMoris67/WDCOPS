import { Prisma } from '@prisma/client';
import { prisma } from './db';
import {
  loadNamedSheets,
  parseImportRows,
  parseSyncPaymentRows,
  type ImportMapping,
  type ImportRow,
  type SyncPaymentMapping,
} from './excel';
import { assignByCoverageWeight } from './distribution';
import { agentCoverageWeights } from './coverage';
import { applyAssignment } from './assignment';
import { loadClientCommissionConfig, priceRow, recomputeClientCommissionSafe } from './commission';
import { figuresData } from './file-import';
import { discountFor, discountedClosing, parseTiers } from './penalty-discount';

// One INSERT per this many rows — same reasoning as file-import.ts's BATCH_SIZE: keeps any
// single query lightweight regardless of how many genuinely new loans showed up (worst
// case, a first-ever sync where none of the ~26,000-row calling list exists yet).
const BATCH_SIZE = 1000;

function monthRange(now: Date): { start: Date; endExclusive: Date } {
  return {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    endExclusive: new Date(now.getFullYear(), now.getMonth() + 1, 1),
  };
}

function dedupeKey(debtorId: string, paidDate: Date, paidAmount: number): string {
  return `${debtorId}|${paidDate.toISOString()}|${paidAmount}`;
}

/**
 * Runs one daily sync against a File that already exists — see prisma/schema.prisma's
 * FileSync comment for the full picture. Two independent steps, in order:
 *
 * 1. Calling-list diff: any loanRef on the calling-list sheet not already a Debtor on this
 *    File is genuinely new — created and auto-distributed the same coverage-weighted way
 *    reconciliation.ts's new-account path already does (same assignByCoverageWeight/
 *    agentCoverageWeights/applyAssignment calls), except into *this* File rather than a
 *    fresh one, since the whole point is one continuously-extended file, not a new batch
 *    every day. A loanRef already present is left completely untouched — this step only
 *    ever adds debtors, never updates one.
 *
 * 2. Current-month payments: the payments sheet is a full accumulating export (re-sends
 *    the same historical rows every day, confirmed against real Zenka files), so this
 *    filters to the current calendar month and only applies a payment whose exact
 *    (debtor, paidDate, paidAmount) hasn't already been recorded as a ReconciliationEntry —
 *    otherwise every re-upload would double-count the same recoveries. Applied payments
 *    become a real Reconciliation + ReconciliationEntry. A configured flat client rate is
 *    applied to each payment; otherwise a mapped company-commission value from the source
 *    file is retained as-is.
 */
export async function runFileSync(fileSyncId: string): Promise<void> {
  const sync = await prisma.fileSync.findUnique({ where: { id: fileSyncId } });
  if (!sync) return;

  try {
    if (!sync.rawFile || !sync.rawFileName) {
      await prisma.fileSync.update({
        where: { id: fileSyncId },
        data: { status: 'failed', error: 'No stored file to sync — the upload may have been interrupted, re-upload it', parsingStartedAt: null },
      });
      return;
    }

    const file = await prisma.file.findUnique({ where: { id: sync.fileId }, select: { id: true, clientId: true } });
    if (!file) {
      await prisma.fileSync.update({
        where: { id: fileSyncId },
        data: { status: 'failed', error: 'The target file no longer exists', parsingStartedAt: null },
      });
      return;
    }

    const callingListMapping: ImportMapping = sync.callingListMapping ? JSON.parse(sync.callingListMapping) : {};
    const paymentMapping: SyncPaymentMapping = sync.paymentMapping ? JSON.parse(sync.paymentMapping) : {};

    const raw = Buffer.from(sync.rawFile, 'base64');
    const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const sheets = await loadNamedSheets(buffer, sync.rawFileName);
    if (sheets.length < 2) {
      await prisma.fileSync.update({
        where: { id: fileSyncId },
        data: { status: 'failed', error: 'This file needs at least two sheets — a calling list and a payments sheet', rawFile: null, parsingStartedAt: null },
      });
      return;
    }

    // Order matters: new loans first (so a payment on a brand-new loan has a debtor to land on),
    // then payments, then the refresh/close step — which looks at those payments to tell a
    // discounted closure from a plain pay-off.
    const callingList = parseImportRows(sheets[0].rows, callingListMapping).rows;
    const newDebtorsCount = await syncCallingList(file.id, file.clientId, callingList);
    const { appliedCount, skippedCount } = await syncPayments(file.id, file.clientId, sheets[1].rows, paymentMapping);
    await refreshFigures(file.id, file.clientId, callingList);

    await prisma.fileSync.update({
      where: { id: fileSyncId },
      data: {
        status: 'complete',
        newDebtorsCount,
        paymentsAppliedCount: appliedCount,
        paymentsSkippedCount: skippedCount,
        rawFile: null,
        parsingStartedAt: null,
        completedAt: new Date(),
      },
    });
  } catch (err) {
    await prisma.fileSync
      .update({
        where: { id: fileSyncId },
        data: { status: 'failed', error: err instanceof Error ? err.message : 'Sync failed', parsingStartedAt: null },
      })
      .catch(() => {});
  }
}

export async function syncCallingList(fileId: string, clientId: string, rows: ImportRow[]): Promise<number> {
  if (rows.length === 0) return 0;

  const existingLoanRefs = new Set(
    (await prisma.debtor.findMany({ where: { fileId }, select: { loanRef: true } })).map((d) => d.loanRef)
  );

  // Dedupe within this upload too — a loanRef repeated twice in the same calling list
  // (shouldn't happen, but loanRef isn't a unique-constrained column) would otherwise
  // create two debtor rows for the same loan.
  const seen = new Set<string>();
  const newRows = rows.filter((r) => {
    if (existingLoanRefs.has(r.loanRef) || seen.has(r.loanRef)) return false;
    seen.add(r.loanRef);
    return true;
  });
  if (newRows.length === 0) return 0;

  const created: { id: string; balance: number }[] = [];
  for (let i = 0; i < newRows.length; i += BATCH_SIZE) {
    const batch = newRows.slice(i, i + BATCH_SIZE);
    const rowsCreated = await prisma.debtor.createManyAndReturn({
      // Same reasoning as toDebtorData in file-import.ts: a newly-discovered debtor starts
      // at zero recovered, with balance equal to amountOwed, regardless of any separate
      // "current balance" the file supplies — that gap isn't money this system collected.
      data: batch.map((r) => ({
        fileId,
        name: r.name,
        phone1: r.phone1,
        phone2: r.phone2,
        loanRef: r.loanRef,
        amountOwed: r.amountOwed,
        cumulativePaid: 0,
        balance: r.amountOwed,
        extra: Object.keys(r.extra).length > 0 ? r.extra : Prisma.JsonNull,
        ...figuresData(r),
      })),
      select: { id: true, balance: true },
    });
    created.push(...rowsCreated);
  }

  const activeAgentIds = await prisma.debtor
    .findMany({
      where: { file: { clientId }, assignedAgentId: { not: null } },
      distinct: ['assignedAgentId'],
      select: { assignedAgentId: true },
    })
    .then((agentRows) => agentRows.map((r) => r.assignedAgentId!));

  if (activeAgentIds.length > 0) {
    const weights = await agentCoverageWeights(clientId, activeAgentIds);
    const assignment = assignByCoverageWeight(created, weights);
    await applyAssignment(assignment);
  }

  return created.length;
}

export async function syncPayments(
  fileId: string,
  clientId: string,
  table: string[][],
  mapping: SyncPaymentMapping
): Promise<{ appliedCount: number; skippedCount: number }> {
  const { rows } = parseSyncPaymentRows(table, mapping);
  const { start, endExclusive } = monthRange(new Date());
  const thisMonthRows = rows.filter((r) => r.paidDate >= start && r.paidDate < endExclusive);
  if (thisMonthRows.length === 0) return { appliedCount: 0, skippedCount: 0 };
  const commissionConfig = await loadClientCommissionConfig(clientId);

  const loanRefs = [...new Set(thisMonthRows.map((r) => r.loanRef))];
  const debtors = await prisma.debtor.findMany({
    where: { fileId, loanRef: { in: loanRefs } },
    select: { id: true, loanRef: true, amountOwed: true, cumulativePaid: true, assignedAgentId: true },
  });
  const byLoanRef = new Map(debtors.map((d) => [d.loanRef, d]));

  const debtorIds = debtors.map((d) => d.id);
  const alreadyRecorded = debtorIds.length > 0
    ? await prisma.reconciliationEntry.findMany({
        where: { debtorId: { in: debtorIds }, paidDate: { gte: start, lt: endExclusive } },
        select: { debtorId: true, paidDate: true, paidAmount: true },
      })
    : [];
  const recordedKeys = new Set(alreadyRecorded.map((e) => dedupeKey(e.debtorId, e.paidDate!, e.paidAmount)));

  let appliedCount = 0;
  let skippedCount = 0;
  const runningCumulativePaid = new Map<string, number>();
  const debtorUpdates: ReturnType<typeof prisma.debtor.update>[] = [];
  const entryData: {
    debtorId: string; oldBalance: number; newBalance: number; paidAmount: number;
    paidDate: Date; bucket: string | null; dayFrom: number | null; dayTo: number | null; companyCommission: number | null; agentCommission: number | null;
  }[] = [];

  for (const row of thisMonthRows) {
    const debtor = byLoanRef.get(row.loanRef);
    if (!debtor) { skippedCount++; continue; }
    if (recordedKeys.has(dedupeKey(debtor.id, row.paidDate, row.paidAmount))) { skippedCount++; continue; }

    const currentCumulativePaid = runningCumulativePaid.get(debtor.id) ?? debtor.cumulativePaid;
    const oldBalance = Math.max(0, debtor.amountOwed - currentCumulativePaid);
    const newCumulativePaid = currentCumulativePaid + row.paidAmount;
    const newBalance = Math.max(0, debtor.amountOwed - newCumulativePaid);
    runningCumulativePaid.set(debtor.id, newCumulativePaid);

    const priced = priceRow(commissionConfig, null, row.paidAmount, !!debtor.assignedAgentId);
    debtorUpdates.push(prisma.debtor.update({ where: { id: debtor.id }, data: { cumulativePaid: newCumulativePaid, balance: newBalance } }));
    entryData.push({
      debtorId: debtor.id, oldBalance, newBalance, paidAmount: row.paidAmount,
      paidDate: row.paidDate,
      ...priced.store,
      companyCommission: priced.flat ? priced.companyCommission : row.companyCommission,
      agentCommission: priced.flat ? priced.agentCommission : null,
    });
    appliedCount++;
    recordedKeys.add(dedupeKey(debtor.id, row.paidDate, row.paidAmount));
  }

  if (entryData.length > 0) {
    const file = await prisma.file.findUniqueOrThrow({ where: { id: fileId }, select: { clientId: true } });
    // The reconciliation, its entries and the balance updates commit together — the
    // entries are what a later delete reverses, so none of them may land without the rest.
    await prisma.$transaction([
      prisma.reconciliation.create({
        data: {
          clientId: file.clientId,
          fileId,
          type: 'partial',
          receivedAt: new Date(),
          processedAt: new Date(),
          recordCount: entryData.length,
          updatedCount: entryData.length,
          totalUpdated: entryData.reduce((s, e) => s + e.paidAmount, 0),
          status: 'processed',
          entries: { createMany: { data: entryData } },
        },
      }),
      ...debtorUpdates,
    ]);
    // Credit each payment to whoever held the account on its payment day, at today's rates.
    await recomputeClientCommissionSafe(file.clientId);
  }

  return { appliedCount, skippedCount };
}


const REFRESH_BATCH = 1000;
// A "full list" upload that holds fewer than this share of the loans we still treat as open is
// assumed to be partial or the wrong file — closing the rest on that basis would wipe the queue.
const MIN_LIST_SHARE = 0.5;

/**
 * Brings loans we already hold up to date with today's calling list:
 * - refreshes DPD / principal / interest / penalty (stamped with when the file arrived);
 * - closes loans that are no longer on the list (the client's way of saying "settled"), recording
 *   whether the last payment was a discounted one;
 * - reopens a closed loan that is on the list again.
 * Skipped entirely for a list with no such figures, so a client whose file lacks them is unaffected.
 */
export async function refreshFigures(fileId: string, clientId: string, rows: ImportRow[]): Promise<{ refreshed: number; closed: number; reopened: number }> {
  const withFigures = rows.filter((r) => r.dpd !== null || r.principal !== null || r.interest !== null || r.penalty !== null);
  if (withFigures.length === 0) return { refreshed: 0, closed: 0, reopened: 0 };
  const now = new Date();

  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { penaltyDiscountTiers: true } });
  const tiers = parseTiers(client?.penaltyDiscountTiers);

  // 1. Refresh the loans we already have. Only rows whose figures actually differ are written.
  let refreshed = 0;
  for (let i = 0; i < withFigures.length; i += REFRESH_BATCH) {
    const batch = withFigures.slice(i, i + REFRESH_BATCH);
    const values = batch.map((r) => Prisma.sql`(${r.loanRef}, ${r.dpd}::int, ${r.principal}::float8, ${r.interest}::float8, ${r.penalty}::float8)`);
    const updated = await prisma.$executeRaw`
      UPDATE "Debtor" d
      SET "dpd" = v.dpd, "principalOutstanding" = v.principal, "interestOutstanding" = v.interest,
          "penaltyOutstanding" = v.penalty, "figuresAsOf" = ${now}, "updatedAt" = ${now}
      FROM (VALUES ${Prisma.join(values)}) AS v("loanRef", dpd, principal, interest, penalty)
      WHERE d."fileId" = ${fileId} AND d."loanRef" = v."loanRef"`;
    refreshed += updated;
  }

  // 2. Reopen anything closed that is back on the list.
  const onList = new Set(rows.map((r) => r.loanRef));
  const reopen = (
    await prisma.debtor.findMany({ where: { fileId, closedAt: { not: null } }, select: { id: true, loanRef: true, amountOwed: true, cumulativePaid: true } })
  ).filter((d) => onList.has(d.loanRef));
  for (const d of reopen) {
    await prisma.debtor.update({
      where: { id: d.id },
      data: { closedAt: null, closedReason: null, waivedPenalty: null, balance: Math.max(0, d.amountOwed - d.cumulativePaid) },
    });
  }

  // 3. Close what has left the list (guarded, see MIN_LIST_SHARE).
  const open = await prisma.debtor.findMany({
    where: { fileId, closedAt: null },
    select: { id: true, loanRef: true, dpd: true, principalOutstanding: true, interestOutstanding: true, penaltyOutstanding: true, figuresAsOf: true },
  });
  const departing = open.filter((d) => !onList.has(d.loanRef));
  let closed = 0;
  if (departing.length > 0 && open.length - departing.length >= open.length * MIN_LIST_SHARE) {
    // Payments recorded since the figures we held were taken: the closing payment is among them.
    const entries = await prisma.reconciliationEntry.findMany({
      where: { debtorId: { in: departing.map((d) => d.id) }, paidDate: { gte: new Date(now.getTime() - 4 * 86_400_000) } },
      select: { debtorId: true, paidAmount: true, paidDate: true },
    });
    const byDebtor = new Map<string, typeof entries>();
    for (const e of entries) byDebtor.set(e.debtorId, [...(byDebtor.get(e.debtorId) ?? []), e]);

    // Most departing loans have no recent payment to classify: close those in bulk.
    const quiet = departing.filter((d) => !byDebtor.has(d.id));
    for (let i = 0; i < quiet.length; i += 5000) {
      const ids = quiet.slice(i, i + 5000).map((d) => d.id);
      await prisma.debtor.updateMany({ where: { id: { in: ids } }, data: { closedAt: now, closedReason: 'left_list', balance: 0 } });
      closed += ids.length;
    }

    for (const d of departing.filter((x) => byDebtor.has(x.id))) {
      let reason: 'paid' | 'discounted' | 'left_list' = 'left_list';
      let waived: number | null = null;
      const pays = byDebtor.get(d.id) ?? [];
      if (d.principalOutstanding !== null && d.interestOutstanding !== null && d.penaltyOutstanding !== null && pays.length > 0) {
        const figs = { principal: d.principalOutstanding, interest: d.interestOutstanding, penalty: d.penaltyOutstanding };
        const full = discountedClosing(figs, 0).full;
        const total = pays.reduce((s, p) => s + p.paidAmount, 0);
        // The figures we held are at most a few days old, so the tier is tried at today's DPD and
        // the days before it; a payment that matches one of them to the cent is the discounted one.
        const daysOld = d.figuresAsOf ? Math.max(0, Math.round((now.getTime() - d.figuresAsOf.getTime()) / 86_400_000)) : 0;
        const dpds = d.dpd === null ? [] : Array.from({ length: daysOld + 1 }, (_, k) => d.dpd! + k);
        if (tiers) {
          for (const dpd of dpds) {
            const disc = discountFor(tiers, dpd);
            if (disc === 0) continue;
            const q = discountedClosing(figs, disc);
            if (q.waived > 0 && pays.some((p) => Math.abs(p.paidAmount - q.closing) < 1)) {
              reason = 'discounted';
              waived = q.waived;
              break;
            }
          }
        }
        if (reason === 'left_list' && total >= full - 1) reason = 'paid';
      }
      await prisma.debtor.update({ where: { id: d.id }, data: { closedAt: now, closedReason: reason, waivedPenalty: waived, balance: 0 } });
      closed++;
    }
  }
  return { refreshed, closed, reopened: reopen.length };
}
