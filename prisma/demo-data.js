/*
 * Demo data — shared by prisma/seed-demo.js (wipes a database, then fills it) and by the app's
 * Settings > Demo data switch (adds / removes the same data without touching anything else).
 *
 * Everything created here has an id starting with "demo-". That prefix is how removeDemoData
 * finds it again, so it must never change and nothing real may ever be given an id like it.
 * Disposition codes are shared reference data (the app needs them anyway) and are left alone.
 *
 * Every account's password is its own email address (e.g. admin@demo.wellcash.com).
 */
const bcrypt = require('bcryptjs');

const DEMO_PREFIX = 'demo-';

// ---------------------------------------------------------------------------------------
// Deterministic random numbers, so a re-seed produces the same demo every time
// ---------------------------------------------------------------------------------------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SEED = 20261012;
let rnd = mulberry32(SEED);
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const between = (lo, hi) => lo + rnd() * (hi - lo);
const intBetween = (lo, hi) => Math.floor(between(lo, hi + 1));
function weighted(pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [value, w] of pairs) {
    if ((r -= w) <= 0) return value;
  }
  return pairs[pairs.length - 1][0];
}
const round2 = (n) => Math.round(n * 100) / 100;
const DAY = 24 * 60 * 60 * 1000;
let now = new Date();
const daysAgo = (d, jitterHours = 0) => new Date(now.getTime() - d * DAY - rnd() * jitterHours * 3600 * 1000);

let prisma; // the client passed to createDemoData / removeDemoData

async function createInChunks(model, rows, size = 500) {
  for (let i = 0; i < rows.length; i += size) {
    await prisma[model].createMany({ data: rows.slice(i, i + size) });
  }
}

// ---------------------------------------------------------------------------------------
// Fictional reference data — a deliberately neutral mix of names
// ---------------------------------------------------------------------------------------
const DISPOSITION_CODES = [
  { code: 'CB', label: 'Call Back', description: 'Debtor asked to be called at another time', color: '#1D4ED8', requiresCallback: true, requiresPtp: false },
  { code: 'DB', label: 'Disputing Balance', description: 'Debtor disputes the amount owed', color: '#DC2626', requiresCallback: false, requiresPtp: false },
  { code: 'DL', label: 'Disputing Loan', description: 'Debtor denies taking the loan', color: '#B91C1C', requiresCallback: false, requiresPtp: false },
  { code: 'HU', label: 'Hang Up', description: 'Debtor hung up mid-call without a clear response', color: '#EA580C', requiresCallback: false, requiresPtp: false },
  { code: 'NP', label: 'Negotiation In Progress', description: 'No dispute, but no payment commitment yet', color: '#D97706', requiresCallback: false, requiresPtp: false },
  { code: 'NA', label: 'No Answer', description: 'Call not answered', color: '#94A3B8', requiresCallback: false, requiresPtp: false },
  { code: 'NB', label: 'Number Busy', description: 'Line busy at time of call', color: '#7C3AED', requiresCallback: false, requiresPtp: false },
  { code: 'PTP', label: 'Promise To Pay', description: 'Debtor commits to pay — captures promised amount and date', color: '#16A34A', requiresCallback: false, requiresPtp: true },
  { code: 'SO', label: 'Switched Off', description: 'Number off at time of call', color: '#64748B', requiresCallback: false, requiresPtp: false },
  { code: 'OS', label: 'Out Of Service', description: 'Number is out of service', color: '#9333EA', requiresCallback: false, requiresPtp: false },
  { code: 'NE', label: "Number Doesn't Exist", description: "Number doesn't exist", color: '#7E22CE', requiresCallback: false, requiresPtp: false },
  { code: 'OR', label: 'Out Of Reach', description: 'Debtor is out of reach', color: '#A21CAF', requiresCallback: false, requiresPtp: false },
];

