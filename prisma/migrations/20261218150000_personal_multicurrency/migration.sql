-- VB-20261218-02 Phase 4: personal (1:1 chat) multi-currency. Additive only.
-- Group ledgers, expenses, repayments and settlements are untouched.
-- Not applied to any database yet: verify on an isolated Neon branch first.

-- Currency confirmation after the opening message.
ALTER TYPE "PersonalLedgerPendingActionType" ADD VALUE 'awaiting_currency';

-- Existing ledgers keep recording in TWD.
ALTER TABLE "PersonalLedger" ADD COLUMN "defaultCurrency" TEXT NOT NULL DEFAULT 'TWD';

-- Converted expenses keep amountCents (TWD cents) and record how it was computed.
-- Old rows leave these NULL and are read as TWD.
ALTER TABLE "PersonalExpense" ADD COLUMN "originalAmount" DECIMAL(24,6);
ALTER TABLE "PersonalExpense" ADD COLUMN "originalCurrency" TEXT;
ALTER TABLE "PersonalExpense" ADD COLUMN "fxRate" DECIMAL(30,16);
ALTER TABLE "PersonalExpense" ADD COLUMN "fxRateSource" TEXT;
ALTER TABLE "PersonalExpense" ADD COLUMN "fxRateAsOf" TIMESTAMP(3);

-- Expenses without a usable rate stay in their original currency here, so code
-- that sums PersonalExpense.amountCents never counts them as 0 TWD.
CREATE TABLE "PersonalPendingConversion" (
    "id" TEXT NOT NULL,
    "ledgerId" TEXT NOT NULL,
    "lineUserId" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "originalAmount" DECIMAL(24,6) NOT NULL,
    "originalCurrency" TEXT NOT NULL,
    "category" TEXT,
    "inputOrder" INTEGER NOT NULL DEFAULT 0,
    "spentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PersonalPendingConversion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PersonalPendingConversion_ledgerId_createdAt_idx" ON "PersonalPendingConversion"("ledgerId", "createdAt");
CREATE INDEX "PersonalPendingConversion_lineUserId_createdAt_idx" ON "PersonalPendingConversion"("lineUserId", "createdAt");
ALTER TABLE "PersonalPendingConversion" ADD CONSTRAINT "PersonalPendingConversion_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "PersonalLedger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- LINE webhook redelivery guard: one row per event, kept even if the expense is deleted later.
CREATE TABLE "LineEventReceipt" (
    "eventKey" TEXT NOT NULL,
    "lineUserId" TEXT,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LineEventReceipt_pkey" PRIMARY KEY ("eventKey")
);
CREATE INDEX "LineEventReceipt_createdAt_idx" ON "LineEventReceipt"("createdAt");
