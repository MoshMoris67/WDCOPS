import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireRole, isSessionPayload } from '@/lib/rbac';
import { parseTiers, validateTiers } from '@/lib/penalty-discount';

// A client's penalty-discount levels (null = the client offers none). Admin only.

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;
  const { id } = await params;
  const client = await prisma.client.findUnique({ where: { id }, select: { penaltyDiscountTiers: true } });
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });
  return NextResponse.json({ tiers: parseTiers(client.penaltyDiscountTiers) });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireRole(['admin']);
  if (!isSessionPayload(session)) return session;
  const { id } = await params;
  const client = await prisma.client.findUnique({ where: { id }, select: { id: true } });
  if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 });

  const body = await req.json().catch(() => null);
  if (body?.tiers === null) {
    await prisma.client.update({ where: { id }, data: { penaltyDiscountTiers: Prisma.JsonNull } });
    return NextResponse.json({ tiers: null });
  }
  const tiers = parseTiers(body?.tiers);
  if (!tiers || (Array.isArray(body?.tiers) && tiers.length !== body.tiers.length)) {
    return NextResponse.json({ error: 'Each level needs days past due and a discount' }, { status: 400 });
  }
  const problem = validateTiers(tiers);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  await prisma.client.update({ where: { id }, data: { penaltyDiscountTiers: tiers as unknown as Prisma.InputJsonValue } });
  return NextResponse.json({ tiers });
}
