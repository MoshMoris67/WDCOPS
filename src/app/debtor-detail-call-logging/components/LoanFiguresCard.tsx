'use client';

import React from 'react';
import { AlertTriangle, BadgePercent, CheckCircle } from 'lucide-react';
import { t as translate } from '@/i18n';
import { formatMoney, formatMoneyExact } from '@/lib/money';
import { quoteFor, type DiscountTier } from '@/lib/penalty-discount';

export interface LoanFigures {
  dpd: number | null;
  principalOutstanding: number | null;
  interestOutstanding: number | null;
  penaltyOutstanding: number | null;
  figuresAsOf: string | null;
  closedAt: string | null;
  closedReason: string | null;
  waivedPenalty: number | null;
  penaltyDiscountTiers: DiscountTier[] | null;
}

// The client's own figures for this loan, as of the last daily file, plus — for a client that
// offers one — the penalty discount the agent may quote. The amount is only ever shown when the
// figures are fresh enough to be exact (see lib/penalty-discount.ts); otherwise the card says so
// instead of guessing, because a debtor who pays the wrong amount gets no discount at all.
export default function LoanFiguresCard({ f: raw }: { f: Partial<LoanFigures> }) {
  // A debtor cached offline before these fields existed has them undefined, not null.
  const f: LoanFigures = {
    dpd: raw.dpd ?? null,
    principalOutstanding: raw.principalOutstanding ?? null,
    interestOutstanding: raw.interestOutstanding ?? null,
    penaltyOutstanding: raw.penaltyOutstanding ?? null,
    figuresAsOf: raw.figuresAsOf ?? null,
    closedAt: raw.closedAt ?? null,
    closedReason: raw.closedReason ?? null,
    waivedPenalty: raw.waivedPenalty ?? null,
    penaltyDiscountTiers: raw.penaltyDiscountTiers ?? null,
  };
  const hasFigures = f.dpd !== null || f.principalOutstanding !== null || f.penaltyOutstanding !== null;
  if (!hasFigures && !f.closedAt) return null;

  const asOf = f.figuresAsOf ? new Date(f.figuresAsOf) : null;
  const now = new Date();
  const quote = quoteFor(
    f.penaltyDiscountTiers,
    { dpd: f.dpd, principal: f.principalOutstanding, interest: f.interestOutstanding, penalty: f.penaltyOutstanding, asOf },
    now
  );
  const asOfText = asOf ? asOf.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : null;
  const total = f.principalOutstanding !== null && f.interestOutstanding !== null && f.penaltyOutstanding !== null ? f.principalOutstanding + f.interestOutstanding + f.penaltyOutstanding : null;

  const closedLabel =
    f.closedReason === 'discounted' ? translate('Closed with a penalty discount') : f.closedReason === 'paid' ? translate('Paid in full') : translate('No longer on the client\'s list');

  return (
    <div className="bg-card rounded-xl shadow-card border border-border p-5 fade-in space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <h3 className="text-section-header text-foreground">{translate('Loan figures from the client')}</h3>
        {asOfText && <span className="text-xs text-muted-foreground">{translate('As of {0}', asOfText)}</span>}
      </div>

      {f.closedAt && (
        <div className="flex items-start gap-2.5 rounded-lg border border-border bg-secondary/40 p-3 text-sm text-foreground">
          <CheckCircle size={16} className="mt-0.5 shrink-0 text-positive" />
          <div>
            <p className="font-semibold">{closedLabel}</p>
            <p className="text-xs text-muted-foreground">
              {translate('This loan is closed — do not call.')}
              {f.waivedPenalty ? ' ' + translate('Penalty waived: {0}', formatMoney(f.waivedPenalty)) : ''}
            </p>
          </div>
        </div>
      )}

      {hasFigures && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
          {[
            { label: 'Days past due', value: f.dpd === null ? '—' : String(f.dpd + (quote.kind === 'offer' || quote.kind === 'below' ? ageOf(asOf, now) : 0)), hint: quote.kind === 'offer' && quote.estimated ? translate('estimated') : null },
            { label: 'Principal', value: f.principalOutstanding === null ? '—' : formatMoney(f.principalOutstanding) },
            { label: 'Interest', value: f.interestOutstanding === null ? '—' : formatMoney(f.interestOutstanding) },
            { label: 'Penalty', value: f.penaltyOutstanding === null ? '—' : formatMoney(f.penaltyOutstanding) },
            { label: 'Total due', value: total === null ? '—' : formatMoney(total) },
          ].map((x) => (
            <div key={x.label} className="space-y-0.5">
              <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">{translate(x.label)}</p>
              <p className="text-sm font-semibold text-foreground font-tabular">
                {x.value}
                {x.hint && <span className="ml-1 text-xs font-normal text-warning">({x.hint})</span>}
              </p>
            </div>
          ))}
        </div>
      )}

      {!f.closedAt && quote.kind === 'stale' && (
        <div className="flex items-start gap-2.5 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 text-sm text-[#92400E]">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <p>{translate('These figures are {0} days old, so no discount amount is shown — it could be wrong. Wait for the next file from the client.', quote.daysOld)}</p>
        </div>
      )}

      {!f.closedAt && quote.kind === 'below' && (
        <p className="text-xs text-muted-foreground">
          {quote.nextFromDpd !== null
            ? translate('No penalty discount yet — it starts at {0} days past due.', quote.nextFromDpd)
            : translate('No penalty discount applies to this loan.')}
        </p>
      )}

      {!f.closedAt && quote.kind === 'offer' && (
        <div className="rounded-lg border border-[#BBF7D0] bg-[var(--positive-bg)] p-4 space-y-2">
          <div className="flex items-center gap-2 text-positive">
            <BadgePercent size={16} />
            <p className="text-sm font-semibold">
              {translate('Penalty discount available: {0}% off the penalty', Math.round(quote.discount * 100))}
            </p>
          </div>
          {quote.waived > 0 ? (
            <>
              <p className="text-foreground">
                <span className="text-xs text-muted-foreground block">{translate('Tell the client to pay exactly, in ONE payment')}</span>
                <span className="text-2xl font-bold font-tabular">{formatMoneyExact(quote.closing)}</span>
                <span className="ml-2 text-sm text-muted-foreground line-through font-tabular">{formatMoneyExact(quote.full)}</span>
              </p>
              <p className="text-xs text-foreground/80">
                {translate('The client\'s app still shows the full amount. Any other amount, or several smaller payments, is booked as a partial payment and the discount is lost.')}
              </p>
              {quote.estimated && (
                <p className="text-xs text-warning">{translate('Figures are from the previous day\'s file; the days past due were moved on by one day.')}</p>
              )}
            </>
          ) : (
            <p className="text-sm text-foreground">{translate('There is no penalty left to discount on this loan.')}</p>
          )}
        </div>
      )}
    </div>
  );
}

function ageOf(asOf: Date | null, now: Date): number {
  if (!asOf) return 0;
  const day = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
  return Math.max(0, day(now) - day(asOf));
}
