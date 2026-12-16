import { NextResponse } from 'next/server';
import { requireRole, isSessionPayload } from '@/lib/rbac';
import { attachmentDisposition } from '@/lib/content-disposition';
import { buildTeamCommissionWorkbook } from '@/lib/excel';
import { getTeamCommission } from '@/lib/team-commission';
import { describeSettings } from '@/lib/commission-math';
import { isMonthKey, monthKey } from '@/lib/performance-history-keys';

export async function GET(req: Request) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;

  const url = new URL(req.url);
  const clientId = url.searchParams.get('clientId');
  if (!clientId) return NextResponse.json({ error: 'clientId is required' }, { status: 400 });
  const month = url.searchParams.get('month') || monthKey(new Date());
  if (!isMonthKey(month)) return NextResponse.json({ error: 'month must look like 2026-09' }, { status: 400 });

  try {
    const commission = await getTeamCommission(clientId, month);
    if (!commission)
      return NextResponse.json(
        { error: 'Commission tracking is not enabled for this client' },
        { status: 404 }
      );

    const buffer = await buildTeamCommissionWorkbook({
      clientName: commission.clientName,
      month,
      ratesNote: describeSettings(commission.settings),
      totalLoans: commission.totalLoans,
      assignedLoans: commission.assignedLoans,
      buckets: commission.buckets,
      agents: commission.agents,
    });
    return new NextResponse(new Blob([new Uint8Array(buffer)]), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': attachmentDisposition(`${commission.clientName}-commission-${month}.xlsx`),
      },
    });
  } catch (error) {
    console.error('Team commission export failed', error);
    return NextResponse.json(
      { error: 'Could not build the commission export — try again or contact IT' },
      { status: 500 }
    );
  }
}
