'use client';

import React from 'react';
import { formatMoneyBare, formatMoneyM, currencyCode } from '@/lib/money';
import { t } from '@/i18n';
import { Report, Row, pct, monthLabel, shortMonth, periodLabel, change } from './perf-shared';

// The printed / PDF version of the Overview tab. It is its own layout rather than the screen
// page squeezed onto paper: fixed colours (so dark mode and theme variables cannot wash it
// out), no shadows or animation, an inline SVG chart (backgrounds and canvas are unreliable
// in print), fixed column widths so numbers never wrap, and a repeating table header across
// pages. Shown only when printing; the screen layout is hidden then.

const INK = '#0F172A';
const MUTED = '#64748B';
const LINE = '#E2E8F0';
const NAVY = '#0F2A4A';
const GREEN = '#15803D';
const RED = '#B91C1C';

const PRINT_CSS = `
@page { size: A4 portrait; margin: 12mm; }
@media print {
  html, body, .bg-background { -webkit-print-color-adjust: exact; print-color-adjust: exact; background: #fff !important; }
}
.pr-root { color: ${INK}; font-size: 9pt; line-height: 1.35; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.pr-root * { box-shadow: none !important; }
.pr-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
.pr-table thead { display: table-header-group; }
.pr-table tr { break-inside: avoid; page-break-inside: avoid; }
.pr-table th { background: #F1F5F9; color: ${MUTED}; font-size: 7pt; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; padding: 5px 6px; border-bottom: 1.5px solid ${NAVY}; text-align: right; }
.pr-table th:first-child, .pr-table td:first-child { text-align: left; }
.pr-table td { padding: 4px 6px; border-bottom: 1px solid ${LINE}; text-align: right; white-space: nowrap; }
.pr-table td.name { white-space: normal; overflow-wrap: anywhere; }
.pr-table tbody tr:nth-child(even) td { background-color: #F8FAFC; }
.pr-table tfoot td { font-weight: 700; border-top: 1.5px solid ${NAVY}; border-bottom: 0; background: #F1F5F9; }
.pr-h2 { font-size: 10.5pt; font-weight: 700; margin: 0 0 6px; break-after: avoid; page-break-after: avoid; }
`;

function Kpi({ label, value, sub, delta, accent }: { label: string; value: string; sub?: string; delta?: { text: string; tone: 'up' | 'down' | 'neutral' }; accent?: boolean }) {
  const deltaColor = delta?.tone === 'up' ? GREEN : delta?.tone === 'down' ? RED : MUTED;
  return (
    <div style={{ border: `1px solid ${LINE}`, borderLeft: `3px solid ${accent ? GREEN : NAVY}`, borderRadius: 4, padding: '7px 9px', background: '#fff', breakInside: 'avoid' }}>
      <div style={{ fontSize: '6.5pt', letterSpacing: '.06em', textTransform: 'uppercase', color: MUTED, fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: '15pt', fontWeight: 700, color: accent ? GREEN : INK, lineHeight: 1.2, marginTop: 2 }}>{value}</div>
      <div style={{ fontSize: '7pt', color: MUTED, marginTop: 1, minHeight: '9pt' }}>
        {delta?.text && <span style={{ color: deltaColor, fontWeight: 700, marginRight: 4 }}>{delta.tone === 'up' ? '▲' : delta.tone === 'down' ? '▼' : '•'} {delta.text}</span>}
        {sub}
      </div>
    </div>
  );
}

