'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { BadgePercent, Plus, Trash2 } from 'lucide-react';
import { toast } from '@/lib/toast';
import { t } from '@/i18n';
import { ZENKA_TIERS, validateTiers, type DiscountTier } from '@/lib/penalty-discount';

interface Row {
  id: number;
  from: string;
  pct: string;
}
let nextId = 1;
// validateTiers() lives in shared code, so its messages are translated here, with literal keys.
function say(problem: string): string {
  switch (problem) {
    case 'Add at least one discount level': return t('Add at least one discount level');
    case 'Days past due must be a whole number, 0 or more': return t('Days past due must be a whole number, 0 or more');
    case 'Each discount must be above 0% and at most 100%': return t('Each discount must be above 0% and at most 100%');
    case 'Two discount levels start on the same day': return t('Two discount levels start on the same day');
    case 'Fill in every level': return t('Fill in every level');
    default: return problem;
  }
}
const toRows = (tiers: DiscountTier[]): Row[] => tiers.map((x) => ({ id: nextId++, from: String(x.fromDpd), pct: String(Math.round(x.discount * 1000) / 10) }));

// Settings > Penalty discount: for a client that lets collectors waive part of the penalty when the
// debtor settles in one exact payment (e.g. Zenka). The debtor card quotes the exact amount from
// these levels and the client's latest daily figures.
export default function PenaltyDiscountCard({ clients, offlineBlocked }: { clients: { id: string; name: string }[]; offlineBlocked: boolean }) {
  const [clientId, setClientId] = useState('');
  const [saved, setSaved] = useState<DiscountTier[] | null | undefined>(undefined); // undefined = loading
  const [on, setOn] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!clientId && clients.length > 0) setClientId(clients[0].id);
  }, [clients, clientId]);

  const load = useCallback(async (id: string) => {
    if (!id) return;
    setSaved(undefined);
    try {
      const res = await fetch(`/api/clients/${id}/penalty-discount`);
      const p = await res.json();
      if (!res.ok) throw new Error(p.error);
      setSaved(p.tiers);
      setOn(!!p.tiers);
      setRows(p.tiers ? toRows(p.tiers) : []);
    } catch {
      setSaved(null);
    }
  }, []);
  useEffect(() => {
    load(clientId);
  }, [clientId, load]);

  const tiers: DiscountTier[] = rows.map((r) => ({ fromDpd: Number(r.from), discount: Number(r.pct) / 100 }));
  const incomplete = rows.some((r) => r.from.trim() === '' || r.pct.trim() === '');
  const problem = !on ? null : incomplete ? 'Fill in every level' : validateTiers(tiers);
  const dirty = saved !== undefined && (on !== !!saved || (on && JSON.stringify([...tiers].sort((a, b) => a.fromDpd - b.fromDpd)) !== JSON.stringify(saved ?? [])));

  async function save() {
    if (problem) return toast.error(say(problem));
    setSaving(true);
    try {
      const res = await fetch(`/api/clients/${clientId}/penalty-discount`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tiers: on ? tiers : null }),
      });
      const p = await res.json();
      if (!res.ok) return toast.error(p.error ? t(p.error) : t('Could not save'));
      toast.success(t('Saved'));
      await load(clientId);
    } catch {
      toast.error(t('Could not reach the server — try again'));
    } finally {
      setSaving(false);
    }
  }

  const input = 'w-28 px-3 py-2 text-sm bg-input border border-border rounded-lg font-tabular focus:outline-none focus:ring-2 focus:ring-ring/50';

  return (
    <div className="bg-card rounded-xl shadow-card border border-border">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <BadgePercent size={16} className="text-primary" />
          <h2 className="text-section-header text-foreground">{t('Penalty discount')}</h2>
        </div>
        <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="px-3 py-1.5 text-sm bg-input border border-border rounded-lg" aria-label={t('Client')}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      {saved === undefined ? (
        <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t('Loading…')}</p>
      ) : (
        <div className="p-5 space-y-4">
          <p className="text-xs text-muted-foreground">
            {t('For a client that waives part of the penalty (never principal or interest) when the debtor settles in one exact payment. The debtor card then shows agents the exact amount to quote, worked out from the client\'s latest daily file. It needs the file to carry days past due, principal, interest and penalty.')}
          </p>

          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={on}
              onChange={(e) => {
                setOn(e.target.checked);
                if (e.target.checked && rows.length === 0) setRows(toRows(ZENKA_TIERS));
              }}
            />
            {t('This client offers a penalty discount')}
          </label>

          {on && (
            <div className="space-y-3">
              <table className="text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pr-3 pb-1 font-medium">{t('From days past due')}</th>
                    <th className="pr-3 pb-1 font-medium">{t('Penalty waived')} %</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td className="pr-3 py-1"><input type="number" min="0" step="1" className={input} value={r.from} onChange={(e) => setRows(rows.map((x) => (x.id === r.id ? { ...x, from: e.target.value } : x)))} placeholder="60" /></td>
                      <td className="pr-3 py-1"><input type="number" min="0" max="100" step="1" className={input} value={r.pct} onChange={(e) => setRows(rows.map((x) => (x.id === r.id ? { ...x, pct: e.target.value } : x)))} placeholder="50" /></td>
                      <td className="py-1">
                        <button type="button" onClick={() => setRows(rows.filter((x) => x.id !== r.id))} className="p-1.5 rounded-md text-muted-foreground hover:bg-[var(--negative-bg)] hover:text-negative" title={t('Delete')}>
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => setRows([...rows, { id: nextId++, from: '', pct: '' }])} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-secondary">
                  <Plus size={13} /> {t('Add level')}
                </button>
                <button type="button" onClick={() => setRows(toRows(ZENKA_TIERS))} className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                  {t('Use Zenka\'s levels (60+ DPD 50%, 120+ 80%, 150+ 100%)')}
                </button>
              </div>
            </div>
          )}

          {problem && <p className="text-xs text-negative">{say(problem)}</p>}

          <button
            onClick={save}
            disabled={saving || offlineBlocked || !dirty || !!problem}
            title={offlineBlocked ? t('Offline — reconnect to save') : undefined}
            className="px-4 py-2 bg-primary text-primary-foreground text-sm font-semibold rounded-lg hover:bg-primary/90 transition-all disabled:opacity-60"
          >
            {saving ? t('Saving…') : t('Save')}
          </button>
        </div>
      )}
    </div>
  );
}
