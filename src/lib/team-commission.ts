import { prisma } from './db';
import { loadCommissionSettings, getCommissionData } from './commission';
import { buildCommissionTables, type CommissionAgentRow, type CommissionBucketRow, type CommissionData, type CommissionSettings } from './commission-math';
import { monthKey } from './performance-history-keys';

export type TeamCommissionBucketRow = CommissionBucketRow;
export type TeamCommissionAgentRow = CommissionAgentRow;

export interface TeamCommission {
  clientId: string;
  clientName: string;
  month: string;
  settings: CommissionSettings;
  totalLoans: number;
  assignedLoans: number;
  buckets: TeamCommissionBucketRow[];
  agents: TeamCommissionAgentRow[];
  totals: { collections: number; companyCommission: number; agentCommission: number; unpricedCollections: number };
  /** The raw payments (by bucket and holding agent) the figures come from — the Settings
   *  preview recomputes from these as rates are edited. */
  data: CommissionData;
}

/**
 * One client's commission for a month, derived from the client's CURRENT settings and the
 * agent who held each account on the day it was paid. Returns null for a client without
 * commission tracking (no rates) — except with `evenIfOff`, which the Settings preview uses
 * to show what a rate would do before one is saved.
 */
export async function getTeamCommission(clientId: string, month: string = monthKey(new Date()), evenIfOff = false): Promise<TeamCommission | null> {
  const [client, settings] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { name: true } }),
    loadCommissionSettings(clientId),
  ]);
  if (!client || !settings) return null;
  if (settings.mode === 'off' && !evenIfOff) return null;

  const data = await getCommissionData(clientId, month);
  const tables = buildCommissionTables(data, settings);
  return {
    clientId,
    clientName: client.name,
    month,
    settings,
    totalLoans: data.totalLoans,
    assignedLoans: data.assignedLoans,
    buckets: tables.buckets,
    agents: tables.agents,
    totals: tables.totals,
    data,
  };
}
