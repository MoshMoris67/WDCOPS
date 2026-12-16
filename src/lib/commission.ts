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
//  - The aging band is never stored on a payment, only the day range it came from (the sheet
//    name, or a days column), and it is matched to the client's bands when priced — so bands and
//    rates can be set or changed after a file is imported.

import { prisma } from './db';
import { Prisma } from '@prisma/client';
import {
  STANDARD_BANDS,
  bandFor,
  bandKey,
  dayRangeOfDays,
  normBucket,
  parseDayRange,
  rangeOfBandKey,
  rangeOfEntry,
  rateFor,
  type Band,
  type CommissionData,
  type CommissionSettings,
  type DayRange,
} from './commission-math';
import { monthBounds } from './performance-history-keys';
import type { ReconciliationRow } from './excel';

export * from './commission-math';

/** A client's saved settings, as the editable shape. Mode 'off' = no CommissionRate rows. */
export async function loadCommissionSettings(clientId: string): Promise<CommissionSettings | null> {
  const [client, rates] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { agentCommissionShare: true } }),
    prisma.commissionRate.findMany({ where: { clientId } }),
  ]);
  if (!client) return null;
  const flat = rates.find((r) => r.bucket === 'FLAT');

  const bands: Band[] = [];
  for (const r of rates) {
    if (r.bucket === 'FLAT') continue;
    const range = rangeOfBandKey(r.bucket);
    if (range) bands.push({ key: bandKey(range), from: range.from, to: range.to, writtenOff: range.writtenOff, rate: r.rate });
  }
  // Rates saved before clients could define their own bands are the fixed five, and a band
  // left out used to fall back to the standard rate — keep that for them. Bands saved from
  // Settings are explicit: what is listed is what is priced.
  const onlyFixedBands = rates.length > 0 && rates.every((r) => r.bucket === 'FLAT' || r.bucket === 'WO' || !!normBucket(r.bucket));
  if (!flat && onlyFixedBands) {
    for (const std of STANDARD_BANDS) if (!bands.some((b) => b.key === std.key)) bands.push(std);
  }

  return {
    mode: flat ? 'flat' : rates.length > 0 ? 'bucket' : 'off',
    flatRate: flat?.rate ?? null,
    bands: flat ? [] : bands,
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
        ? s.bands.map((b) => prisma.commissionRate.create({ data: { clientId, bucket: bandKey(b), rate: b.rate } }))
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

/** The settings, or null when the client has no commission tracking. */
export async function loadClientCommissionConfig(clientId: string): Promise<CommissionSettings | null> {
  const s = await loadCommissionSettings(clientId);
  return !s || s.mode === 'off' ? null : s;
}

/** Where a payment's day range comes from: the sheet it was listed on, or a days column. A days
 *  column wins when the row has one. */
export interface BandSource {
  bucketRaw?: string | null;
  daysInArrears?: number | null;
}
export const dayRangeOfSource = (src: BandSource | null | undefined): DayRange | null =>
  src?.daysInArrears !== null && src?.daysInArrears !== undefined ? dayRangeOfDays(src.daysInArrears) : parseDayRange(src?.bucketRaw);

/** What is stored on a ReconciliationEntry so it can be priced (again) later. */
function storeOf(range: DayRange | null) {
  return {
    bucket: range?.writtenOff ? 'WO' : null,
    dayFrom: range && !range.writtenOff ? range.from : null,
    dayTo: range && !range.writtenOff ? range.to : null,
  };
}

/** Prices one payment under the client's current settings — shared by the reconciliation and
 * daily-sync write paths. `store` is what gets saved on the entry about the payment's day range
 * (kept whether or not rates exist yet, which is what lets rates be set after the file is
 * imported). Commission figures are null when there is no config or the payment cannot be priced.
 * They are a starting point: recomputeClientCommission re-derives them from the settings and the
 * agent who held the account on the payment day. */
export function priceRow(
  config: CommissionSettings | null,
  src: BandSource | null,
  paidAmount: number,
  hasAssignedAgent: boolean
): { store: ReturnType<typeof storeOf>; flat: boolean; companyCommission: number | null; agentCommission: number | null } {
  const range = dayRangeOfSource(src);
  const store = storeOf(range);
  if (!config) return { store, flat: false, companyCommission: null, agentCommission: null };
  const rate = rateFor(config, range);
  const companyCommission = rate === null ? null : paidAmount * rate;
  return {
    store,
    flat: config.mode === 'flat',
    companyCommission,
    agentCommission: companyCommission !== null && hasAssignedAgent ? companyCommission * config.agentShare : null,
  };
}

// ---- Repricing stored payments ----

export interface RecomputeResult {
  /** Payments now carrying a commission. */
  priced: number;
  /** Payments that could not be priced (no day range, or it fits none of the client's bands). */
  unpriced: number;
  /** Payments whose days were recovered from the stored upload during this run. */
  bucketsRecovered: number;
  /** False when the client has no rates at all (nothing was changed). */
  enabled: boolean;
}

/**
 * Payments recorded before day ranges were kept have no days. The parsed upload
 * (Reconciliation.rawRows) still has every row's sheet name (and days column, if one was mapped),
 * so recover the range for a payment when ALL of that loan's rows in the same upload agree on one
 * — anything ambiguous is left alone rather than guessed.
 */
async function recoverDays(clientId: string): Promise<number> {
  const missing = await prisma.reconciliationEntry.findMany({
    where: {
      paidAmount: { gt: 0 },
      dayFrom: null,
      NOT: { bucket: { in: ['B30', 'B60', 'B90', 'B120', 'WO'] } },
      reconciliation: { clientId, rawRows: { not: null } },
    },
    select: { id: true, reconciliationId: true, debtor: { select: { loanRef: true } } },
  });
  if (missing.length === 0) return 0;

  const byRecon = new Map<string, typeof missing>();
  for (const e of missing) byRecon.set(e.reconciliationId, [...(byRecon.get(e.reconciliationId) ?? []), e]);

  let recovered = 0;
  for (const [reconciliationId, entries] of byRecon) {
    const r = await prisma.reconciliation.findUnique({ where: { id: reconciliationId }, select: { rawRows: true } });
    if (!r?.rawRows) continue;
    const seen = new Map<string, Map<string, DayRange | null>>();
    for (const row of JSON.parse(r.rawRows) as ReconciliationRow[]) {
      if (!row.loanRef) continue;
      const range = dayRangeOfSource(row);
      const set = seen.get(row.loanRef) ?? new Map();
      set.set(JSON.stringify(range), range);
      seen.set(row.loanRef, set);
    }
    for (const e of entries) {
      const set = seen.get(e.debtor.loanRef);
      if (!set || set.size !== 1) continue;
      const [only] = [...set.values()];
      if (!only) continue;
      await prisma.reconciliationEntry.update({ where: { id: e.id }, data: storeOf(only) });
      recovered++;
    }
  }
  return recovered;
}

/**
 * Re-derives every stored payment's commission for a client from its CURRENT settings:
 *   company commission = amount paid x rate of the band its day range falls in (or the flat rate)
 *   agent commission   = company commission x agent share, only if an agent held the account
 *                        on the day it was paid
 * Rollover deletes closed months' payments after saving them to performance history, so what is
 * stored here is the open month(s) — closed months keep the figures they closed with.
 * A client with no rates is left exactly as it is (some clients' files carry their own figure).
 */
export async function recomputeClientCommission(clientId: string): Promise<RecomputeResult> {
  const s = await loadCommissionSettings(clientId);
  if (!s || s.mode === 'off') return { priced: 0, unpriced: 0, bucketsRecovered: 0, enabled: false };

  const bucketsRecovered = s.mode === 'bucket' ? await recoverDays(clientId) : 0;

  // Payments come in only a handful of distinct (day range) shapes, so work out each shape's rate
  // once and let the database apply them all in a single statement.
  const shapes = await prisma.$queryRaw<{ bucket: string | null; dayFrom: number | null; dayTo: number | null }[]>`
    SELECT DISTINCT e."bucket", e."dayFrom", e."dayTo"
    FROM "ReconciliationEntry" e JOIN "Reconciliation" r ON r.id = e."reconciliationId"
    WHERE r."clientId" = ${clientId} AND e."paidAmount" > 0`;
  const table = shapes.map((sh) => {
    const rate = rateFor(s, rangeOfEntry(sh));
    return Prisma.sql`(${sh.bucket}::text, ${sh.dayFrom}::int, ${sh.dayTo}::int, ${rate}::float)`;
  });
  if (table.length > 0) {
    await prisma.$executeRaw`
      UPDATE "ReconciliationEntry" e
      SET "companyCommission" = x.company,
          "agentCommission" = CASE WHEN x.company IS NOT NULL AND x."holderId" IS NOT NULL THEN x.company * ${s.agentShare}::float END
      FROM (
        SELECT e2.id,
               e2."paidAmount" * m.rate AS company,
               CASE WHEN a.id IS NOT NULL THEN a."agentId" ELSE d."assignedAgentId" END AS "holderId"
        FROM "ReconciliationEntry" e2
        JOIN "Reconciliation" r ON r.id = e2."reconciliationId"
        JOIN "Debtor" d ON d.id = e2."debtorId"
        JOIN (VALUES ${Prisma.join(table)}) AS m(bucket, "dayFrom", "dayTo", rate)
          ON m.bucket IS NOT DISTINCT FROM e2."bucket"
         AND m."dayFrom" IS NOT DISTINCT FROM e2."dayFrom"
         AND m."dayTo" IS NOT DISTINCT FROM e2."dayTo"
        LEFT JOIN LATERAL (
          SELECT a2.id, a2."agentId" FROM "Assignment" a2
          WHERE a2."debtorId" = e2."debtorId" AND a2."assignedAt" <= COALESCE(e2."paidDate", e2."createdAt")
          ORDER BY a2."assignedAt" DESC LIMIT 1
        ) a ON true
        WHERE r."clientId" = ${clientId} AND e2."paidAmount" > 0
      ) x
      WHERE e.id = x.id
    `;
  }

  const [priced, unpriced] = await Promise.all([
    prisma.reconciliationEntry.count({ where: { paidAmount: { gt: 0 }, companyCommission: { not: null }, reconciliation: { clientId } } }),
    prisma.reconciliationEntry.count({ where: { paidAmount: { gt: 0 }, companyCommission: null, reconciliation: { clientId } } }),
  ]);
  return { priced, unpriced, bucketsRecovered, enabled: true };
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

// ---- Reading payments for a month, grouped by day range and by the agent who held the account ----

export async function getCommissionData(clientId: string, month: string): Promise<CommissionData> {
  const { start, end } = monthBounds(month);
  const rows = await prisma.$queryRaw<
    { bucket: string | null; dayFrom: number | null; dayTo: number | null; agentId: string | null; agentName: string | null; loanRef: string; paidAmount: number }[]
  >`
    SELECT e."bucket", e."dayFrom", e."dayTo", d."loanRef", e."paidAmount"::float AS "paidAmount",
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

  const cells = new Map<string, CommissionData['cells'][number] & { refs: Set<string> }>();
  const all = new Set<string>();
  const assigned = new Set<string>();
  for (const r of rows) {
    const range = rangeOfEntry(r) ?? { from: null, to: null, writtenOff: false };
    const key = `${range.writtenOff ? 'WO' : `${range.from}-${range.to}`}|${r.agentId ?? ''}`;
    const cell = cells.get(key) ?? { ...range, agentId: r.agentId, agentName: r.agentName ?? 'Unknown', collections: 0, refs: new Set<string>() };
    cell.collections += r.paidAmount;
    cell.refs.add(r.loanRef);
    cells.set(key, cell);
    all.add(r.loanRef);
    if (r.agentId) assigned.add(r.loanRef);
  }
  return {
    cells: [...cells.values()].map(({ refs, ...c }) => ({ ...c, loanRefs: [...refs] })),
    totalLoans: all.size,
    assignedLoans: assigned.size,
  };
}
