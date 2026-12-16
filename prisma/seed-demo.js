/*
 * Demo database seed.
 *
 *   !!  THIS WIPES THE WHOLE TARGET DATABASE  !!
 *
 * It empties every table (except Prisma's migration history) and fills the database with
 * entirely fictional data for the neutral WellcashOps demo: demo.wellcash.com accounts,
 * made-up clients, debtors, call logs and reconciliations with amounts in USD.
 *
 * It is deliberately hard to run by accident, so it can never be pointed at the real
 * (Uganda) system:
 *   1. DEMO_SEED_CONFIRM must equal "wipe-demo-database".
 *   2. The DATABASE_URL host must end with one of DEMO_DB_HOST_SUFFIXES (default "neon.tech").
 *      The office server's own Postgres (localhost / a private address) is refused.
 *
 * Usage (from a machine that can reach the demo database):
 *   DATABASE_URL='postgresql://...neon.tech/...' DEMO_SEED_CONFIRM=wipe-demo-database \
 *     node prisma/seed-demo.js
 *
 * The data itself lives in prisma/demo-data.js (shared with the app's Settings > Demo data
 * switch). Every account's password is its own email address (e.g. admin@demo.wellcash.com).
 * Records get branch "demo", and the database's default branch is switched to "demo" so
 * anything created later in the demo also reads "demo" rather than "uganda".
 */
const { PrismaClient } = require('@prisma/client');
const { createDemoData } = require('./demo-data');

const prisma = new PrismaClient();

// ---------------------------------------------------------------------------------------
// Safety checks
// ---------------------------------------------------------------------------------------
function abort(message) {
  console.error('\nREFUSING TO RUN: ' + message + '\n');
  process.exit(1);
}

function checkSafety() {
  if (process.env.DEMO_SEED_CONFIRM !== 'wipe-demo-database') {
    abort('set DEMO_SEED_CONFIRM=wipe-demo-database to confirm you mean to erase the target database.');
  }
  let host = '';
  try {
    host = new URL(process.env.DATABASE_URL || '').hostname.toLowerCase();
  } catch {
    abort('DATABASE_URL is missing or not a valid URL.');
  }
  const suffixes = (process.env.DEMO_DB_HOST_SUFFIXES || 'neon.tech')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowed = suffixes.some((s) => host === s || host.endsWith('.' + s));
  if (!allowed) {
    abort(`database host "${host}" is not on the demo allow-list (${suffixes.join(', ')}).`);
  }
  return host;
}

async function main() {
  const host = checkSafety();
  console.log(`Target database host: ${host}`);
  console.log('Wiping all tables…');

  // Empty every table except Prisma's own migration bookkeeping.
  const tables = await prisma.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`
  );
  if (tables.length > 0) {
    const list = tables.map((t) => `"${t.tablename}"`).join(', ');
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
  }

  // New records created later in the demo read branch "demo" (the schema default is "uganda").
  for (const table of ['Client', 'File', 'Debtor', 'Reconciliation', 'User']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ALTER COLUMN "branch" SET DEFAULT 'demo'`);
  }

  const n = await createDemoData(prisma, console.log);

  console.log('\nDone. Demo database is ready:');
  console.log(`  users:           ${n.users} (${n.admins} admins, ${n.agents} agents)`);
  console.log(`  clients:         ${n.clients}`);
  console.log(`  debtors:         ${n.debtors}`);
  console.log(`  call logs:       ${n.callLogs}`);
  console.log(`  payments:        ${n.payments}`);
  console.log(`  history rows:    ${n.snapshots}`);
  console.log('\nLog in as admin@demo.wellcash.com — the password is the same as the email.\n');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
