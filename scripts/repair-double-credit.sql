-- One-off repair: payments credited more than once when a loan is listed on two bucket tabs.
--
--   preview (changes nothing):  psql ... < scripts/repair-double-credit.sql
--   apply:                      psql ... -v apply=yes < scripts/repair-double-credit.sql
--
-- For every debtor whose payment history adds up to more than the debtor's own paid total, each
-- aging band is capped at what the latest uploaded file shows for that loan in that band, keeping
-- the earliest credits. Debtor balances are not touched; only the history commission is read from.
-- Back up the database first, and run it before "Start new month".
-- Band names follow KCB's tabs ("30-60", "before 90", "ABOVE 120", "WO").
\set ON_ERROR_STOP on
\pset pager off
\if :{?client}
\else
  \set client 'KCB MOPESA'
\endif
\if :{?apply}
\else
  \set apply no
\endif
BEGIN;
CREATE TEMP TABLE k ON COMMIT DROP AS SELECT id FROM "Client" WHERE name = :'client';

-- What the latest upload says each loan collected, per band.
CREATE TEMP TABLE target ON COMMIT DROP AS
WITH latest AS (
  SELECT "rawRows" FROM "Reconciliation"
  WHERE "clientId" IN (SELECT id FROM k) AND type = 'full' AND "rawRows" IS NOT NULL
  ORDER BY "createdAt" DESC LIMIT 1),
rows AS (
  SELECT x."loanRef" AS ref, upper(trim(x."bucketRaw")) AS sheet, x.amount::numeric AS amount
  FROM latest, jsonb_to_recordset("rawRows"::jsonb) AS x("loanRef" text, "bucketRaw" text, amount float)),
days AS (
  SELECT ref, amount, sheet = 'WO' AS wo,
    CASE WHEN sheet LIKE 'BEFORE%' THEN substring(sheet from '\d+')::int - 30
         WHEN sheet LIKE 'ABOVE%' THEN substring(sheet from '\d+')::int + 1
         ELSE substring(sheet from '\d+')::int END AS from_day
  FROM rows)
SELECT ref, CASE WHEN wo THEN 'WO' WHEN from_day >= 120 THEN '121+' WHEN from_day >= 90 THEN '90-120'
                 WHEN from_day >= 60 THEN '60-89' WHEN from_day >= 30 THEN '30-59' ELSE 'unknown' END AS band,
       sum(amount) AS amount
FROM days GROUP BY 1, 2;

CREATE TEMP TABLE ent ON COMMIT DROP AS
SELECT e.id, e."debtorId", e."createdAt", d."loanRef" AS ref, d."cumulativePaid"::numeric AS held, e."paidAmount"::numeric AS paid,
  -- Payments recorded before day ranges were stored carry only a fixed band key (B30...B120).
  CASE WHEN e.bucket = 'WO' THEN 'WO'
       WHEN e."dayFrom" IS NULL AND e.bucket = 'B30' THEN '30-59' WHEN e."dayFrom" IS NULL AND e.bucket = 'B60' THEN '60-89'
       WHEN e."dayFrom" IS NULL AND e.bucket = 'B90' THEN '90-120' WHEN e."dayFrom" IS NULL AND e.bucket = 'B120' THEN '121+'
       WHEN e."dayFrom" >= 120 THEN '121+' WHEN e."dayFrom" >= 90 THEN '90-120'
       WHEN e."dayFrom" >= 60 THEN '60-89' WHEN e."dayFrom" >= 30 THEN '30-59' ELSE 'unknown' END AS band
FROM "ReconciliationEntry" e
JOIN "Reconciliation" r ON r.id = e."reconciliationId"
JOIN "Debtor" d ON d.id = e."debtorId"
WHERE r."clientId" IN (SELECT id FROM k) AND e."paidAmount" > 0;

CREATE TEMP TABLE over_c ON COMMIT DROP AS
SELECT "debtorId" FROM ent GROUP BY "debtorId", held HAVING sum(paid) > held + 1;

CREATE TEMP TABLE fix ON COMMIT DROP AS
SELECT w.id, w."debtorId", w.ref, w.band, w.held, w.paid,
       greatest(0, least(w.paid, coalesce(t.amount, 0) - w.earlier)) AS new_paid
FROM (SELECT ent.*, coalesce(sum(paid) OVER (PARTITION BY "debtorId", band ORDER BY "createdAt", id
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS earlier
      FROM ent WHERE "debtorId" IN (SELECT "debtorId" FROM over_c)) w
LEFT JOIN target t ON t.ref = w.ref AND t.band = w.band;

-- Loans this rule cannot bring back to the debtor's own total.
CREATE TEMP TABLE bad ON COMMIT DROP AS
SELECT ref, held, sum(new_paid) AS would_be FROM fix GROUP BY "debtorId", ref, held HAVING abs(sum(new_paid) - held) > 1;

\echo '=== loans to correct ==='
SELECT count(DISTINCT "debtorId") AS loans, coalesce(sum(paid - new_paid), 0)::bigint AS removed FROM fix;
\echo '=== per band, this client, before and after ==='
SELECT band, sum(ent.paid)::bigint AS before, sum(coalesce(fix.new_paid, ent.paid))::bigint AS after
FROM ent LEFT JOIN fix USING (id, band) GROUP BY ROLLUP (band) ORDER BY band;
\echo '=== loans that do not work out (must be empty) ==='
SELECT ref, held::bigint, would_be::bigint FROM bad ORDER BY ref;

UPDATE "ReconciliationEntry" e
SET "paidAmount" = f.new_paid,
    "companyCommission" = e."companyCommission" * (f.new_paid / f.paid)::float,
    "agentCommission" = e."agentCommission" * (f.new_paid / f.paid)::float
FROM fix f WHERE e.id = f.id AND f.new_paid <> f.paid;

SELECT (:'apply' = 'yes' AND NOT EXISTS (SELECT 1 FROM bad)) AS go \gset
\if :go
  COMMIT;
  \echo '*** APPLIED ***'
\else
  ROLLBACK;
  \echo '*** NOTHING CHANGED (preview, or a loan did not work out) ***'
\endif