function TrendChart({ report }: { report: Report }) {
  const W = 720;
  const H = 150;
  const padTop = 16;
  const padBottom = 20;
  const max = Math.max(1, ...report.trend.map((p) => p.recovered));
  const slot = W / report.trend.length;
  const barW = slot * 0.58;
  const inPeriod = new Set(report.months.map((m) => m.month));
  const strip = (n: number) => formatMoneyM(n).replace(`${currencyCode()} `, '');
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }} role="img" aria-label={t('Recovered, last 12 months')}>
      <line x1={0} x2={W} y1={H - padBottom} y2={H - padBottom} stroke={LINE} />
      {report.trend.map((p, i) => {
        const h = p.recovered > 0 ? Math.max(2, (p.recovered / max) * (H - padTop - padBottom)) : 0;
        const x = i * slot + (slot - barW) / 2;
        const y = H - padBottom - h;
        const active = inPeriod.has(p.month);
        return (
          <g key={p.month}>
            <rect x={x} y={y} width={barW} height={h} rx={2} fill={active ? NAVY : '#CBD5E1'} />
            {p.recovered > 0 && (
              <text x={x + barW / 2} y={y - 3} textAnchor="middle" fontSize={8} fill={active ? INK : MUTED} fontWeight={active ? 700 : 400}>
                {strip(p.recovered)}
              </text>
            )}
            <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize={8.5} fill={active ? INK : MUTED} fontWeight={active ? 700 : 400}>
              {shortMonth(p.month)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Breakdown({ title, firstCol, rows, totals, ranked, showSub }: { title: string; firstCol: string; rows: Row[]; totals: Row; ranked?: boolean; showSub?: boolean }) {
  const max = Math.max(1, ...rows.map((r) => r.recovered));
  const code = currencyCode();
  const anyCommission = rows.some((r) => r.agentCommission > 0);
  return (
    <section style={{ marginTop: 16 }}>
      <h2 className="pr-h2">{title}</h2>
      {rows.length === 0 ? (
        <p style={{ color: MUTED }}>{t('No activity in this period.')}</p>
      ) : (
        <table className="pr-table">
          <colgroup>
            <col style={{ width: ranked ? '4%' : '0%' }} />
            <col style={{ width: ranked ? '23%' : '27%' }} />
            <col style={{ width: '17%' }} />
            <col style={{ width: '7%' }} />
            <col style={{ width: '9%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: '8%' }} />
            <col style={{ width: anyCommission ? '16%' : '12%' }} />
          </colgroup>
          <thead>
            <tr>
              <th style={{ textAlign: 'center' }}>{ranked ? '#' : ''}</th>
              <th style={{ textAlign: 'left' }}>{firstCol}</th>
              <th>{t('Recovered')} ({code})</th>
              <th>{t('Rate')}</th>
              <th>{t('Accounts held')}</th>
              <th>{t('Paid')}</th>
              <th>{t('Calls')}</th>
              <th>{t('Promises')}</th>
              <th>{t('Commission')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const share = Math.round((r.recovered / max) * 100);
              return (
                <tr key={r.id}>
                  <td style={{ textAlign: 'center', color: MUTED }}>{ranked ? i + 1 : ''}</td>
                  <td className="name" style={{ textAlign: 'left' }}>
                    {r.name}
                    {showSub && r.subtitle && <div style={{ fontSize: '7pt', color: MUTED }}>{r.subtitle}</div>}
                  </td>
                  <td style={{ fontWeight: 700, backgroundImage: `linear-gradient(to left, #DBEAFE ${share}%, transparent ${share}%)` }}>{formatMoneyBare(r.recovered)}</td>
                  <td>{pct(r.recoveryRate)}</td>
                  <td>{r.accountsAssigned.toLocaleString()}</td>
                  <td>{r.accountsPaid.toLocaleString()}</td>
                  <td>{r.callsMade.toLocaleString()}</td>
                  <td>{r.promisesMade.toLocaleString()}</td>
                  <td>{r.agentCommission ? formatMoneyBare(r.agentCommission) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td />
              <td style={{ textAlign: 'left' }}>{t('Total')}</td>
              <td>{formatMoneyBare(totals.recovered)}</td>
              <td>{pct(totals.recoveryRate)}</td>
              <td>{totals.accountsAssigned.toLocaleString()}</td>
              <td>{totals.accountsPaid.toLocaleString()}</td>
              <td>{totals.callsMade.toLocaleString()}</td>
              <td>{totals.promisesMade.toLocaleString()}</td>
              <td>{totals.agentCommission ? formatMoneyBare(totals.agentCommission) : '—'}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </section>
  );
}

export default function PerformancePrintReport({ report, filterSummary }: { report: Report; filterSummary: string }) {
  const cur = report.totals;
  const prev = report.previousTotals;
  const totalsRow: Row = { id: 'total', name: t('Total'), ...cur };
  return (
    <div className="pr-root hidden print:block">
      <style>{PRINT_CSS}</style>

      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderBottom: `2px solid ${NAVY}`, paddingBottom: 8 }}>
        <div>
          <div style={{ fontSize: '7.5pt', letterSpacing: '.14em', textTransform: 'uppercase', color: MUTED, fontWeight: 700 }}>WellcashOps</div>
          <div style={{ fontSize: '20pt', fontWeight: 800, color: NAVY, lineHeight: 1.15 }}>{t('Performance History')}</div>
          <div style={{ fontSize: '11pt', fontWeight: 600, marginTop: 2 }}>{periodLabel(report.period)}</div>
        </div>
        <div style={{ textAlign: 'right', fontSize: '8pt', color: MUTED }}>
          <div style={{ color: INK }}>{filterSummary}</div>
          <div>{t('Printed {0}', new Date().toLocaleString())}</div>
        </div>
      </header>

      {report.liveMonths.length > 0 && (
        <p style={{ margin: '8px 0 0', padding: '5px 8px', background: '#FFFBEB', border: '1px solid #FDE68A', borderRadius: 4, fontSize: '8pt', color: '#92400E' }}>
          {t('{0} is still in progress — these figures are live and will keep moving until the month is rolled over.', report.liveMonths.map(monthLabel).join(', '))}
        </p>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 12 }}>
        <Kpi accent label={t('Recovered')} value={formatMoneyM(cur.recovered)} delta={change(cur.recovered, prev.recovered)} sub={t('vs {0}', periodLabel(report.previousPeriod))} />
        <Kpi label={t('Recovery rate')} value={pct(cur.recoveryRate)} sub={t('of {0} on the books', formatMoneyM(cur.bookAmount))} />
        <Kpi label={t('Accounts that paid')} value={cur.accountsPaid.toLocaleString()} delta={change(cur.accountsPaid, prev.accountsPaid)} sub={t('of {0} held', cur.accountsAssigned.toLocaleString())} />
        <Kpi label={t('Calls made')} value={cur.callsMade.toLocaleString()} delta={change(cur.callsMade, prev.callsMade)} />
        <Kpi label={t('Promises to pay')} value={cur.promisesMade.toLocaleString()} sub={formatMoneyM(cur.promisedAmount)} />
        <Kpi label={t('Agent commission')} value={formatMoneyM(cur.agentCommission)} sub={cur.agentCommission === 0 ? t('no commission clients') : undefined} />
      </div>

      <section style={{ marginTop: 16, breakInside: 'avoid' }}>
        <h2 className="pr-h2">{t('Recovered, last 12 months')}</h2>
        <div style={{ border: `1px solid ${LINE}`, borderRadius: 4, padding: '8px 10px' }}>
          <TrendChart report={report} />
        </div>
      </section>

      {report.kind === 'quarter' && (
        <section style={{ marginTop: 16, breakInside: 'avoid' }}>
          <h2 className="pr-h2">{t('Month by month')}</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {report.months.map((m) => (
              <div key={m.month} style={{ border: `1px solid ${LINE}`, borderRadius: 4, padding: '6px 9px' }}>
                <div style={{ fontSize: '7.5pt', color: MUTED }}>{monthLabel(m.month)}{m.live ? ` (${t('live')})` : ''}</div>
                <div style={{ fontSize: '12pt', fontWeight: 700 }}>{formatMoneyM(m.recovered)}</div>
                <div style={{ fontSize: '7.5pt', color: MUTED }}>{pct(m.recoveryRate)}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      <Breakdown title={t('By file')} firstCol={t('File')} rows={report.files} totals={totalsRow} showSub />
      <Breakdown title={t('By agent')} firstCol={t('Agent')} rows={report.agents} totals={totalsRow} ranked />

      <p style={{ marginTop: 12, fontSize: '7.5pt', color: MUTED }}>
        {t('A payment counts in the month it was actually paid and is credited to the agent who held the account that day. Recovery rate = recovered ÷ amount owed on the accounts held.')}{' '}
        {t('Amounts in {0}.', currencyCode())}
      </p>
    </div>
  );
}

