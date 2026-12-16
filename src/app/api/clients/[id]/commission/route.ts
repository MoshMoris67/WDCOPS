import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRole, isSessionPayload } from '@/lib/rbac';
import { loadCommissionSettings, saveCommissionSettings } from '@/lib/commission';
import { validateSettings, type CommissionSettings, type CommissionMode } from '@/lib/commission-math';

// A client's commission settings in one piece: the rate(s) and the agent's share. Saving
// reprices the client's stored payments straight away (see recomputeClientCommission), so the
// Team Dashboard, exports and Performance History all move with it.

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;
  const { id } = await params;
  const settings = await loadCommissionSettings(id);
  if (!settings) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  return NextResponse.json({ settings });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;

  const { id } = await params;
  const client = await prisma.client.findUnique({ where: { id }, select: { id: true } });
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });

  const body = await req.json().catch(() => null);
  const mode = body?.mode as CommissionMode;
  if (!['off', 'flat', 'bucket'].includes(mode)) {
    return NextResponse.json({ error: "mode must be 'off', 'flat' or 'bucket'" }, { status: 400 });
  }
  const settings: CommissionSettings = {
    mode,
    flatRate: mode === 'flat' ? Number(body?.flatRate) : null,
    bucketRates: {},
    agentShare: Number(body?.agentShare),
  };
  if (mode === 'bucket') {
    for (const [k, v] of Object.entries((body?.bucketRates ?? {}) as Record<string, unknown>)) {
      if (v === null || v === '' || v === undefined) continue; // left blank = use the standard rate
      (settings.bucketRates as Record<string, number>)[k] = Number(v);
    }
  }
  const problem = validateSettings(settings);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const result = await saveCommissionSettings(id, settings);
  return NextResponse.json({ ok: true, settings: await loadCommissionSettings(id), repriced: result });
}
