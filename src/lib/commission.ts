// Commission for clients paid on what is collected: either one flat rate for everything or a
// rate per aging bucket (KCB Mopesa's sheets are buckets). The pure math is in
// ./commission-math; this file is the database side.
//
// How it fits together:
//  - A client's settings (rates + the agent's share) are edited in Settings and saved through
//    saveCommissionSettings, which then reprices stored payments (recomputeClientCommission).
//  - Every import also reprices at the end, so a payment is never left on stale numbers.
//  - The agent credited is whoever held the account ON THE DAY IT WAS PAID (latest Assignment
//    at or before the payment date; the debtor's current agent only if there is no history).
//  - The bucket a payment came from is always stored, even before any rate exists, so rates
//    can be set — or changed — after a file is imported.

import { prisma } from './db';
import { Prisma } from '@prisma/client';
import { BUCKET_ORDER, DEFAULT_RATES, canonicalizeBucket, normBucket, type CanonicalBucket, type CommissionBucket, type CommissionSettings, type CommissionData } from './commission-math';
import { monthBounds } from './performance-history-keys';
import type { ReconciliationRow } from './excel';

export * from './commission-math';

export interface ClientCommissionConfig {
  rateByScope: Map<CommissionBucket, number>;
  agentShare: number;
}

/** A client's saved settings, as the editable shape. Mode 'off' = no CommissionRate rows. */
export async function loadCommissionSettings(clientId: string): Promise<CommissionSettings | null> {
  const [client, rates] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { agentCommissionShare: true } }),
    prisma.commissionRate.findMany({ where: { clientId } }),
  ]);
  if (!client) return null;
  const flat = rates.find((r) => r.bucket === 'FLAT');
  const bucketRates: CommissionSettings['bucketRates'] = {};
  for (const r of rates) if (normBucket(r.bucket)) bucketRates[r.bucket as CanonicalBucket] = r.rate;
  return {
    mode: flat ? 'flat' : rates.length > 0 ? 'bucket' : 'off',
    flatRate: flat?.rate ?? null,
    bucketRates,
    agentShare: client.agentCommissionShare,
  };
}

/** Replaces a client's rates and agent share in one go. Does not reprice — call
 *  recomputeClientCommission afterwards (saveCommissionSettings does both). */
async function writeSettings(clientId: string, s: CommissionSettings) {
  await prisma.$transaction([
    prisma.commissionRate.deleteMany({ where: { clientId } }),
    ...(s.mode === 'flat' && s.flatRate !== null
      ? [prisma.commissionRate.create({ data: { clientId, bucket: 'FLAT', rate: s.flatRate } })]
      : s.mode === 'bucket'
        ? Object.entries(s.bucketRates).map(([bucket, rate]) => prisma.commissionRate.create({ data: { clientId, bucket, rate: rate as number } }))
        : []),
    prisma.client.update({ where: { id: clientId }, data: { agentCommissionShare: s.agentShare } }),
  ]);
}

export async function saveCommissionSettings(clientId: string, s: CommissionSettings) {
  const before = await loadCommissionSettings(clientId);
  await writeSettings(clientId, s);
  if (before && before.mode !== 'off' && s.mode === 'off') {
    // Tracking switched off on purpose: drop the figures it had produced so nothing keeps showing them.
    await prisma.reconciliationEntry.updateMany({
      where: { reconciliation: { clientId } },
      data: { companyCommission: null, agentCommission: null },
    });
  }
  return recomputeClientCommission(clientId);
}

/**
 * Whether commission tracking is "on" for a client is decided entirely by whether they
 * have any CommissionRate rows at all (see Admin Settings) — zero rows means null here,
 * and every caller treats null as "skip commission math, behave exactly as before this
 * feature existed." A client with SOME but not all five buckets configured gets
 * DEFAULT_RATES filled in for the rest, same as the reference dashboard's own fallback —
 * lets an admin start tracking before every bucket's rate is confirmed. A FLAT row instead
 * applies one client-wide rate to each collection, independent of any workbook sheet name.
 */
export async function loadClientCommissionConfig(clientId: string): Promise<ClientCommissionConfig | null> {
  const s = await loadCommissionSettings(clientId);
  if (!s || s.mode === 'off') return null;
  const rateByScope = new Map<CommissionBucket, number>();
  if (s.mode === 'flat') {
    rateByScope.set('FLAT', s.flatRate as number);
  } else {
    for (const bucket of BUCKET_ORDER) rateByScope.set(bucket, s.bucketRates[bucket] ?? DEFAULT_RATES[bucket]);
  }
  return { rateByScope, agentShare: s.agentShare };
}

/** Prices one row's collected amount at its bucket's rate, and splits agent credit — shared
 * by the reconciliation and daily-sync write paths. `bucket` is what gets stored on the entry:
 * the canonical bucket of the source row whenever it has one, REGARDLESS of whether rates are
 * configured yet (that is what lets rates be set after the file is imported). Commission
 * figures are null when there is no config or the row cannot be priced; `flat` says a flat
 * rate was applied. These stored figures are the starting point — recomputeClientCommission
 * re-derives them from the settings and the agent who held the account on the payment day. */
