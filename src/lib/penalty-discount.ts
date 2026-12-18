// Penalty discount (e.g. Zenka): the client waives part of the PENALTY — never principal or
// interest — when the debtor settles in one exact payment. The share waived depends on how many
// days past due the loan is. Pure maths only, shared by the debtor card, the daily sync and Settings.

export interface DiscountTier {
  /** The tier starts at this many days past due and runs until the next tier starts. */
  fromDpd: number;
  /** Fraction of the penalty waived, 0-1. */
  discount: number;
}

/** What Zenka announced: 60-119 DPD 50%, 120-149 80%, 150+ 100%. */
export const ZENKA_TIERS: DiscountTier[] = [
  { fromDpd: 60, discount: 0.5 },
  { fromDpd: 120, discount: 0.8 },
  { fromDpd: 150, discount: 1 },
];

export function parseTiers(raw: unknown): DiscountTier[] | null {
  if (!Array.isArray(raw)) return null;
  const tiers = raw
    .map((t) => ({ fromDpd: Number((t as DiscountTier)?.fromDpd), discount: Number((t as DiscountTier)?.discount) }))
    .filter((t) => Number.isFinite(t.fromDpd) && Number.isFinite(t.discount));
  return tiers.length > 0 ? tiers.sort((a, b) => a.fromDpd - b.fromDpd) : null;
}

/** Message if the tiers can't be saved, otherwise null. */
export function validateTiers(tiers: DiscountTier[]): string | null {
  if (tiers.length === 0) return 'Add at least one discount level';
  const seen = new Set<number>();
  for (const t of tiers) {
    if (!Number.isInteger(t.fromDpd) || t.fromDpd < 0) return 'Days past due must be a whole number, 0 or more';
    if (!(t.discount > 0 && t.discount <= 1)) return 'Each discount must be above 0% and at most 100%';
    if (seen.has(t.fromDpd)) return 'Two discount levels start on the same day';
    seen.add(t.fromDpd);
  }
  return null;
}

/** The fraction of the penalty waived at this DPD (0 when below every tier). */
export function discountFor(tiers: DiscountTier[], dpd: number): number {
  let d = 0;
  for (const t of [...tiers].sort((a, b) => a.fromDpd - b.fromDpd)) if (dpd >= t.fromDpd) d = t.discount;
  return d;
}

const cents = (n: number) => Math.round(n * 100) / 100;

export interface Figures {
  principal: number;
  interest: number;
  penalty: number;
}

/** principal + interest + (penalty - waived part): what the debtor must pay, in ONE payment. */
export function discountedClosing(f: Figures, discount: number): { closing: number; full: number; waived: number } {
  const waived = cents(f.penalty * discount);
  const full = cents(f.principal + f.interest + f.penalty);
  return { closing: cents(f.principal + f.interest + f.penalty - waived), full, waived };
}

export type Freshness =
  | { state: 'fresh'; daysOld: 0 }
  | { state: 'yesterday'; daysOld: 1 } // one day old: DPD is aged by a day, the amounts are kept
  | { state: 'stale'; daysOld: number }; // 2+ days: no amount is quoted

/** Whole calendar days between when the figures were received and now (in the caller's own days). */
export function freshness(asOf: Date, now: Date): Freshness {
  const day = (d: Date) => Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  const daysOld = Math.max(0, day(now) - day(asOf));
  if (daysOld === 0) return { state: 'fresh', daysOld: 0 };
  if (daysOld === 1) return { state: 'yesterday', daysOld: 1 };
  return { state: 'stale', daysOld };
}

export type Quote =
  | { kind: 'none' } // the client has no discount policy, or no figures for this loan
  | { kind: 'stale'; daysOld: number }
  | { kind: 'below'; dpd: number; nextFromDpd: number | null } // not yet at the first tier
  | { kind: 'offer'; dpd: number; estimated: boolean; discount: number; closing: number; full: number; waived: number; daysOld: number };

/** What an agent may tell the debtor right now. */
export function quoteFor(
  tiers: DiscountTier[] | null,
  debtor: { dpd: number | null; principal: number | null; interest: number | null; penalty: number | null; asOf: Date | null },
  now: Date
): Quote {
  if (!tiers || debtor.dpd === null || debtor.principal === null || debtor.interest === null || debtor.penalty === null || !debtor.asOf) return { kind: 'none' };
  const fresh = freshness(debtor.asOf, now);
  if (fresh.state === 'stale') return { kind: 'stale', daysOld: fresh.daysOld };
  const dpd = debtor.dpd + fresh.daysOld;
  const discount = discountFor(tiers, dpd);
  if (discount === 0) {
    const next = [...tiers].sort((a, b) => a.fromDpd - b.fromDpd).find((t) => t.fromDpd > dpd);
    return { kind: 'below', dpd, nextFromDpd: next ? next.fromDpd : null };
  }
  const { closing, full, waived } = discountedClosing({ principal: debtor.principal, interest: debtor.interest, penalty: debtor.penalty }, discount);
  return { kind: 'offer', dpd, estimated: fresh.daysOld > 0, discount, closing, full, waived, daysOld: fresh.daysOld };
}

/**
 * What the client says is owed right now (principal + interest + penalty from its latest file),
 * or null when we should fall back to our own balance: no such figures, the loan is closed, or
 * the figures are 2+ days old. A day-old figure is still shown — the caller labels it "as of".
 */
export function clientTotalDue(
  f: { principal: number | null; interest: number | null; penalty: number | null; asOf: Date | null; closed: boolean },
  now: Date
): { total: number; asOf: Date } | null {
  if (f.closed || f.principal === null || f.interest === null || f.penalty === null || !f.asOf) return null;
  if (freshness(f.asOf, now).state === 'stale') return null;
  return { total: cents(f.principal + f.interest + f.penalty), asOf: f.asOf };
}
