import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { requireRole, isSessionPayload } from '@/lib/rbac';
import { DEPLOYMENT } from '@/config/deployment';
import { createDemoData, removeDemoData, demoRemovalBlockers, isDemoDataActive } from '../../../../prisma/demo-data';

// Settings > Demo data. Adds or removes the fictional data set (prisma/demo-data.js) without
// touching anything real: every demo row has an id starting "demo-". Demo deployments only —
// the office (Uganda) system answers 404, so fake data can never be switched on there.

export const maxDuration = 120;

async function status() {
  const [active, accounts] = await Promise.all([
    isDemoDataActive(prisma),
    prisma.debtor.count({ where: { id: { startsWith: 'demo-' } } }),
  ]);
  return { available: true, active, accounts };
}

export async function GET() {
  if (!DEPLOYMENT.demo) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;
  return NextResponse.json(await status());
}

export async function POST(req: Request) {
  if (!DEPLOYMENT.demo) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;

  const body = await req.json().catch(() => null);
  const action = body?.action;
  if (action !== 'activate' && action !== 'deactivate') {
    return NextResponse.json({ error: "action must be 'activate' or 'deactivate'" }, { status: 400 });
  }

  try {
    if (action === 'activate') {
      const summary = await createDemoData(prisma);
      return NextResponse.json({ ok: true, summary, ...(await status()) });
    }
    const problems = await demoRemovalBlockers(prisma, session.sub);
    if (problems.length > 0) {
      return NextResponse.json({ error: problems.join(' '), problems }, { status: 409 });
    }
    const removed = await removeDemoData(prisma);
    return NextResponse.json({ ok: true, removed, ...(await status()) });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Something went wrong';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