export function priceRow(
  config: ClientCommissionConfig | null,
  bucketRaw: string | null,
  paidAmount: number,
  hasAssignedAgent: boolean
): { bucket: CommissionBucket | null; flat: boolean; companyCommission: number | null; agentCommission: number | null } {
  const rawBucket = bucketRaw ? canonicalizeBucket(bucketRaw) : null;
  if (!config) return { bucket: rawBucket, flat: false, companyCommission: null, agentCommission: null };
  const flatRate = config.rateByScope.get('FLAT');
  if (flatRate !== undefined) {
    const companyCommission = paidAmount * flatRate;
    return { bucket: rawBucket, flat: true, companyCommission, agentCommission: hasAssignedAgent ? companyCommission * config.agentShare : null };
  }
  if (!rawBucket) return { bucket: null, flat: false, companyCommission: null, agentCommission: null };
  const rate = config.rateByScope.get(rawBucket) ?? DEFAULT_RATES[rawBucket];
  const companyCommission = paidAmount * rate;
  return { bucket: rawBucket, flat: false, companyCommission, agentCommission: hasAssignedAgent ? companyCommission * config.agentShare : null };
}

// ---- Repricing stored payments ----

export interface RecomputeResult {
  /** Payments now carrying a commission. */
  priced: number;
  /** Payments that could not be priced (no bucket recorded and the client is on bucket rates). */
  unpriced: number;
  /** Payments whose bucket was recovered from the stored upload during this run. */
  bucketsRecovered: number;
  /** False when the client has no rates at all (nothing was changed). */
  enabled: boolean;
}

/**
 * Bucket-rate clients: payments recorded before any rate existed have no bucket. The parsed
 * upload (Reconciliation.rawRows) still has every row's sheet name, so recover the bucket
 * for a payment when ALL of that loan's rows in the same upload agree on one — anything
 * ambiguous is left alone rather than guessed.
 */
async function recoverBuckets(clientId: string): Promise<number> {
  const missing = await prisma.reconciliationEntry.findMany({
    where: { paidAmount: { gt: 0 }, OR: [{ bucket: null }, { bucket: 'FLAT' }], reconciliation: { clientId, rawRows: { not: null } } },
    select: { id: true, reconciliationId: true, debtor: { select: { loanRef: true } } },
  });
  if (missing.length === 0) return 0;

  const byRecon = new Map<string, typeof missing>();
  for (const e of missing) byRecon.set(e.reconciliationId, [...(byRecon.get(e.reconciliationId) ?? []), e]);

  let recovered = 0;
  for (const [reconciliationId, entries] of byRecon) {
    const r = await prisma.reconciliation.findUnique({ where: { id: reconciliationId }, select: { rawRows: true } });
    if (!r?.rawRows) continue;
    const buckets = new Map<string, Set<CanonicalBucket | null>>();
    for (const row of JSON.parse(r.rawRows) as ReconciliationRow[]) {
      if (!row.loanRef) continue;
      const set = buckets.get(row.loanRef) ?? new Set();
      set.add(row.bucketRaw ? canonicalizeBucket(row.bucketRaw) : null);
      buckets.set(row.loanRef, set);
    }
    const idsByBucket = new Map<CanonicalBucket, string[]>();
    for (const e of entries) {
      const set = buckets.get(e.debtor.loanRef);
      if (!set || set.size !== 1) continue;
      const [only] = [...set];
      if (!only) continue;
      idsByBucket.set(only, [...(idsByBucket.get(only) ?? []), e.id]);
    }
    for (const [bucket, ids] of idsByBucket) {
      for (let i = 0; i < ids.length; i += 1000) {
        await prisma.reconciliationEntry.updateMany({ where: { id: { in: ids.slice(i, i + 1000) } }, data: { bucket } });
      }
      recovered += ids.length;
    }
  }
  return recovered;
}

/**
 * Re-derives every stored payment's commission for a client from its CURRENT settings:
 *   company commission = amount paid x rate of the payment's bucket (or the flat rate)
 *   agent commission   = company commission x agent share, only if an agent held the account
 *                        on the day it was paid
 * Rollover deletes closed months' payments after saving them to performance history, so what is
 * stored here is the open month(s) — closed months keep the figures they closed with.
 * A client with no rates is left exactly as it is (some clients' files carry their own figure).
 */