const DOMAIN = 'demo.wellcash.com';
const ADMINS = [
  { name: 'Demo Admin', email: `admin@${DOMAIN}` },
  { name: 'Operations Manager', email: `manager@${DOMAIN}` },
];
const AGENTS = [
  { name: 'Tendai Moyo', email: `tendai.moyo@${DOMAIN}` },
  { name: 'Amina Hassan', email: `amina.hassan@${DOMAIN}` },
  { name: 'Carlos Mabunda', email: `carlos.mabunda@${DOMAIN}` },
  { name: 'Grace Mwansa', email: `grace.mwansa@${DOMAIN}` },
  { name: 'Juma Kimaro', email: `juma.kimaro@${DOMAIN}` },
  { name: 'Wanjiru Kamau', email: `wanjiru.kamau@${DOMAIN}` },
  { name: 'Fatima Al Mansoori', email: `fatima.almansoori@${DOMAIN}` },
  { name: 'Sipho Ncube', email: `sipho.ncube@${DOMAIN}` },
];

const FIRST_NAMES = [
  'Amina', 'Carlos', 'Tendai', 'Grace', 'Juma', 'Wanjiru', 'Fatima', 'Sipho', 'Ana', 'David',
  'Mary', 'Joao', 'Rudo', 'Hassan', 'Neema', 'Kevin', 'Chipo', 'Omar', 'Esther', 'Tatenda',
  'Zainab', 'Lucas', 'Faith', 'Peter', 'Nadia', 'Joseph', 'Maria', 'Samuel', 'Sarah', 'Ibrahim',
  'Linda', 'Moses', 'Rosa', 'Daniel', 'Tabitha', 'Ali', 'Beatrice', 'Felix', 'Mercy', 'Yusuf',
];
const LAST_NAMES = [
  'Hassan', 'Mabunda', 'Moyo', 'Mwansa', 'Kimaro', 'Kamau', 'Ncube', 'Machava', 'Banda', 'Otieno',
  'Mushi', 'Chirwa', 'Sithole', 'Mutasa', 'Nkosi', 'Mbeki', 'Ali', 'Said', 'Phiri', 'Mwangi',
  'Chikwanha', 'Cossa', 'Tembo', 'Lungu', 'Mohamed', 'Njoroge', 'Dube', 'Mondlane', 'Kasonde', 'Juma',
];

const CLIENTS = [
  { name: 'Northwind Microfinance', reconciliationType: 'full', reportingFrequency: 'daily', prefix: 'NWM', commission: false },
  { name: 'Savanna Bank', reconciliationType: 'partial', reportingFrequency: 'weekly', prefix: 'SVB', commission: true },
  { name: 'Lakeside Mobile Money', reconciliationType: 'full', reportingFrequency: 'daily', prefix: 'LMM', commission: false },
  { name: 'Horizon Credit', reconciliationType: 'partial', reportingFrequency: 'monthly', prefix: 'HZC', commission: false },
];
const COMMISSION_RATES = { B30: 0.04, B60: 0.06, B90: 0.08, B120: 0.1, WO: 0.15 };

const PRODUCTS = ['Salary Loan', 'Business Loan', 'Mobile Loan', 'Asset Finance', 'Overdraft'];
const NOTES = {
  NA: ['Rang three times, no answer', 'Phone rang out', 'Voicemail, no message left'],
  NB: ['Line busy, retry later', 'Engaged tone'],
  SO: ['Phone switched off', 'Switched off since morning'],
  HU: ['Hung up when balance mentioned', 'Hung up after greeting'],
  NP: ['Discussing a repayment plan', 'Wants a reduced settlement, considering', 'Asked for a statement first'],
  CB: ['Driving, asked for a call back', 'In a meeting, call after lunch', 'Asked to call tomorrow morning'],
  PTP: ['Promised to pay after salary', 'Will pay part this week', 'Confirmed payment by transfer'],
  DB: ['Says the balance is too high', 'Disputes late fees'],
  DL: ['Says they never took this loan'],
  OS: ['Number out of service'],
  NE: ['Number does not exist'],
  OR: ['Relative says debtor travelling'],
};
const DISPOSITION_WEIGHTS = [
  ['NA', 25], ['NB', 8], ['SO', 8], ['HU', 6], ['NP', 16], ['CB', 10],
  ['PTP', 14], ['DB', 4], ['DL', 2], ['OS', 3], ['NE', 2], ['OR', 2],
];


