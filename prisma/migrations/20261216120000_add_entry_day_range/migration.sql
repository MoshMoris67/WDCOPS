-- Days-overdue range of a payment (from the sheet name or a days column), so commission bands can be defined per client.
ALTER TABLE "ReconciliationEntry" ADD COLUMN "dayFrom" INTEGER,
ADD COLUMN "dayTo" INTEGER;
