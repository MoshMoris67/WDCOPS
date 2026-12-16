'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Users, TrendingUp, Wallet, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import Badge from '@/components/ui/Badge';
import ClientCard from '@/components/ui/ClientCard';
import TeamCoverageSection from './TeamCoverageSection';
import ResponsiveList from '@/components/ui/ResponsiveList';
import ListToolbar from '@/components/ui/ListToolbar';
import InlineEditCell from '@/components/ui/InlineEditCell';
import ViewToggle from '@/components/ui/ViewToggle';
import { toast } from '@/lib/toast';
import { clientBadgeVariant } from '@/lib/client-badge';
import { debtorRowTint } from '@/lib/format-rules';
import { useViewMode } from '@/lib/use-view-mode';
import { useCachedQuery } from '@/lib/use-cached-query';
import { getCached, setCached } from '@/lib/offline-cache';
import { useOfflineGuard } from '@/lib/use-offline-guard';
import { formatMoneyM } from '@/lib/money';
import { monthKey } from '@/lib/performance-history-keys';
import { describeSettings } from '@/lib/commission-math';
import { t , localeFor } from '@/i18n';

interface ClientSummary {
  id: string;
  name: string;
  reconciliationType: string;
  debtorCount: number;
  contactRate: number;
  recovered: number;
  totalOwed: number;
  totalBalance: number;
  recentFiles: { id: string; batchLabel: string; receivedDate: string }[];
}

interface AgentSummary {
  id: string;
  name: string;
  role: string;
  status: string;
  assignedCount: number;
  callsToday: number;
  ptpsToday: number;
}

interface DebtorRow {
  id: string;
  name: string;
  phone: string;
  loanRef: string;
  balance: number;
  client: string;
  lastDisposition: string | null;
  lastCallDate: string | null;
  recentlyPaid: boolean;
}

interface FileOption {
  id: string;
  clientId: string;
  batchLabel: string;
}

interface AgentPerfRow {
  fileId: string;
  batchLabel: string;
  clientName: string;
  agentId: string;
  agentName: string;
  assignedCount: number;
  recovered: number;
}

interface CommissionBucketRow {
  bucket: string;
  label: string;
  loans: number;
  collections: number;
  companyCommission: number;
  agentCommission: number;
}

interface CommissionAgentRow {
  agentId: string;
  agentName: string;
  loans: number;
  collections: number;
  companyCommission: number;
  agentCommission: number;
}

interface CommissionCard {
  clientId: string;
  clientName: string;
  buckets: CommissionBucketRow[];
  agents: CommissionAgentRow[];
  agentSharePct: number;
  ratesNote: string;
  unpricedCollections: number;
}

const dispositionVariantMap: Record<string, 'cb' | 'ptp' | 'np' | 'na' | 'hu' | 'nb' | 'db' | 'so' | 'os'> = {
  CB: 'cb', PTP: 'ptp', NP: 'np', NA: 'na', HU: 'hu', NB: 'nb', DB: 'db', SO: 'so', OS: 'os',
};

function formatDate(iso: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(localeFor('en-GB'));
}

