'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Percent, Plus, Trash2 } from 'lucide-react';
import { toast } from '@/lib/toast';
import { t } from '@/i18n';
import { formatMoneyWhole } from '@/lib/money';
import { monthKey } from '@/lib/performance-history-keys';
import {
  STANDARD_BANDS,
  bandKey,
  buildCommissionTables,
  validateSettings,
  type Band,
  type CommissionData,
  type CommissionMode,
  type CommissionSettings,
} from '@/lib/commission-math';

interface ClientRef {
  id: string;
  name: string;
}

interface PreviewPayload {
  settings: CommissionSettings;
  data: CommissionData;
  month: string;
}

/** A band as typed: text boxes, so "1" on the way to "10" is fine. */
interface BandDraft {
  id: number;
  from: string;
  to: string; // empty = and above
  rate: string; // percent
  writtenOff: boolean;
}

const toPct = (fraction: number | null | undefined) => (fraction === null || fraction === undefined ? '' : String(Math.round(fraction * 1000) / 10));
const fromPct = (s: string) => (s.trim() === '' ? NaN : Number(s) / 100);
let nextId = 1;
const draftOf = (b: Band): BandDraft => ({ id: nextId++, from: b.from === null ? '' : String(b.from), to: b.to === null ? '' : String(b.to), rate: toPct(b.rate), writtenOff: b.writtenOff });

