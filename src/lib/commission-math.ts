// Pure commission math — no database, so the Settings screen (a client component) can import
// it to preview commission live as an admin edits rates. The database-backed parts (loading a
// client's config, repricing stored payments) live in ./commission.ts, which re-exports this.
//
// Bucket canonicalisation is close to a direct port of the validated reference tool
// (wellcash-portfolio-dashboard-fixed.html) that already computes this correctly against real files.

export type CanonicalBucket = 'B30' | 'B60' | 'B90' | 'B120' | 'WO';
export type CommissionBucket = CanonicalBucket | 'FLAT';

export const BUCKET_ORDER: CanonicalBucket[] = ['B30', 'B60', 'B90', 'B120', 'WO'];
export const COMMISSION_BUCKET_ORDER: CommissionBucket[] = ['FLAT', ...BUCKET_ORDER];

export const BUCKET_LABELS: Record<CanonicalBucket, string> = {
  B30: '30–59',
  B60: '60–89',
  B90: '90–120',
  B120: 'Above 120',
  WO: 'Written off',
};

// Fallback rates if a client hasn't configured CommissionRate rows for every bucket yet
// — matches the reference tool's own fallbacks and the rates the client stated directly:
// 30-59 → 4%, 60-89 → 7%, 90-120 → 9%, Above 120 / Written off → 10%.
export const DEFAULT_RATES: Record<CanonicalBucket, number> = {
  B30: 0.04,
  B60: 0.07,
  B90: 0.09,
  B120: 0.10,
  WO: 0.10,
};

/**
 * Maps a raw sheet/bucket label (as it actually appears in a client's file — "30-59",
 * "Before 90", "Above 120", "WO", etc.) to a canonical bucket key. Returns null for
 * anything unrecognized rather than guessing, so an admin can see it wasn't priced
 * rather than have it silently mispriced.
 *
 * "Before N" sheets are a client quirk seen in real KCB Mopesa files — a sub-listing of
 * loans about to cross into (or that just crossed into) a band, which duplicate-lists
 * some loans already present under their current band. Per the client's own commission
 * table, "Before 90" prices at the SAME rate as "60-89" (7%) and "Before 120" at the same
 * rate as "90-120" (9%) — i.e. "before N" belongs to the band ending at N, not the band
 * that starts at N. That's what the n<=60/n<=90/n<=120 thresholds below encode.
 */
export function canonicalizeBucket(raw: string | null | undefined): CanonicalBucket | null {
  if (!raw) return null;
  const upper = raw.toUpperCase().trim();
  const key = upper.replace(/[^A-Z0-9]/g, '');
  if (!key) return null;

  if (/WRITTENOFF|WRITEOFF|WRITEOFFS|^WO$|^WOFF$|^WRITTEN$/.test(key)) return 'WO';

  // Open-ended top band: "Above 120", "Over 120", "120+", ">120".
  if (
    /^(?:ABOVE|OVER|MORETHAN|GREATERTHAN|OLDERTHAN)\d+$/.test(key) ||
    /^\d+(?:PLUS|ANDABOVE|ANDOVER)$/.test(key) ||
    /^(?:>|>=)\s*\d+$/.test(upper) ||
    /^\d+\s*\+$/.test(upper)
  ) {
    return 'B120';
  }

  // "Before N" / "Up to N" / "Less than N" style — N is the upper edge of the band the
  // sheet is a preview of, so it belongs to whichever band ENDS at N.
  const beforeMatch = key.match(/^(?:BEFORE|UPTO|LESSTHAN|UNDER|BELOW|WITHIN)(\d+)$/);
  if (beforeMatch) {
    const n = Number(beforeMatch[1]);
    if (n <= 60) return 'B30';
    if (n <= 90) return 'B60';
    if (n <= 120) return 'B90';
    return 'B120';
  }

  // Explicit range: "30-59", "60 to 89", "90–120".
  const rangeMatch = upper.match(/(\d{1,3})\s*(?:-|–|—|TO|\/|–)\s*(\d{1,3})/);
  if (rangeMatch) {
    const lo = Number(rangeMatch[1]);
    if (lo >= 120) return 'B120';
    if (lo >= 90) return 'B90';
    if (lo >= 60) return 'B60';
    if (lo >= 30) return 'B30';
  }

  return null;
}

// ---- Settings, and commission computed from them ----
//
// Commission is always derived from "what is set right now": a client's rates + agent share
// are applied to each payment's bucket, and the agent credited is whoever held the account on
// the day it was paid. Nothing here reads a stored commission figure, so a change in Settings
// is reflected the moment it is made (and in the Settings preview as the admin types).

export type CommissionMode = 'off' | 'flat' | 'bucket';

export interface CommissionSettings {
  mode: CommissionMode;
  /** Used when mode is 'flat'. Fraction, e.g. 0.10 for 10%. */
  flatRate: number | null;
  /** Used when mode is 'bucket'. A bucket left out falls back to DEFAULT_RATES. */
  bucketRates: Partial<Record<CanonicalBucket, number>>;
  /** The agent's share of the company commission. Fraction, e.g. 0.2 for 20%. */
  agentShare: number;
}

export const UNPRICED = 'UNPRICED';
export const UNPRICED_LABEL = 'Not priced (bucket unknown)';

