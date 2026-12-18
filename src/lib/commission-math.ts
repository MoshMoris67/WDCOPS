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

// ---- Day ranges ----
//
// A payment belongs to an aging band by how many days overdue the account was. That comes from
// one of two places, per client: the NAME of the sheet/tab the payment was listed on ("0-59",
// "60-120", "Above 120"), or a DAYS column in the file (a number per row). Either way it is kept
// on the payment as a day range, and matched against the client's own bands at pricing time —
// so bands can be defined (and later changed) freely, and the file never has to be re-imported.

export interface DayRange {
  /** First overdue day of the range; null = unknown (cannot be priced by band). */
  from: number | null;
  /** Last day; null = open-ended ("and above"). */
  to: number | null;
  writtenOff: boolean;
}

/** What the five original fixed bands cover — used to read payments stored before day ranges existed. */
export const LEGACY_RANGES: Record<CanonicalBucket, DayRange> = {
  B30: { from: 30, to: 59, writtenOff: false },
  B60: { from: 60, to: 89, writtenOff: false },
  B90: { from: 90, to: 120, writtenOff: false },
  B120: { from: 121, to: null, writtenOff: false },
  WO: { from: null, to: null, writtenOff: true },
};

/** Reads a sheet name as a day range: "0-59", "60 to 120", "Above 120", "120+", "WO", "Before 90".
 *  Returns null when the label says nothing about days (e.g. "Sheet1") — the payment is then
 *  unpriced rather than guessed. */
export function parseDayRange(raw: string | null | undefined): DayRange | null {
  if (!raw) return null;
  const upper = raw.toUpperCase().trim();
  const key = upper.replace(/[^A-Z0-9]/g, '');
  if (!key) return null;

  if (/WRITTENOFF|WRITEOFF|WRITEOFFS|^WO$|^WOFF$|^WRITTEN$/.test(key)) return { from: null, to: null, writtenOff: true };

  // Open-ended: "Above 120" / "Over 120" / ">120" start the day AFTER the number; "120+" / "120 and above" start on it.
  const above = key.match(/^(?:ABOVE|OVER|MORETHAN|GREATERTHAN|OLDERTHAN)(\d+)$/) ?? upper.match(/^>\s*(\d+)$/);
  if (above) return { from: Number(above[1]) + 1, to: null, writtenOff: false };
  const plus = key.match(/^(\d+)(?:PLUS|ANDABOVE|ANDOVER)$/) ?? upper.match(/^(?:>=)\s*(\d+)$/) ?? upper.match(/^(\d+)\s*\+$/);
  if (plus) return { from: Number(plus[1]), to: null, writtenOff: false };

  // "Before N" / "Up to N" / "Less than N": a preview sheet of loans about to cross into the band
  // that ends at N — the same band as the 30 days before N (the client's own pricing for these).
  const before = key.match(/^(?:BEFORE|UPTO|LESSTHAN|UNDER|BELOW|WITHIN)(\d+)$/);
  if (before) {
    const n = Number(before[1]);
    return { from: Math.max(0, n - 30), to: n - 1, writtenOff: false };
  }

  const range = upper.match(/(\d{1,4})\s*(?:-|–|—|TO|\/)\s*(\d{1,4})/);
  if (range) {
    const lo = Number(range[1]);
    const hi = Number(range[2]);
    if (hi >= lo) return { from: lo, to: hi, writtenOff: false };
  }
  return null;
}

/** A single number of days overdue (from a days column) as a range. */
export function dayRangeOfDays(days: number | null | undefined): DayRange | null {
  if (days === null || days === undefined || !Number.isFinite(days) || days < 0) return null;
  const d = Math.floor(days);
  return { from: d, to: d, writtenOff: false };
}

/** The day range stored on a payment: new payments carry dayFrom/dayTo; older ones only a
 *  fixed-band key (B30…WO). Anything else (null, 'FLAT') is unknown. */
export function rangeOfEntry(e: { bucket?: string | null; dayFrom?: number | null; dayTo?: number | null }): DayRange | null {
  if (e.bucket === 'WO') return { from: null, to: null, writtenOff: true };
  if (e.dayFrom !== null && e.dayFrom !== undefined) return { from: e.dayFrom, to: e.dayTo ?? null, writtenOff: false };
  const b = normBucket(e.bucket);
  return b ? LEGACY_RANGES[b] : null;
}

// ---- Bands ----

export interface Band {
  /** Stable identity: "D0-59", "D121-" or "WO". */
  key: string;
  from: number | null;
  to: number | null;
  writtenOff: boolean;
  rate: number;
}

export const bandKey = (b: { from: number | null; to: number | null; writtenOff: boolean }) =>
  b.writtenOff ? 'WO' : `D${b.from}-${b.to ?? ''}`;