// Settings > Commission. Everything on this card is "what is set now": saving reprices the
// client's stored payments immediately, and the preview underneath recalculates from the
// values being typed — before anything is saved — so the effect of a rate is visible first.
export default function CommissionSettingsCard({ clients, clientHint, offlineBlocked }: { clients: ClientRef[]; clientHint: string; offlineBlocked: boolean }) {
  const [clientId, setClientId] = useState('');
  const [loaded, setLoaded] = useState<PreviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // The draft (what the inputs show).
  const [mode, setMode] = useState<CommissionMode>('off');
  const [flat, setFlat] = useState('');
  const [bands, setBands] = useState<BandDraft[]>([]);
  const [share, setShare] = useState('20');

  useEffect(() => {
    if (!clientId && clients.length > 0) setClientId(clients[0].id);
  }, [clients, clientId]);

  const resetDraft = useCallback((s: CommissionSettings) => {
    setMode(s.mode);
    setFlat(toPct(s.flatRate));
    setBands([...s.bands].sort((a, b) => (a.writtenOff ? 1 : b.writtenOff ? -1 : (a.from as number) - (b.from as number))).map(draftOf));
    setShare(toPct(s.agentShare));
  }, []);

  const load = useCallback(
    async (id: string) => {
      if (!id) return;
      setLoading(true);
      try {
        const res = await fetch(`/api/team/commission?clientId=${encodeURIComponent(id)}&preview=1&month=${monthKey(new Date())}`);
        const payload = await res.json();
        if (!res.ok) throw new Error(payload.error);
        setLoaded({ settings: payload.settings, data: payload.data, month: payload.month });
        resetDraft(payload.settings);
      } catch {
        setLoaded(null);
      } finally {
        setLoading(false);
      }
    },
    [resetDraft]
  );
  useEffect(() => {
    setLoaded(null);
    load(clientId);
  }, [clientId, load]);

  // The draft as settings. Bands with an unreadable box are kept as NaN so validation catches them.
  const draft: CommissionSettings = useMemo(() => {
    const parsed: Band[] = bands.map((b) => {
      const part = { from: b.writtenOff ? null : b.from.trim() === '' ? NaN : Number(b.from), to: b.writtenOff || b.to.trim() === '' ? null : Number(b.to), writtenOff: b.writtenOff };
      return { ...part, key: bandKey(part), rate: fromPct(b.rate) };
    });
    return { mode, flatRate: mode === 'flat' ? fromPct(flat) : null, bands: mode === 'bucket' ? parsed : [], agentShare: fromPct(share) };
  }, [mode, flat, bands, share]);
  const problem = mode === 'off' ? (Number.isFinite(draft.agentShare) ? null : "The agent's share must be between 0% and 100%") : validateSettings(draft);
  const dirty = !!loaded && JSON.stringify(normalise(draft)) !== JSON.stringify(normalise(loaded.settings));

  // Preview: the same payments priced with what is saved vs what is typed. While the draft is
  // incomplete the preview keeps showing the saved figures.
  const saved = useMemo(() => (loaded ? buildCommissionTables(loaded.data, loaded.settings) : null), [loaded]);
  const preview = useMemo(() => {
    if (!loaded) return null;
    if (problem && mode !== 'off') return saved;
    return buildCommissionTables(loaded.data, { ...draft, agentShare: Number.isFinite(draft.agentShare) ? draft.agentShare : loaded.settings.agentShare });
  }, [loaded, draft, problem, mode, saved]);

  async function save() {
    if (problem) {
      toast.error(t(problem));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/clients/${clientId}/commission`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, flatRate: draft.flatRate, bands: draft.bands.map((b) => ({ from: b.from, to: b.to, rate: b.rate, writtenOff: b.writtenOff })), agentShare: draft.agentShare }),
      });
      const payload = await res.json();
      if (!res.ok) {
        toast.error(payload.error || t('Could not save commission settings'));
        return;
      }
      const r = payload.repriced;
      toast.success(r?.enabled ? t('Saved — {0} payments repriced', r.priced) : t('Saved'));
      if (r?.enabled && r.unpriced > 0) toast.error(t('{0} payments could not be priced — their aging band was not recorded when the file was imported', r.unpriced));
      await load(clientId);
    } catch {
      toast.error(t('Could not reach the server — try again'));
    } finally {
      setSaving(false);
    }
  }

  const setBand = (id: number, patch: Partial<BandDraft>) => setBands((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const addBand = () => {
    const last = [...bands].filter((b) => !b.writtenOff).sort((a, b) => Number(a.from) - Number(b.from)).pop();
    const next = last && last.to.trim() !== '' && Number.isFinite(Number(last.to)) ? String(Number(last.to) + 1) : '';
    setBands([...bands, { id: nextId++, from: next, to: '', rate: '', writtenOff: false }]);
  };

  const input = 'w-28 px-3 py-2 text-sm bg-input border border-border rounded-lg font-tabular focus:outline-none focus:ring-2 focus:ring-ring/50';
  const radio = (value: CommissionMode, label: string, hint: string) => (
    <label key={value} className={`flex-1 min-w-[180px] cursor-pointer rounded-lg border p-3 text-sm ${mode === value ? 'border-primary bg-primary/5' : 'border-border'}`}>
      <input type="radio" name="commission-mode" className="mr-2" checked={mode === value} onChange={() => setMode(value)} />
      <span className="font-medium text-foreground">{label}</span>
      <span className="mt-1 block text-xs text-muted-foreground">{hint}</span>
    </label>
  );

  const money = (n: number) => formatMoneyWhole(n);
  const diff = (a: number, b: number) => (Math.abs(a - b) < 0.005 ? null : b - a);
  // Row-by-row differences only make sense when the rows are the same kind (not bands vs one flat row).
  const sameMode = !!loaded && loaded.settings.mode === mode;
  const monthName = loaded ? new Date(`${loaded.month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';

  return (
    <div className="bg-card rounded-xl shadow-card border border-border">
      <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Percent size={16} className="text-primary" />
          <h2 className="text-section-header text-foreground">{t('Commission')}</h2>
        </div>
        <select value={clientId} onChange={(e) => setClientId(e.target.value)} className="px-3 py-1.5 text-sm bg-input border border-border rounded-lg" aria-label={t('Client')}>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      {!clientId ? (
        <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t('Add a client first.')}</p>
      ) : !loaded ? (
        <p className="px-5 py-8 text-center text-sm text-muted-foreground">{loading ? t('Loading…') : t('Could not load commission settings')}</p>
      ) : (
        <div className="p-5 space-y-5">
          <p className="text-xs text-muted-foreground">
            {t('Commission follows whatever is set here, right now. Saving updates every payment already imported this month, and the agent credited is whoever held the account on the day it was paid.')}{' '}
            {t(clientHint)}
          </p>

          <div className="flex flex-wrap gap-3">
            {radio('off', t('No commission'), t('Nothing is calculated for this client.'))}
            {radio('flat', t('One rate for everything'), t('The same percentage on every collection, whatever its aging band.'))}
            {radio('bucket', t('Rate per aging band'), t('Each band has its own percentage, matched by how many days overdue the account was.'))}
          </div>

          {mode === 'flat' && (
            <label className="flex items-center gap-2 text-sm text-foreground">
              {t('Company commission')}
              <input type="number" step="0.1" min="0" max="100" className={input} value={flat} onChange={(e) => setFlat(e.target.value)} placeholder="10" />
              <span className="text-muted-foreground">% {t('of every collection')}</span>
            </label>
          )}

          {mode === 'bucket' && (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                {t('Define the client\'s own bands by days overdue. A payment\'s days come from the name of the sheet it was listed on ("0-59", "60-120", "Above 120") or from a days column mapped when the file is imported. A payment that fits no band, or straddles two, is shown as not priced.')}
              </p>
              <div className="overflow-x-auto">
                <table className="text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="pr-3 pb-1 font-medium">{t('From day')}</th>
                      <th className="pr-3 pb-1 font-medium">{t('To day')}</th>
                      <th className="pr-3 pb-1 font-medium">{t('Commission')} %</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {bands.map((b) => (
                      <tr key={b.id}>
                        {b.writtenOff ? (
                          <td colSpan={2} className="pr-3 py-1 text-foreground">{t('Written off')}</td>
                        ) : (
                          <>
                            <td className="pr-3 py-1"><input type="number" min="0" step="1" className={input} value={b.from} onChange={(e) => setBand(b.id, { from: e.target.value })} placeholder="0" /></td>
                            <td className="pr-3 py-1"><input type="number" min="0" step="1" className={input} value={b.to} onChange={(e) => setBand(b.id, { to: e.target.value })} placeholder={t('and above')} /></td>
                          </>
                        )}
                        <td className="pr-3 py-1"><input type="number" min="0" max="100" step="0.1" className={input} value={b.rate} onChange={(e) => setBand(b.id, { rate: e.target.value })} placeholder="8" /></td>
                        <td className="py-1">
                          <button type="button" onClick={() => setBands(bands.filter((x) => x.id !== b.id))} className="p-1.5 rounded-md text-muted-foreground hover:bg-[var(--negative-bg)] hover:text-negative" title={t('Delete')}>
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={addBand} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-secondary">
                  <Plus size={13} /> {t('Add band')}
                </button>
                {!bands.some((b) => b.writtenOff) && (
                  <button type="button" onClick={() => setBands([...bands, { id: nextId++, from: '', to: '', rate: '', writtenOff: true }])} className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-secondary">
                    <Plus size={13} /> {t('Add written-off row')}
                  </button>
                )}
                <button type="button" onClick={() => setBands(STANDARD_BANDS.map(draftOf))} className="rounded-lg px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground">
                  {t('Use standard bands (30–59, 60–89, 90–120, 121+, written off)')}
                </button>
              </div>
            </div>
          )}

          {mode !== 'off' && (
            <label className="flex flex-wrap items-center gap-2 text-sm text-foreground">
              {t("Agent's share")}
              <input type="number" step="1" min="0" max="100" className={input} value={share} onChange={(e) => setShare(e.target.value)} placeholder="20" />
              <span className="text-muted-foreground">% {t('of the company commission goes to the agent who held the account when it was paid')}</span>
            </label>
          )}

          {problem && mode !== 'off' && <p className="text-xs text-negative">{t(problem)}</p>}

          <div className="flex items-center gap-3">
            <button
              onClick={save}
              disabled={saving || offlineBlocked || !dirty || (!!problem && mode !== 'off')}
              title={offlineBlocked ? t('Offline — reconnect to save') : undefined}
              className="px-4 py-2 bg-primary text-primary-foreground text-sm font-semibold rounded-lg hover:bg-primary/90 transition-all disabled:opacity-60"
            >
              {saving ? t('Saving…') : t('Save commission settings')}
            </button>
            {dirty && (
              <button onClick={() => resetDraft(loaded.settings)} className="text-sm text-muted-foreground hover:text-foreground">
                {t('Undo changes')}
              </button>
            )}
            {dirty && <span className="text-xs text-warning">{t('Not saved yet — the preview below already shows these values.')}</span>}
          </div>

          {/* Live preview */}
          {preview && saved && (
            <div className="rounded-lg border border-border">
              <div className="border-b border-border bg-secondary/30 px-4 py-2.5">
                <h3 className="text-sm font-semibold text-foreground">{t('Preview — {0} payments', monthName)}</h3>
                <p className="text-xs text-muted-foreground">
                  {t('Recalculates as you type. Collections {0} · company commission {1} · agents {2}', money(preview.totals.collections), money(preview.totals.companyCommission), money(preview.totals.agentCommission))}
                  {(() => {
                    const d = diff(saved.totals.companyCommission, preview.totals.companyCommission);
                    return d === null ? null : <span className={d > 0 ? ' text-positive' : ' text-negative'}> ({d > 0 ? '+' : ''}{money(d)} {t('vs saved')})</span>;
                  })()}
                </p>
              </div>

              {mode === 'off' ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t('Commission is off for this client — pick a rate above to see what it would pay.')}</p>
              ) : preview.totals.collections === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted-foreground">{t('No payments recorded for this client this month yet.')}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border text-left text-xs text-muted-foreground">
                        <th className="px-4 py-2 font-medium">{t('Aging band')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('Collections')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('Company commission')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('Agent commission')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.buckets.map((b) => {
                        const was = saved.buckets.find((x) => x.bucket === b.bucket);
                        return (
                          <tr key={b.bucket} className="border-b border-border/60">
                            <td className="px-4 py-2 text-foreground">{t(b.label)}</td>
                            <td className="px-3 py-2 text-right font-tabular">{money(b.collections)}</td>
                            <Change now={b.companyCommission} was={sameMode ? (was?.companyCommission ?? 0) : null} money={money} />
                            <Change now={b.agentCommission} was={sameMode ? (was?.agentCommission ?? 0) : null} money={money} />
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-y border-border text-left text-xs text-muted-foreground">
                        <th className="px-4 py-2 font-medium">{t('Agent (held the account when paid)')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('Collections')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('Agent commission')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.agents.slice(0, 12).map((a) => {
                        const was = saved.agents.find((x) => x.agentId === a.agentId);
                        return (
                          <tr key={a.agentId} className="border-b border-border/60">
                            <td className="px-4 py-2 text-foreground">{a.agentName}</td>
                            <td className="px-3 py-2 text-right font-tabular">{money(a.collections)}</td>
                            <Change now={a.agentCommission} was={sameMode ? (was?.agentCommission ?? 0) : null} money={money} />
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {mode !== 'off' && preview.totals.unpricedCollections > 0 && (
                <p className="border-t border-border px-4 py-2.5 text-xs text-warning">
                  {t('{0} of collections cannot be priced under rates per aging band: the band was not recorded when that file was imported. A single rate for everything prices them.', money(preview.totals.unpricedCollections))}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Change({ now, was, money }: { now: number; was: number | null; money: (n: number) => string }) {
  const d = was === null ? 0 : now - was;
  return (
    <td className="px-3 py-2 text-right font-tabular">
      {money(now)}
      {Math.abs(d) >= 0.005 && <span className={`ml-1 text-xs ${d > 0 ? 'text-positive' : 'text-negative'}`}>({d > 0 ? '+' : ''}{money(d)})</span>}
    </td>
  );
}

// Compare drafts and saved settings on what matters.
function normalise(s: CommissionSettings) {
  return {
    mode: s.mode,
    flat: s.mode === 'flat' ? round(s.flatRate) : null,
    bands: s.mode === 'bucket' ? [...s.bands].map((b) => [b.writtenOff, b.from, b.to, round(b.rate)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : [],
    share: s.mode === 'off' ? null : round(s.agentShare),
  };
}
const round = (n: number | null | undefined) => (n === null || n === undefined || !Number.isFinite(n) ? null : Math.round(n * 10000) / 10000);