const pad2 = (n) => String(n).padStart(2, '0');
const monthKeyOf = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
function shiftMonthKey(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return monthKeyOf(d);
}
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthTag = (d) => `${MONTH_NAMES[d.getUTCMonth()]}-${d.getUTCFullYear()}`;

async function isDemoDataActive(client) {
  return (await client.user.count({ where: { id: { startsWith: DEMO_PREFIX } } })) > 0;
}

/** Adds the demo data. Throws a readable Error if it is already there or would clash. */
async function createDemoData(client, onLog) {
  prisma = client;
  const log = onLog || (() => {});
  rnd = mulberry32(SEED);
  now = new Date();

  if (await isDemoDataActive(client)) throw new Error('Demo data is already active.');
  const clash = await client.user.count({ where: { email: { endsWith: '@' + DOMAIN }, NOT: { id: { startsWith: DEMO_PREFIX } } } });
  if (clash > 0) throw new Error(`Cannot add demo data: ${clash} existing account(s) already use @${DOMAIN} addresses.`);

  // Disposition codes
  await prisma.dispositionCode.createMany({ data: DISPOSITION_CODES, skipDuplicates: true });

  // Users — the password is the email address itself
  log('Creating users…');
  const users = [];
  for (const [i, a] of ADMINS.entries()) users.push({ id: `demo-admin-${i + 1}`, role: 'admin', ...a });
  for (const [i, a] of AGENTS.entries()) users.push({ id: `demo-agent-${i + 1}`, role: 'agent', ...a });
  for (const u of users) {
    u.passwordHash = await bcrypt.hash(u.email, 10);
  }
  await prisma.user.createMany({
    data: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      passwordHash: u.passwordHash,
      role: u.role,
      status: 'active',
      branch: 'demo',
    })),
  });
  const agents = users.filter((u) => u.role === 'agent');

  // Clients, commission rates, files
  log('Creating clients and files…');
  const clientRows = CLIENTS.map((c, i) => ({
    id: `demo-client-${i + 1}`,
    name: c.name,
    reconciliationType: c.reconciliationType,
    reportingFrequency: c.reportingFrequency,
    branch: 'demo',
  }));
  await prisma.client.createMany({ data: clientRows });
  const rates = [];
  CLIENTS.forEach((c, i) => {
    if (!c.commission) return;
    for (const [bucket, rate] of Object.entries(COMMISSION_RATES)) {
      rates.push({ id: `demo-rate-${i + 1}-${bucket}`, clientId: clientRows[i].id, bucket, rate });
    }
  });
  await prisma.commissionRate.createMany({ data: rates });

  const fileRows = [];
  CLIENTS.forEach((c, i) => {
    fileRows.push({
      id: `demo-file-${i + 1}`,
      clientId: clientRows[i].id,
      batchLabel: `${c.prefix}-${monthTag(daysAgo(34))}-Batch1`,
      receivedDate: daysAgo(34),
      branch: 'demo',
      createdAt: daysAgo(34),
      updatedAt: daysAgo(34),
      importStatus: 'complete',
    });
  });
  // A mid-month top-up for the first client whose debtors are still waiting for distribution.
  fileRows.push({
    id: 'demo-file-topup',
    clientId: clientRows[0].id,
    batchLabel: `${CLIENTS[0].prefix}-${monthTag(daysAgo(3))}-Topup`,
    receivedDate: daysAgo(3),
    isMidMonthTopup: true,
    branch: 'demo',
    createdAt: daysAgo(3),
    updatedAt: daysAgo(3),
    importStatus: 'complete',
  });
  await prisma.file.createMany({ data: fileRows });

  // Debtors
  log('Creating debtors…');
  const debtors = [];
  const assignments = [];
  const TOTAL = 640;
  for (let i = 1; i <= TOTAL; i++) {
    const topup = i > TOTAL - 40; // the last 40 sit in the top-up file, unassigned
    const file = topup ? fileRows[fileRows.length - 1] : fileRows[(i - 1) % CLIENTS.length];
    const owed = Math.round(120 + Math.pow(rnd(), 2.2) * 4800);
    const agent = topup ? null : agents[(i - 1) % agents.length];
    const days = intBetween(20, 160);
    debtors.push({
      id: `demo-debtor-${String(i).padStart(4, '0')}`,
      fileId: file.id,
      name: `${pick(FIRST_NAMES)} ${pick(LAST_NAMES)}`,
      phone1: `+000 7${intBetween(10, 99)} ${intBetween(100000, 999999)}`,
      phone2: rnd() < 0.4 ? `+000 7${intBetween(10, 99)} ${intBetween(100000, 999999)}` : null,
      loanRef: `LN-2026-${String(i).padStart(6, '0')}`,
      amountOwed: owed,
      cumulativePaid: 0,
      balance: owed,
      assignedAgentId: agent ? agent.id : null,
      branch: 'demo',
      extra: {
        'Days In Arrears': String(days),
        'Last Payment Date': daysAgo(days).toISOString().slice(0, 10),
        Product: pick(PRODUCTS),
      },
      createdAt: file.createdAt,
      updatedAt: file.createdAt,
      _clientIndex: topup ? 0 : (i - 1) % CLIENTS.length,
    });
    if (agent) {
      assignments.push({
        id: `demo-assign-${String(i).padStart(4, '0')}`,
        debtorId: `demo-debtor-${String(i).padStart(4, '0')}`,
        agentId: agent.id,
        agentName: agent.name,
        agentEmail: agent.email,
        assignedAt: new Date(file.createdAt.getTime() + 3600 * 1000),
      });
    }
  }

  // Reconciliations: one processed batch per client, paying part of ~18% of its debtors
  log('Creating reconciliations and payments…');
  const reconRows = [];
  const entries = [];
  const byDebtorId = new Map(debtors.map((d) => [d.id, d]));
  CLIENTS.forEach((c, ci) => {
    const clientDebtors = debtors.filter((d) => d._clientIndex === ci);
    const paying = clientDebtors.filter(() => rnd() < 0.18);
    const receivedAt = daysAgo(6 - ci, 6);
    const recId = `demo-recon-${ci + 1}`;
    let total = 0;
    paying.forEach((d, k) => {
      const paid = round2(d.balance * between(0.15, 0.9));
      const bucket = c.commission ? pick(Object.keys(COMMISSION_RATES)) : null;
      const company = bucket ? round2(paid * COMMISSION_RATES[bucket]) : null;
      entries.push({
        id: `demo-entry-${ci + 1}-${k + 1}`,
        reconciliationId: recId,
        debtorId: d.id,
        oldBalance: d.balance,
        newBalance: round2(d.balance - paid),
        paidAmount: paid,
        createdAt: receivedAt,
        bucket,
        companyCommission: company,
        agentCommission: company !== null && d.assignedAgentId ? round2(company * 0.2) : null,
      });
      d.cumulativePaid = round2(d.cumulativePaid + paid);
      d.balance = round2(d.balance - paid);
      total += paid;
    });
    reconRows.push({
      id: recId,
      clientId: clientRows[ci].id,
      fileId: fileRows[ci].id,
      type: c.reconciliationType,
      receivedAt,
      processedAt: new Date(receivedAt.getTime() + 20 * 60 * 1000),
      recordCount: paying.length,
      updatedCount: paying.length,
      newAccountsCount: 0,
      unmatchedCount: 0,
      totalUpdated: round2(total),
      notes: 'Demo reconciliation',
      status: 'processed',
      branch: 'demo',
      createdAt: receivedAt,
    });
  });

  // Write debtors (without the helper field), assignments, reconciliations, entries
  await createInChunks(
    'debtor',
    debtors.map(({ _clientIndex, ...d }) => d)
  );
  await createInChunks('assignment', assignments);
  await prisma.reconciliation.createMany({ data: reconRows });
  await createInChunks('reconciliationEntry', entries);

  // Call logs: about three quarters of assigned debtors have been called one to four times
  log('Creating call logs…');
  const callLogs = [];
  const agentById = new Map(agents.map((a) => [a.id, a]));
  let logN = 0;
  for (const d of debtors) {
    if (!d.assignedAgentId || rnd() > 0.75) continue;
    const calls = intBetween(1, 4);
    // newest call first, then walk backwards in time
    let when = daysAgo(rnd() < 0.15 ? 0 : between(0.2, 14), 4);
    for (let k = 0; k < calls; k++) {
      const code = k === 0 ? weighted(DISPOSITION_WEIGHTS) : weighted(DISPOSITION_WEIGHTS.filter(([c]) => c !== 'PTP' && c !== 'CB'));
      const log = {
        id: `demo-call-${String(++logN).padStart(5, '0')}`,
        debtorId: d.id,
        agentId: d.assignedAgentId,
        agentName: agentById.get(d.assignedAgentId).name,
        agentEmail: agentById.get(d.assignedAgentId).email,
        dispositionCode: code,
        note: pick(NOTES[code]),
        promisedAmount: null,
        promisedDate: null,
        createdAt: when,
      };
      if (code === 'PTP') {
        log.promisedAmount = round2(d.balance * between(0.3, 1));
        log.promisedDate = new Date(now.getTime() + between(-3, 10) * DAY);
      } else if (code === 'CB') {
        log.promisedDate = new Date(now.getTime() + between(-0.5, 3) * DAY);
      }
      callLogs.push(log);
      when = new Date(when.getTime() - between(1, 6) * DAY);
    }
  }
  await createInChunks('callLog', callLogs);


  // Past months for the Performance History page. The current month is computed live from the
  // data above; earlier months only exist as saved snapshots, so without these the page would
  // have nothing to show. One row per agent per file, with a gentle upward trend.
  log('Creating performance history…');
  const mainFiles = fileRows.filter((f) => !f.isMidMonthTopup);
  const snapshots = [];
  const thisMonth = monthKeyOf(now);
  for (let k = 5; k >= 1; k--) {
    const month = shiftMonthKey(thisMonth, -k);
    const growth = 0.78 + (5 - k) * 0.05; // older months were a little weaker
    for (const [fi, file] of mainFiles.entries()) {
      const client = CLIENTS[fi];
      const clientRow = clientRows[fi];
      const fileAgents = agents.filter((a) => debtors.some((d) => d.fileId === file.id && d.assignedAgentId === a.id));
      for (const agent of fileAgents) {
        const held = debtors.filter((d) => d.fileId === file.id && d.assignedAgentId === agent.id);
        const skill = 0.7 + (parseInt(agent.id.replace(/\D/g, ''), 10) % 5) * 0.14;
        const book = round2(held.reduce((s, d) => s + d.amountOwed, 0) * (1 - 0.06 * (5 - k)));
        const recovered = round2(book * 0.085 * growth * skill * between(0.85, 1.15));
        const paymentCount = Math.max(1, Math.round(held.length * 0.11 * growth * skill * between(0.85, 1.15)));
        const company = client.commission ? round2(recovered * 0.08) : 0;
        const calls = Math.round(held.length * between(1.6, 2.6));
        const promises = Math.round(calls * between(0.1, 0.18));
        snapshots.push({
          id: `demo-perf-${month}-${file.id.replace('demo-', '')}-${agent.id.replace('demo-', '')}`,
          month,
          clientId: clientRow.id,
          clientName: clientRow.name,
          fileId: file.id,
          batchLabel: file.batchLabel,
          agentId: agent.id,
          agentName: agent.name,
          accountsAssigned: held.length,
          bookAmount: book,
          accountsPaid: Math.max(1, Math.round(paymentCount * 0.92)),
          paymentCount,
          recovered,
          agentCommission: round2(company * 0.2),
          companyCommission: company,
          callsMade: calls,
          promisesMade: promises,
          promisedAmount: round2(promises * between(150, 900)),
          capturedAt: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)),
        });
      }
    }
  }
  await createInChunks('performanceSnapshot', snapshots);

  return {
    users: users.length,
    admins: ADMINS.length,
    agents: agents.length,
    clients: clientRows.length,
    debtors: debtors.length,
    callLogs: callLogs.length,
    payments: entries.length,
    snapshots: snapshots.length,
  };
}

