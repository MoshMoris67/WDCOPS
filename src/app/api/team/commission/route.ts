import { NextResponse } from 'next/server';
import { requireRole, isSessionPayload } from '@/lib/rbac';
import { getTeamCommission } from '@/lib/team-commission';
import { isMonthKey, monthKey } from '@/lib/performance-history-keys';

/**
 * Commission for one client and month — the numbers behind the "Commission — {client}" card on
 * Team Dashboard and the live preview in Settings. Always computed from the client's CURRENT
 * settings (rates and the agent's share), crediting the agent who held each account on the day
 * it was paid.
 *
 * `preview=1` returns the underlying payments even for a client with no rates yet, so Settings
 * can show what a rate would do before it is saved. Without it a client with no rates is
 * `enabled: false`, so the dashboard can hide the card with a single check.
 */
export async function GET(req: Request) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;

  const url = new URL(req.url);
  const clientId = url.searchParams.get('clientId');
  if (!clientId) return NextResponse.json({ error: 'clientId is required' }, { status: 400 });
  const month = url.searchParams.get('month') || monthKey(new Date());
  if (!isMonthKey(month)) return NextResponse.json({ error: 'month must look like 2026-09' }, { status: 400 });
  const preview = url.searchParams.get('preview') === '1';

  const commission = await getTeamCommission(clientId, month, preview);
  if (!commission) {
    return NextResponse.json({ enabled: false, month, buckets: [], agents: [] });
  }

  return NextResponse.json({
    enabled: commission.settings.mode !== 'off',
    month,
    settings: commission.settings,
    buckets: commission.buckets,
    agents: commission.agents,
    totals: commission.totals,
    totalLoans: commission.totalLoans,
    assignedLoans: commission.assignedLoans,
    // The preview only needs money per band and agent, not which loans — those lists can be large.
    ...(preview ? { data: { ...commission.data, cells: commission.data.cells.map(({ loanRefs: _loanRefs, ...cell }) => cell) } } : {}),
  });
}