/** A stored ReconciliationEntry.bucket as a canonical bucket, or null ('FLAT', empty, junk). */
export function normBucket(stored: string | null | undefined): CanonicalBucket | null {
  return stored && (BUCKET_ORDER as string[]).includes(stored) ? (stored as CanonicalBucket) : null;
}

/** The rate a payment in `storedBucket` earns under `s`, or null when it cannot be priced. */
export function rateFor(s: CommissionSettings, storedBucket: string | null | undefined): number | null {
  if (s.mode === 'flat') return s.flatRate;
  if (s.mode === 'bucket') {
    const b = normBucket(storedBucket);
    return b ? (s.bucketRates[b] ?? DEFAULT_RATES[b]) : null;
  }
  return null;
}

/** One group of payments: one bucket, credited to one agent (null = nobody held the account). */
export interface CommissionCell {
  bucket: string | null;
  agentId: string | null;
  agentName: string;
  collections: number;
}

export interface CommissionData {
  cells: CommissionCell[];
  /** Distinct loans per normalised bucket (normBucket(...) ?? UNPRICED). */
  loansByBucket: Record<string, number>;
  loansByAgent: Record<string, number>;
  totalLoans: number;
  assignedLoans: number;
}

export interface CommissionBucketRow {
  bucket: string;
  label: string;
  loans: number;
  collections: number;
  companyCommission: number;
  agentCommission: number;
}
export interface CommissionAgentRow {
  agentId: string;
  agentName: string;
  loans: number;
  collections: number;
  companyCommission: number;
  agentCommission: number;
}
export interface CommissionTables {
  buckets: CommissionBucketRow[];
  agents: CommissionAgentRow[];
  totals: { collections: number; companyCommission: number; agentCommission: number; unpricedCollections: number };
}

export function buildCommissionTables(data: CommissionData, s: CommissionSettings): CommissionTables {
  const byBucket = new Map<string, CommissionBucketRow>();
  const byAgent = new Map<string, CommissionAgentRow>();
  const totals = { collections: 0, companyCommission: 0, agentCommission: 0, unpricedCollections: 0 };

  for (const c of data.cells) {
    const rate = rateFor(s, c.bucket);
    const company = rate === null ? 0 : c.collections * rate;
    const agent = c.agentId && rate !== null ? company * s.agentShare : 0;
    const key = s.mode === 'flat' ? 'FLAT' : (normBucket(c.bucket) ?? UNPRICED);
    const label = key === 'FLAT' ? 'All collections' : key === UNPRICED ? UNPRICED_LABEL : BUCKET_LABELS[key as CanonicalBucket];
    const loans = key === 'FLAT' ? data.totalLoans : (data.loansByBucket[key] ?? 0);

    const b = byBucket.get(key) ?? { bucket: key, label, loans, collections: 0, companyCommission: 0, agentCommission: 0 };
    b.collections += c.collections;
    b.companyCommission += company;
    b.agentCommission += agent;
    byBucket.set(key, b);

    totals.collections += c.collections;
    totals.companyCommission += company;
    totals.agentCommission += agent;
    if (rate === null) totals.unpricedCollections += c.collections;

    if (c.agentId) {
      const a = byAgent.get(c.agentId) ?? { agentId: c.agentId, agentName: c.agentName, loans: data.loansByAgent[c.agentId] ?? 0, collections: 0, companyCommission: 0, agentCommission: 0 };
      a.collections += c.collections;
      a.companyCommission += company;
      a.agentCommission += agent;
      byAgent.set(c.agentId, a);
    }
  }

  const order = ['FLAT', ...BUCKET_ORDER, UNPRICED];
  return {
    buckets: [...byBucket.values()].sort((x, y) => order.indexOf(x.bucket) - order.indexOf(y.bucket)),
    agents: [...byAgent.values()].sort((x, y) => y.collections - x.collections),
    totals,
  };
}

/** Validation shared by the API and the Settings form. Returns an error message or null. */
export function validateSettings(s: CommissionSettings): string | null {
  const okRate = (r: unknown) => typeof r === 'number' && Number.isFinite(r) && r > 0 && r <= 1;
  if (!Number.isFinite(s.agentShare) || s.agentShare < 0 || s.agentShare > 1) return "The agent's share must be between 0% and 100%";
  if (s.mode === 'flat' && !okRate(s.flatRate)) return 'The rate must be above 0% and at most 100%';
  if (s.mode === 'bucket') {
    const entries = Object.entries(s.bucketRates);
    if (entries.length === 0) return 'Set at least one bucket rate';
    for (const [k, v] of entries) {
      if (!(BUCKET_ORDER as string[]).includes(k)) return `Unknown bucket ${k}`;
      if (!okRate(v)) return 'Every rate must be above 0% and at most 100%';
    }
  }
  return null;
}

/** "Flat 10% · agent gets 20% of that" / "30–59: 4%, 60–89: 7% … · agent gets 20%". */
export function describeSettings(s: CommissionSettings): string {
  const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
  const share = `agent gets ${pct(s.agentShare)} of company commission`;
  if (s.mode === 'flat') return `Flat ${pct(s.flatRate ?? 0)} of every collection · ${share}`;
  if (s.mode === 'bucket') {
    return BUCKET_ORDER.map((b) => `${BUCKET_LABELS[b]}: ${pct(s.bucketRates[b] ?? DEFAULT_RATES[b])}`).join(', ') + ` · ${share}`;
  }
  return 'Commission tracking is off';
}