export function bandLabel(b: { from: number | null; to: number | null; writtenOff: boolean }): string {
  if (b.writtenOff) return 'Written off';
  if (b.to === null) return `${b.from}+`;
  return `${b.from}–${b.to}`;
}

/** The standard five bands with the standard rates — the starting point offered in Settings. */
export const STANDARD_BANDS: Band[] = BUCKET_ORDER.map((k) => {
  const r = LEGACY_RANGES[k];
  return { key: bandKey(r), from: r.from, to: r.to, writtenOff: r.writtenOff, rate: DEFAULT_RATES[k] };
});

/** Reads a stored CommissionRate.bucket key back into its range ("D0-59", "D121-", a legacy "B60", "WO"). */
export function rangeOfBandKey(key: string): DayRange | null {
  if (key === 'WO') return { from: null, to: null, writtenOff: true };
  const m = key.match(/^D(\d+)-(\d*)$/);
  if (m) return { from: Number(m[1]), to: m[2] === '' ? null : Number(m[2]), writtenOff: false };
  const legacy = normBucket(key);
  return legacy ? LEGACY_RANGES[legacy] : null;
}

/** Which of the client's bands a payment's day range falls in. A range must sit inside one band
 *  (give or take one day at an edge, see below); one that is split between two (a "60-120" sheet
 *  against 60–89 and 90–120 bands) or fits none is NOT priced — never silently put in the wrong band. */
export function bandFor(bands: Band[], d: DayRange | null): Band | null {
  if (!d) return null;
  if (d.writtenOff) return bands.find((b) => b.writtenOff) ?? null;
  if (d.from === null) return null;
  const from = d.from;
  const hits = bands.filter((b) => {
    if (b.writtenOff || b.from === null) return false;
    if (d.to === null) return b.to === null && b.from <= from + 1; // "Above 120" (121+) fits a 121+ band, "120+" too
    return b.from <= from && (b.to === null || b.to >= d.to);
  });
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 || d.to === null) return null;

  // Sheet names often overlap the band edges by a day ("30-60" and "61-90" against 30–59 and
  // 60–89 bands): a range that is all but one day inside a single band belongs to it. A range
  // that is split between two bands (a "60-120" sheet against 60–89 / 90–120) still fits none.
  const to = d.to;
  const len = to - from + 1;
  const near = bands.filter((b) => {
    if (b.writtenOff || b.from === null) return false;
    const overlap = Math.min(b.to ?? Infinity, to) - Math.max(b.from, from) + 1;
    return overlap >= Math.max(1, len - 1);
  });
  return near.length === 1 ? near[0] : null;
}

// ---- Settings, and commission computed from them ----
//
// Commission is always derived from "what is set right now": a client's rates + agent share are
// applied to each payment's day range, and the agent credited is whoever held the account on the
// day it was paid. Nothing here reads a stored commission figure, so a change in Settings is
// reflected the moment it is made (and in the Settings preview as the admin types).

export type CommissionMode = 'off' | 'flat' | 'bucket';

export interface CommissionSettings {
  mode: CommissionMode;
  /** Used when mode is 'flat'. Fraction, e.g. 0.10 for 10%. */
  flatRate: number | null;
  /** Used when mode is 'bucket': the client's own aging bands. */
  bands: Band[];
  /** The agent's share of the company commission. Fraction, e.g. 0.2 for 20%. */
  agentShare: number;
}

export const UNPRICED = 'UNPRICED';
export const UNPRICED_LABEL = 'Not priced (bucket unknown)';

/** A stored legacy fixed-band key as a canonical bucket, or null ('FLAT', empty, junk). */
export function normBucket(stored: string | null | undefined): CanonicalBucket | null {
  return stored && (BUCKET_ORDER as string[]).includes(stored) ? (stored as CanonicalBucket) : null;
}

/** The rate a payment earns under `s`, or null when it cannot be priced. */
export function rateFor(s: CommissionSettings, d: DayRange | null): number | null {
  if (s.mode === 'flat') return s.flatRate;
  if (s.mode === 'bucket') return bandFor(s.bands, d)?.rate ?? null;
  return null;
}

/** One group of payments: one day range, credited to one agent (null = nobody held the account). */
export interface CommissionCell extends DayRange {
  agentId: string | null;
  agentName: string;
  collections: number;
  /** Server-side only (exact distinct-loan counts); left out of what the Settings preview downloads. */
  loanRefs?: string[];
}

export interface CommissionData {
  cells: CommissionCell[];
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
  const byBucket = new Map<string, CommissionBucketRow & { refs: Set<string> }>();
  const byAgent = new Map<string, CommissionAgentRow & { refs: Set<string> }>();
  const totals = { collections: 0, companyCommission: 0, agentCommission: 0, unpricedCollections: 0 };