/**
 * Everything that would stop removal or be lost by it, as human-readable problems.
 * Empty list = safe to remove.
 */
async function demoRemovalBlockers(client, currentUserId) {
  const problems = [];
  const like = { startsWith: DEMO_PREFIX };
  const notDemo = { NOT: { id: like } };
  if (currentUserId && currentUserId.startsWith(DEMO_PREFIX)) {
    problems.push('You are signed in with a demo account. Sign in with your own admin account first, then remove the demo data.');
  }
  const realAdmins = await client.user.count({ where: { role: 'admin', status: 'active', ...notDemo } });
  if (realAdmins === 0) problems.push('There is no real admin account yet. Create one under Users first, otherwise nobody could sign in afterwards.');
  const files = await client.file.count({ where: { clientId: like, ...notDemo } });
  if (files > 0) problems.push(`${files} file(s) you uploaded belong to a demo client. Move or delete them first.`);
  const debtors = await client.debtor.count({ where: { fileId: like, ...notDemo } });
  if (debtors > 0) problems.push(`${debtors} account(s) you imported sit inside a demo file.`);
  const assigned = await client.debtor.count({ where: { assignedAgentId: like, ...notDemo } });
  if (assigned > 0) problems.push(`${assigned} of your own accounts are assigned to demo agents. Reassign them first.`);
  return problems;
}