export default function TeamDashboardContent() {
  const router = useRouter();
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [clients, setClients] = useState<ClientSummary[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [filterClient, setFilterClient] = useState('All');
  const [filterAgent, setFilterAgent] = useState('All');
  const [filterFile, setFilterFile] = useState('All');
  const [viewMode, setViewMode] = useViewMode('viewMode:debtors');

  const [perfClientId, setPerfClientId] = useState('All');
  const [perfFileId, setPerfFileId] = useState('All');
  const [perfAgentId, setPerfAgentId] = useState('All');
  const [commissionCards, setCommissionCards] = useState<CommissionCard[]>([]);
  const [exportingCommissionClientId, setExportingCommissionClientId] = useState<string | null>(null);
  const [commissionMonth, setCommissionMonth] = useState(() => monthKey(new Date()));

  const { blocked: mutationsBlocked, reason: offlineReason } = useOfflineGuard();

  // Bespoke (not routed through useCachedQuery) because "not authorized" is a real,
  // distinct outcome carried by the response status, not just success/failure — a 403
  // must never be confused with "couldn't reach the server". Still cache-first: render
  // last-known clients/agents instantly, then let a live 403 (if it ever comes back)
  // override that. A network failure with nothing cached just leaves this on "Loading…",
  // which is the honest state for a genuinely first-ever offline visit to this screen.
  const loadOverview = useCallback(async () => {
    const cached = await getCached<{ clients: ClientSummary[]; agents: AgentSummary[] }>('/api/team/overview');
    if (cached) {
      setAuthorized(true);
      setClients(cached.clients ?? []);
      setAgents(cached.agents ?? []);
    }
    try {
      const overviewRes = await fetch('/api/team/overview');
      if (overviewRes.status === 403) {
        setAuthorized(false);
        return;
      }
      const overview = await overviewRes.json();
      setAuthorized(true);
      setClients(overview.clients ?? []);
      setAgents(overview.agents ?? []);
      await setCached('/api/team/overview', overview);
    } catch {
      // Offline — whatever was set from cache above (if anything) stands as-is.
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (authorized === false) router.replace('/agent-dashboard');
  }, [authorized, router]);

  // One request per client (small, fixed-size list) rather than a single combined
  // endpoint — /api/team/commission itself decides per client whether commission
  // tracking is even on (any CommissionRate rows configured; see lib/commission.ts), so
  // most clients resolve to `enabled: false` and are simply left out of the result here.
  useEffect(() => {
    if (!authorized || clients.length === 0) return;
    let cancelled = false;
    (async () => {
      const results = await Promise.all(clients.map(async (c) => {
        try {
          const res = await fetch(`/api/team/commission?clientId=${c.id}&month=${commissionMonth}`);
          const payload = await res.json();
          if (!payload.enabled) return null;
          return {
            clientId: c.id, clientName: c.name, buckets: payload.buckets ?? [], agents: payload.agents ?? [],
            agentSharePct: Math.round((payload.settings?.agentShare ?? 0) * 1000) / 10,
            ratesNote: payload.settings ? describeSettings(payload.settings) : '',
            unpricedCollections: payload.totals?.unpricedCollections ?? 0,
          } as CommissionCard;
        } catch {
          return null;
        }
      }));
      if (!cancelled) setCommissionCards(results.filter((r): r is CommissionCard => r !== null));
    })();
    return () => { cancelled = true; };
  }, [authorized, clients, commissionMonth]);

  async function exportCommission(clientId: string, clientName: string) {
    setExportingCommissionClientId(clientId);
    try {
      const res = await fetch(`/api/team/commission/export?clientId=${encodeURIComponent(clientId)}&month=${commissionMonth}`);
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        toast.error(payload.error || t('Could not export commission report'));
        return;
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const encodedFilename = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
      const filename = encodedFilename ? decodeURIComponent(encodedFilename) : `${clientName}-commission.xlsx`;
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);
      toast.success(t('Commission report exported — check your downloads'));
    } catch {
      toast.error(t('Could not reach the server — try again'));
    } finally {
      setExportingCommissionClientId(null);
    }
  }

  const { data: filesData } = useCachedQuery<{ files: FileOption[] }>(authorized ? '/api/files' : null);
  const files = filesData?.files ?? [];

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filterClient, filterAgent, filterFile]);

  // Bulk-reassign selection — a Set of debtor ids, deliberately kept across page turns
  // (so "select all on this page" across several pages accumulates into one big
  // selection) but cleared whenever the underlying filter/search changes, since a
  // previously-selected debtor may no longer even be part of the new result set.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isSelectingAllMatching, setIsSelectingAllMatching] = useState(false);
  const [bulkTargetAgentId, setBulkTargetAgentId] = useState('');
  const [isBulkReassigning, setIsBulkReassigning] = useState(false);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [debouncedSearch, filterClient, filterAgent, filterFile]);

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Changing the client filter can orphan a previously-selected file that belongs to a
  // different client — clear it rather than silently keeping a mismatched filter applied.
  useEffect(() => {
    if (filterFile !== 'All' && !files.some((f) => f.id === filterFile && (filterClient === 'All' || f.clientId === filterClient))) {
      setFilterFile('All');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterClient]);

  const debtorsUrl = (() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (filterClient !== 'All') params.set('clientId', filterClient);
    if (filterAgent !== 'All') params.set('agentId', filterAgent);
    if (filterFile !== 'All') params.set('fileId', filterFile);
    return `/api/debtors?${params.toString()}`;
  })();
  const {
    data: debtorsData,
    isLoading: debtorsLoading,
    refetch: refetchDebtors,
  } = useCachedQuery<{ debtors: DebtorRow[]; total: number }>(authorized ? debtorsUrl : null);
  const debtors = debtorsData?.debtors ?? [];
  const total = debtorsData?.total ?? 0;

  const perfUrl = (() => {
    const params = new URLSearchParams();
    if (perfClientId !== 'All') params.set('clientId', perfClientId);
    if (perfFileId !== 'All') params.set('fileId', perfFileId);
    if (perfAgentId !== 'All') params.set('agentId', perfAgentId);
    return `/api/team/agent-performance?${params.toString()}`;
  })();
  const {
    data: perfData,
    isLoading: perfLoading,
    refetch: refetchPerf,
  } = useCachedQuery<{ rows: AgentPerfRow[] }>(authorized ? perfUrl : null);
  const perfRows = perfData?.rows ?? [];

  useEffect(() => {
    if (perfFileId !== 'All' && !files.some((f) => f.id === perfFileId && (perfClientId === 'All' || f.clientId === perfClientId))) {
      setPerfFileId('All');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perfClientId]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  async function reassignDebtor(debtor: DebtorRow, agentId: string) {
    const res = await fetch(`/api/debtors/${debtor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ assignedAgentId: agentId }),
    });
    const payload = await res.json();
    if (!res.ok) {
      toast.error(payload.error || t('Reassignment failed'));
      return;
    }
    toast.success(t('{0} reassigned — call history preserved', debtor.name));
    await loadOverview();
    refetchDebtors();
    refetchPerf();
  }

  // Fetches every debtor id matching the current filters (not just the current page) —
  // a lean id-only query (see api/debtors/route.ts's idsOnly mode), so this stays cheap
  // even when "matching filters" means thousands of debtors in one file.
  async function selectAllMatching() {
    setIsSelectingAllMatching(true);
    try {
      const params = new URLSearchParams({ idsOnly: 'true' });
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (filterClient !== 'All') params.set('clientId', filterClient);
      if (filterAgent !== 'All') params.set('agentId', filterAgent);
      if (filterFile !== 'All') params.set('fileId', filterFile);
      const res = await fetch(`/api/debtors?${params.toString()}`);
      const payload = await res.json();
      if (!res.ok) {
        toast.error(payload.error || t('Could not select all matching debtors'));
        return;
      }
      setSelectedIds(new Set(payload.ids as string[]));
    } catch {
      toast.error('Could not reach the server — try again');
    } finally {
      setIsSelectingAllMatching(false);
    }
  }

  async function bulkReassign() {
    if (selectedIds.size === 0 || !bulkTargetAgentId) return;
    const targetAgent = agents.find((a) => a.id === bulkTargetAgentId);
    if (!window.confirm(t('Reassign {0} debtor(s) to {1}? Call history stays with each debtor.', selectedIds.size, targetAgent?.name ?? t('this agent')))) return;

    setIsBulkReassigning(true);
    try {
      const res = await fetch('/api/debtors/bulk-reassign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ debtorIds: [...selectedIds], assignedAgentId: bulkTargetAgentId }),
      });
      const payload = await res.json();
      if (!res.ok) {
        toast.error(payload.error || t('Bulk reassignment failed'));
        return;
      }
      toast.success(
        payload.alreadyAssignedCount > 0
          ? t('{0} debtor(s) reassigned — {1} were already with that agent', payload.movedCount, payload.alreadyAssignedCount)
          : t('{0} debtor(s) reassigned to {1}', payload.movedCount, targetAgent?.name ?? t('the selected agent'))
      );
      setSelectedIds(new Set());
      setBulkTargetAgentId('');
      await loadOverview();
      refetchDebtors();
      refetchPerf();
    } catch {
      toast.error('Could not reach the server — try again');
    } finally {
      setIsBulkReassigning(false);
    }
  }

  if (authorized === null) {
    return <div className="p-6 xl:p-8 2xl:p-10 max-w-screen-2xl mx-auto"><p className="text-sm text-muted-foreground">{t('Loading…')}</p></div>;
  }
  if (authorized === false) return null;

  const totalDebtors = clients.reduce((s, c) => s + c.debtorCount, 0);
  const totalRecovered = clients.reduce((s, c) => s + c.recovered, 0);
  const totalOwed = clients.reduce((s, c) => s + c.totalOwed, 0);

  return (
    <div>
      {/* Gradient header band */}
      <div className="relative overflow-hidden px-6 xl:px-8 2xl:px-10 py-7" style={{ background: 'linear-gradient(135deg, #0F1C3F 0%, #1D4ED8 130%)' }}>
        <div
          className="absolute -top-24 right-0 w-64 h-64 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(245,158,11,0.28) 0%, rgba(245,158,11,0) 70%)' }}
        />
        <div className="max-w-screen-2xl mx-auto relative">
          <h1 className="text-2xl font-bold text-white">{t('Team Overview')}</h1>
          <p className="text-sm text-blue-200 mt-1">{t('Live view across every client file — scoped by file, not by individual, so any admin sees the full picture')}</p>
        </div>
      </div>

      <div className="p-6 xl:p-8 2xl:p-10 max-w-screen-2xl mx-auto space-y-6">

      {/* Branch-wide KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {[
          { label: 'Total Debtors', value: totalDebtors.toLocaleString(), icon: Users, from: '#DBEAFE', to: '#EFF6FF', color: '#1D4ED8' },
          { label: 'Recovered', value: formatMoneyM(totalRecovered), icon: Wallet, from: '#DCFCE7', to: '#F0FDF4', color: '#16A34A' },
          { label: 'Recovery Rate', value: totalOwed > 0 ? `${Math.round((totalRecovered / totalOwed) * 100)}%` : '0%', icon: TrendingUp, from: '#FEF3C7', to: '#FFFBEB', color: '#D97706' },
        ].map((stat) => (
          <div key={stat.label} className="bg-card rounded-xl border border-border shadow-card p-4 flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ background: `linear-gradient(135deg, ${stat.from}, ${stat.to})`, color: stat.color }}
            >
              <stat.icon size={18} />
            </div>
            <div>
              <p className="text-xs text-muted-foreground font-medium">{t(stat.label)}</p>
              <p className="font-tabular font-bold text-lg text-foreground">{stat.value}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Per-client file cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {clients.map((c) => (
          <ClientCard
            key={c.id}
            name={c.name}
            categoryLabel={c.reconciliationType === 'full' ? t('Full Reconciliation') : t('Partial Reconciliation')}
            debtorCount={c.debtorCount}
            contactRate={c.contactRate}
            recovered={c.recovered}
            totalOwed={c.totalOwed}
            totalBalance={c.totalBalance}
            recentFiles={c.recentFiles}
            onClick={() => router.push(`/reports-client-export?clientId=${c.id}`)}
          />
        ))}
        {clients.length === 0 && (
          <p className="text-sm text-muted-foreground col-span-2">{t('No clients yet — import a file to get started.')}</p>
        )}
      </div>

      <TeamCoverageSection agents={agents} />

      <div className="grid grid-cols-1 gap-6">
        {/* Debtor table with reassignment */}
        <div className="bg-card rounded-xl shadow-card border border-border">
          <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-section-header text-foreground">{t('All Debtors')}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t('{0} of {1} debtors', debtors.length, total.toLocaleString())}
                {mutationsBlocked && <span className="ml-2 text-warning">· {offlineReason.replace('make this change', 'reassign')}</span>}
                {total > debtors.length && (
                  <button
                    onClick={selectAllMatching}
                    disabled={isSelectingAllMatching || mutationsBlocked}
                    className="ml-2 text-primary hover:underline disabled:opacity-50 disabled:no-underline"
                  >
                    {isSelectingAllMatching ? t('Selecting…') : t('Select all {0} matching your filters', total.toLocaleString())}
                  </button>
                )}
              </p>
            </div>
            <ListToolbar
              search={debouncedSearch}
              onSearchChange={setDebouncedSearch}
              filters={[
                {
                  key: 'client', value: filterClient, onChange: setFilterClient,
                  options: [{ value: 'All', label: 'All Clients' }, ...clients.map((c) => ({ value: c.id, label: c.name }))],
                },
                {
                  key: 'agent', value: filterAgent, onChange: setFilterAgent,
                  options: [{ value: 'All', label: 'All Agents' }, ...agents.map((a) => ({ value: a.id, label: a.name }))],
                },
                {
                  key: 'file', value: filterFile, onChange: setFilterFile,
                  options: [
                    { value: 'All', label: 'All Files' },
                    ...files
                      .filter((f) => filterClient === 'All' || f.clientId === filterClient)
                      .map((f) => ({ value: f.id, label: f.batchLabel })),
                  ],
                },
              ]}
              action={<ViewToggle value={viewMode} onChange={setViewMode} />}
            />
          </div>

          {selectedIds.size > 0 && (
            <div className="px-5 py-3 border-b border-border bg-primary/5 flex items-center justify-between gap-3 flex-wrap">
              <p className="text-sm font-medium text-foreground">{t('{0} debtor(s) selected', selectedIds.size.toLocaleString())}</p>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={bulkTargetAgentId}
                  onChange={(e) => setBulkTargetAgentId(e.target.value)}
                  disabled={mutationsBlocked}
                  className="text-sm bg-input border border-border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-ring/50 disabled:opacity-50"
                >
                  <option value="">{t('Reassign to…')}</option>
                  {agents.filter((a) => a.status === 'active').map((a) => (
                    <option key={a.id} value={a.id}>{a.name}{a.role === 'admin' ? (' ' + t('(Admin)')) : ''}{' '}{t('— {0} assigned', a.assignedCount)}</option>
                  ))}
                </select>
                <button
                  onClick={bulkReassign}
                  disabled={!bulkTargetAgentId || isBulkReassigning || mutationsBlocked}
                  className="px-3 py-1.5 bg-primary text-primary-foreground text-sm font-semibold rounded-lg hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-60"
                >
                  {isBulkReassigning ? t('Reassigning…') : t('Reassign {0}', selectedIds.size.toLocaleString())}
                </button>
                <button
                  onClick={() => { setSelectedIds(new Set()); setBulkTargetAgentId(''); }}
                  className="text-sm text-muted-foreground hover:text-foreground transition-colors"
                >
                  {t('Clear')}
                </button>
              </div>
            </div>
          )}

          <div className={viewMode === 'deck' ? 'p-4' : 'p-4 md:p-0'}>
            <ResponsiveList
              items={debtors}
              keyFor={(d) => d.id}
              isLoading={debtorsLoading}
              viewMode={viewMode}
              deckColumns="sm:grid-cols-2"
              emptyState={
                debtorsLoading
                  ? <p className="text-sm text-muted-foreground text-center py-8">{t('Loading…')}</p>
                  : <p className="text-sm text-muted-foreground text-center py-8">{t('No debtors match your filters.')}</p>
              }
              renderTableHead={() => (
                <tr className="border-b border-border bg-secondary/30">
                  <th className="px-4 py-2.5 w-8">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={debtors.length > 0 && debtors.every((d) => selectedIds.has(d.id))}
                      onChange={(e) => {
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          debtors.forEach((d) => (e.target.checked ? next.add(d.id) : next.delete(d.id)));
                          return next;
                        });
                      }}
                      title={t('Select all on this page')}
                    />
                  </th>
                  {['Debtor', 'Client', 'Balance', 'Last Disp.', 'Last Call', 'Reassign'].map((col) => (
                    <th key={t(col)} className="px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">{t(col)}</th>
                  ))}
                </tr>
              )}
              renderTableRow={(d) => (
                <tr className={`border-b border-border/60 hover:bg-secondary/40 transition-colors ${selectedIds.has(d.id) ? 'bg-primary/5' : ''} ${debtorRowTint({ balance: d.balance })}`}>
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={selectedIds.has(d.id)}
                      onChange={() => toggleSelected(d.id)}
                    />
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium text-foreground text-sm">{d.name}</span>
                    </div>
                    <p className="text-xs text-muted-foreground">{d.loanRef}</p>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Badge variant={clientBadgeVariant(d.client)}>{d.client}</Badge>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap font-tabular text-sm text-foreground">{formatMoneyM(d.balance)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {d.lastDisposition ? <Badge variant={dispositionVariantMap[d.lastDisposition] || 'default'}>{d.lastDisposition}</Badge> : <span className="text-xs text-muted-foreground">—</span>}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap text-xs text-muted-foreground">{formatDate(d.lastCallDate)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <InlineEditCell
                      value=""
                      displayValue={t('Reassign…')}
                      disabled={mutationsBlocked}
                      options={[{ value: '', label: 'Reassign…' }, ...agents.filter((a) => a.status === 'active').map((a) => ({ value: a.id, label: `${a.name}${a.role === 'admin' ? ' ' + t('(Admin)') : ''} ${t('— {0} assigned', a.assignedCount)}` }))]}
                      onSave={async (agentId) => { if (agentId) await reassignDebtor(d, agentId); }}
                    />
                  </td>
                </tr>
              )}
              renderCard={(d) => (
                <div className={`bg-card border border-border rounded-xl p-4 shadow-card ${selectedIds.has(d.id) ? 'ring-2 ring-primary/40' : ''} ${debtorRowTint({ balance: d.balance })}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <input
                        type="checkbox"
                        className="accent-primary mt-0.5 shrink-0"
                        checked={selectedIds.has(d.id)}
                        onChange={() => toggleSelected(d.id)}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-foreground text-sm truncate">{d.name}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">{d.loanRef}</p>
                      </div>
                    </div>
                    <Badge variant={clientBadgeVariant(d.client)}>{d.client}</Badge>
                  </div>
                  <div className="flex items-center justify-between mt-3">
                    <div>
                      <span className="font-tabular text-sm text-foreground block">{formatMoneyM(d.balance)}</span>
                      <span className="text-xs text-muted-foreground">{formatDate(d.lastCallDate)}</span>
                    </div>
                    {d.lastDisposition ? <Badge variant={dispositionVariantMap[d.lastDisposition] || 'default'}>{d.lastDisposition}</Badge> : <span className="text-xs text-muted-foreground">{t('No calls yet')}</span>}
                  </div>
                  <div className="mt-3 pt-3 border-t border-border/60">
                    <InlineEditCell
                      value=""
                      displayValue={t('Reassign to another agent…')}
                      disabled={mutationsBlocked}
                      options={[{ value: '', label: 'Reassign to another agent…' }, ...agents.filter((a) => a.status === 'active').map((a) => ({ value: a.id, label: `${a.name}${a.role === 'admin' ? ' ' + t('(Admin)') : ''} ${t('— {0} assigned', a.assignedCount)}` }))]}
                      onSave={async (agentId) => { if (agentId) await reassignDebtor(d, agentId); }}
                    />
                  </div>
                </div>
              )}
            />
          </div>
          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-border flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">{t('Page {0} of {1}', page, totalPages)}</p>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="p-1.5 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 disabled:hover:bg-transparent"
                  aria-label={t('Previous page')}
                >
                  <ChevronLeft size={15} />
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="p-1.5 rounded-md hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40 disabled:hover:bg-transparent"
                  aria-label={t('Next page')}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Agent performance per file */}
      <div className="bg-card rounded-xl shadow-card border border-border">
        <div className="px-5 py-4 border-b border-border flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-section-header text-foreground">{t('Agent Performance by File')}</h2>
            <p className="text-xs text-muted-foreground mt-0.5">{t('How much each agent has recovered, broken down per file')}</p>
          </div>
          <ListToolbar
            search=""
            onSearchChange={() => {}}
            hideSearch
            filters={[
              {
                key: 'perf-client', value: perfClientId, onChange: setPerfClientId,
                options: [{ value: 'All', label: 'All Clients' }, ...clients.map((c) => ({ value: c.id, label: c.name }))],
              },
              {
                key: 'perf-file', value: perfFileId, onChange: setPerfFileId,
                options: [
                  { value: 'All', label: 'All Files' },
                  ...files
                    .filter((f) => perfClientId === 'All' || f.clientId === perfClientId)
                    .map((f) => ({ value: f.id, label: f.batchLabel })),
                ],
              },
              {
                key: 'perf-agent', value: perfAgentId, onChange: setPerfAgentId,
                options: [{ value: 'All', label: 'All Agents' }, ...agents.map((a) => ({ value: a.id, label: a.name }))],
              },
            ]}
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-border bg-secondary/30">
                {['Agent', 'File', 'Client', 'Assigned', 'Collected'].map((col) => (
                  <th key={t(col)} className="px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">{t(col)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {perfRows.map((r) => (
                <tr key={`${r.fileId}-${r.agentId}`} className="border-b border-border/60 hover:bg-secondary/40 transition-colors">
                  <td className="px-4 py-3 whitespace-nowrap text-sm font-medium text-foreground">{r.agentName}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-sm text-foreground">{r.batchLabel}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <Badge variant={clientBadgeVariant(r.clientName)}>{r.clientName}</Badge>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap font-tabular text-sm text-foreground">{r.assignedCount}</td>
                  <td className="px-4 py-3 whitespace-nowrap font-tabular text-sm font-semibold text-positive">{formatMoneyM(r.recovered)}</td>
                </tr>
              ))}
              {!perfLoading && perfRows.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted-foreground">{t('No agent activity matches these filters.')}</td>
                </tr>
              )}
              {perfLoading && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted-foreground">{t('Loading…')}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Commission — one card per client with commission tracking configured */}
      {commissionCards.map((card) => {
        const totalCompany = card.buckets.reduce((s, b) => s + b.companyCommission, 0);
        const totalAgent = card.buckets.reduce((s, b) => s + b.agentCommission, 0);
        return (
          <div key={card.clientId} className="bg-card rounded-xl shadow-card border border-border">
            <div className="px-5 py-4 border-b border-border">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-section-header text-foreground">{t('Commission — {0}', card.clientName)}</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('{0} company commission · {1} agent commission ({2}% share)', formatMoneyM(totalCompany), formatMoneyM(totalAgent), card.agentSharePct)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                <input
                  type="month"
                  value={commissionMonth}
                  max={monthKey(new Date())}
                  onChange={(e) => e.target.value && setCommissionMonth(e.target.value)}
                  aria-label={t('Month')}
                  className="h-9 rounded-md border border-border bg-card px-2 text-sm text-foreground"
                />
                <button
                  onClick={() => exportCommission(card.clientId, card.clientName)}
                  disabled={exportingCommissionClientId === card.clientId || mutationsBlocked}
                  title={mutationsBlocked ? t('Offline — reconnect to export') : t('Export Excel Report')}
                  className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-medium text-foreground hover:bg-secondary disabled:opacity-50"
                >
                  <Download size={15} />
                  {exportingCommissionClientId === card.clientId ? t('Exporting…') : t('Export Excel')}
                </button>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                {card.ratesNote} · {t('Each payment is credited to the agent who held the account the day it was paid, at the rates set in Settings.')}
              </p>
              {card.unpricedCollections > 0 && (
                <p className="text-xs text-warning mt-1">{t('{0} of collections is not priced — its aging band was not recorded when the file was imported (see Settings > Commission).', formatMoneyM(card.unpricedCollections))}</p>
              )}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-border">
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-border bg-secondary/30">
                      {['Bucket / scope', 'Distinct loans', 'Collections', 'Company', 'Agent commission'].map((col) => (
                        <th key={t(col)} className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">{t(col)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {card.buckets.map((b) => (
                      <tr key={b.bucket} className="border-b border-border/60">
                        <td className="px-3 py-2 whitespace-nowrap text-sm text-foreground">{t(b.label)}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm text-foreground">{b.loans}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm text-foreground">{formatMoneyM(b.collections)}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm font-semibold text-positive">{formatMoneyM(b.companyCommission)}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm text-foreground">{formatMoneyM(b.agentCommission)}</td>
                      </tr>
                    ))}
                    {card.buckets.length === 0 && (
                      <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-muted-foreground">{t('No priced collections yet.')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-border bg-secondary/30">
                      {['Agent', 'Distinct loans', 'Collections', 'Company', 'Agent commission'].map((col) => (
                        <th key={t(col)} className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground uppercase tracking-wider whitespace-nowrap">{t(col)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {card.agents.map((a) => (
                      <tr key={a.agentId} className="border-b border-border/60">
                        <td className="px-3 py-2 whitespace-nowrap text-sm font-medium text-foreground">{a.agentName}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm text-foreground">{a.loans}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm text-foreground">{formatMoneyM(a.collections)}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm font-semibold text-positive">{formatMoneyM(a.companyCommission)}</td>
                        <td className="px-3 py-2 whitespace-nowrap font-tabular text-sm font-semibold text-foreground">{formatMoneyM(a.agentCommission)}</td>
                      </tr>
                    ))}
                    {card.agents.length === 0 && (
                      <tr><td colSpan={5} className="px-3 py-6 text-center text-sm text-muted-foreground">{t('No agent has collections priced yet.')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        );
      })}
      </div>
    </div>
  );
}