  for (const c of data.cells) {
    const band = s.mode === 'bucket' ? bandFor(s.bands, c) : null;
    const rate = s.mode === 'flat' ? s.flatRate : (band?.rate ?? null);
    const company = rate === null ? 0 : c.collections * rate;
    const agent = c.agentId && rate !== null ? company * s.agentShare : 0;
    const key = s.mode === 'flat' ? 'FLAT' : (band?.key ?? UNPRICED);
    const label = key === 'FLAT' ? 'All collections' : key === UNPRICED ? UNPRICED_LABEL : bandLabel(band!);

    const b = byBucket.get(key) ?? { bucket: key, label, loans: 0, collections: 0, companyCommission: 0, agentCommission: 0, refs: new Set<string>() };
    b.collections += c.collections;
    b.companyCommission += company;
    b.agentCommission += agent;
    c.loanRefs?.forEach((r) => b.refs.add(r));
    byBucket.set(key, b);

    totals.collections += c.collections;
    totals.companyCommission += company;
    totals.agentCommission += agent;
    if (rate === null) totals.unpricedCollections += c.collections;

    if (c.agentId) {
      const a = byAgent.get(c.agentId) ?? { agentId: c.agentId, agentName: c.agentName, loans: 0, collections: 0, companyCommission: 0, agentCommission: 0, refs: new Set<string>() };
      a.collections += c.collections;
      a.companyCommission += company;
      a.agentCommission += agent;
      c.loanRefs?.forEach((r) => a.refs.add(r));
      byAgent.set(c.agentId, a);
    }
  }

  const rank = (key: string) => (key === 'FLAT' ? -2 : key === UNPRICED ? 1e9 : key === 'WO' ? 1e9 - 1 : (rangeOfBandKey(key)?.from ?? 0));
  const strip = <T extends { refs: Set<string>; loans: number }>(r: T): Omit<T, 'refs'> => {
    const { refs, ...rest } = r;
    return { ...rest, loans: refs.size };
  };
  return {
    buckets: [...byBucket.values()].sort((x, y) => rank(x.bucket) - rank(y.bucket)).map(strip) as CommissionBucketRow[],
    agents: [...byAgent.values()].sort((x, y) => y.collections - x.collections).map(strip) as CommissionAgentRow[],
    totals,
  };
}

/** Validation shared by the API and the Settings form. Returns an error message or null. */
export function validateSettings(s: CommissionSettings): string | null {
  const okRate = (r: unknown) => typeof r === 'number' && Number.isFinite(r) && r > 0 && r <= 1;
  if (!Number.isFinite(s.agentShare) || s.agentShare < 0 || s.agentShare > 1) return "The agent's share must be between 0% and 100%";
  if (s.mode === 'flat' && !okRate(s.flatRate)) return 'The rate must be above 0% and at most 100%';
  if (s.mode === 'bucket') {
    if (s.bands.length === 0) return 'Add at least one aging band';
    const day = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 0;
    const ranged = s.bands.filter((b) => !b.writtenOff);
    if (s.bands.filter((b) => b.writtenOff).length > 1) return 'Only one written-off row is allowed';
    for (const b of s.bands) {
      if (!okRate(b.rate)) return 'Every rate must be above 0% and at most 100%';
      if (b.writtenOff) continue;
      if (!day(b.from)) return 'Each band needs a first day (0 or more)';
      if (b.to !== null && (!day(b.to) || b.to < (b.from as number))) return 'A band\'s last day cannot be before its first day';
    }
    const sorted = [...ranged].sort((x, y) => (x.from as number) - (y.from as number));
    for (let i = 0; i < sorted.length - 1; i++) {
      const cur = sorted[i];
      const next = sorted[i + 1];
      if (cur.to === null) return 'Only the last band can be open-ended ("and above")';
      if (cur.to >= (next.from as number)) return 'Aging bands cannot overlap';
    }
  }
  return null;
}

/** "Flat 10% of every collection · agent gets 20% …" / "0–59: 4%, 60–120: 8% … · agent gets 20% …". */
export function describeSettings(s: CommissionSettings): string {
  const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
  const share = `agent gets ${pct(s.agentShare)} of company commission`;
  if (s.mode === 'flat') return `Flat ${pct(s.flatRate ?? 0)} of every collection · ${share}`;
  if (s.mode === 'bucket') {
    return [...s.bands].sort((a, b) => (a.writtenOff ? 1 : b.writtenOff ? -1 : (a.from as number) - (b.from as number))).map((b) => `${bandLabel(b)}: ${pct(b.rate)}`).join(', ') + ` · ${share}`;
  }
  return 'Commission tracking is off';
}
