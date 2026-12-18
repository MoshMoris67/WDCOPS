-- The client's own DPD / principal / interest / penalty per loan (refreshed daily), loan closure,
-- and a client's penalty-discount tiers.
ALTER TABLE "Client" ADD COLUMN "penaltyDiscountTiers" JSONB;

ALTER TABLE "Debtor" ADD COLUMN "dpd" INTEGER,
ADD COLUMN "principalOutstanding" DOUBLE PRECISION,
ADD COLUMN "interestOutstanding" DOUBLE PRECISION,
ADD COLUMN "penaltyOutstanding" DOUBLE PRECISION,
ADD COLUMN "figuresAsOf" TIMESTAMP(3),
ADD COLUMN "closedAt" TIMESTAMP(3),
ADD COLUMN "closedReason" TEXT,
ADD COLUMN "waivedPenalty" DOUBLE PRECISION;