/** Deletes only demo-* rows, children first. Real data is never touched. */
async function removeDemoData(client) {
  const like = { startsWith: DEMO_PREFIX };
  const counts = {};
  await client.$transaction(
    async (tx) => {
      const del = async (name, model, where) => {
        counts[name] = (await tx[model].deleteMany({ where })).count;
      };
      await del('whatsappMessages', 'whatsappMessage', { debtorId: like });
      await del('callLogCorrections', 'callLogCorrection', { callLog: { debtorId: like } });
      await del('callLogs', 'callLog', { debtorId: like });
      await del('payments', 'reconciliationEntry', { OR: [{ reconciliationId: like }, { debtorId: like }] });
      await del('assignments', 'assignment', { debtorId: like });
      await del('debtors', 'debtor', { id: like });
      await del('reconciliations', 'reconciliation', { id: like });
      await del('fileSyncs', 'fileSync', { fileId: like });
      await del('reassignmentBatches', 'reassignmentBatch', { fileId: like });
      await del('files', 'file', { id: like });
      await del('commissionRates', 'commissionRate', { clientId: like });
      await del('clients', 'client', { id: like });
      await del('snapshots', 'performanceSnapshot', { id: like });
      await del('users', 'user', { id: like });
    },
    { timeout: 120000, maxWait: 20000 }
  );
  return counts;
}

module.exports = { DEMO_PREFIX, DOMAIN, createDemoData, removeDemoData, demoRemovalBlockers, isDemoDataActive };