export async function recomputeClientCommission(clientId: string): Promise<RecomputeResult> {
  const s = await loadCommissionSettings(clientId);
  if (!s || s.mode === 'off') return { priced: 0, unpriced: 0, bucketsRecovered: 0, enabled: false };

  const bucketsRecovered = s.mode === 'bucket' ? await recoverBuckets(clientId) : 0;

  await prisma.$executeRaw`
    UPDATE "ReconciliationEntry" e
    SET "companyCommission" = x.company,
        "agentCommission" = CASE WHEN x.company IS NOT NULL AND x."holderId" IS NOT NULL THEN x.company * ${s.agentShare}::float END
    FROM (
      SELECT e2.id,
             e2."paidAmount" * (${rateExprFor('e2', s)}) AS company,
             CASE WHEN a.id IS NOT NULL THEN a."agentId" ELSE d."assignedAgentId" END AS "holderId"
      FROM "ReconciliationEntry" e2
      JOIN "Reconciliation" r ON r.id = e2."reconciliationId"
      JOIN "Debtor" d ON d.id = e2."debtorId"
      LEFT JOIN LATERAL (
        SELECT a2.id, a2."agentId" FROM "Assignment" a2
        WHERE a2."debtorId" = e2."debtorId" AND a2."assignedAt" <= COALESCE(e2."paidDate", e2."createdAt")
        ORDER BY a2."assignedAt" DESC LIMIT 1
      ) a ON true
      WHERE r."clientId" = ${clientId} AND e2."paidAmount" > 0
    ) x
    WHERE e.id = x.id
  `;

  const [priced, unpriced] = await Promise.all([
    prisma.reconciliationEntry.count({ where: { paidAmount: { gt: 0 }, companyCommission: { not: null }, reconciliation: { clientId } } }),
    prisma.reconciliationEntry.count({ where: { paidAmount: { gt: 0 }, companyCommission: null, reconciliation: { clientId } } }),
  ]);
  return { priced, unpriced, bucketsRecovered, enabled: true };
}

function rateExprFor(alias: string, s: CommissionSettings): Prisma.Sql {
  if (s.mode === 'flat') return Prisma.sql`${s.flatRate}::float`;
  const col = Prisma.raw(`${alias}."bucket"`);
  return Prisma.sql`CASE ${col} ${Prisma.join(
    BUCKET_ORDER.map((b) => Prisma.sql`WHEN ${b} THEN ${s.bucketRates[b] ?? DEFAULT_RATES[b]}::float`),
    ' '
  )} ELSE NULL END`;
}

/** Fire-and-forget safety wrapper for import paths: an import must never fail because
 *  repricing did — the next settings save or import reprices again. */
export async function recomputeClientCommissionSafe(clientId: string): Promise<void> {
  try {
    await recomputeClientCommission(clientId);
  } catch (e) {
    console.error('Commission repricing failed for client', clientId, e);
  }
}

// ---- Reading payments for a month, grouped by bucket and by the agent who held the account ----

export async function getCommissionData(clientId: string, month: string): Promise<CommissionData> {
  const { start, end } = monthBounds(month);
  const rows = await prisma.$queryRaw<
    { bucket: string | null; agentId: string | null; agentName: string | null; loanRef: string; paidAmount: number }[]
  >`
    SELECT e."bucket", d."loanRef", e."paidAmount"::float AS "paidAmount",
           CASE WHEN a.id IS NOT NULL THEN a."agentId" ELSE d."assignedAgentId" END AS "agentId",
           CASE WHEN a.id IS NOT NULL THEN COALESCE(ua.name, a."agentName") ELSE ud.name END AS "agentName"
    FROM "ReconciliationEntry" e
    JOIN "Reconciliation" r ON r.id = e."reconciliationId"
    JOIN "Debtor" d ON d.id = e."debtorId"
    LEFT JOIN LATERAL (
      SELECT a2.id, a2."agentId", a2."agentName" FROM "Assignment" a2
      WHERE a2."debtorId" = e."debtorId" AND a2."assignedAt" <= COALESCE(e."paidDate", e."createdAt")
      ORDER BY a2."assignedAt" DESC LIMIT 1
    ) a ON true
    LEFT JOIN "User" ua ON ua.id = a."agentId"
    LEFT JOIN "User" ud ON ud.id = d."assignedAgentId"
    WHERE r."clientId" = ${clientId} AND e."paidAmount" > 0
      AND COALESCE(e."paidDate", e."createdAt") >= ${start} AND COALESCE(e."paidDate", e."createdAt") < ${end}
  `;

  const cells = new Map<string, CommissionData['cells'][number]>();
  const loansByBucket = new Map<string, Set<string>>();
  const loansByAgent = new Map<string, Set<string>>();
  const all = new Set<string>();
  const assigned = new Set<string>();
  for (const r of rows) {
    const bucket = normBucket(r.bucket);
    const key = `${bucket ?? ''}|${r.agentId ?? ''}`;
    const cell = cells.get(key) ?? { bucket, agentId: r.agentId, agentName: r.agentName ?? 'Unknown', collections: 0 };
    cell.collections += r.paidAmount;
    cells.set(key, cell);
    const bk = bucket ?? 'UNPRICED';
    loansByBucket.set(bk, (loansByBucket.get(bk) ?? new Set()).add(r.loanRef));
    all.add(r.loanRef);
    if (r.agentId) {
      loansByAgent.set(r.agentId, (loansByAgent.get(r.agentId) ?? new Set()).add(r.loanRef));
      assigned.add(r.loanRef);
    }
  }
  const sizes = (m: Map<string, Set<string>>) => Object.fromEntries([...m].map(([k, v]) => [k, v.size]));
  return {
    cells: [...cells.values()],
    loansByBucket: sizes(loansByBucket),
    loansByAgent: sizes(loansByAgent),
    totalLoans: all.size,
    assignedLoans: assigned.size,
  };
}
