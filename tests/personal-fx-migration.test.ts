import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  new URL("../prisma/migrations/20261218150000_personal_multicurrency/migration.sql", import.meta.url),
  "utf8"
);
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

test("multi-currency migration is additive and keeps old ledgers in TWD", () => {
  assert.match(migration, /ALTER TABLE "PersonalLedger" ADD COLUMN "defaultCurrency" TEXT NOT NULL DEFAULT 'TWD'/u);
  for (const column of ["originalAmount", "originalCurrency", "fxRate", "fxRateSource", "fxRateAsOf"]) {
    assert.match(migration, new RegExp(`ALTER TABLE "PersonalExpense" ADD COLUMN "${column}"`, "u"));
  }
  assert.match(migration, /"originalAmount" DECIMAL\(24,6\)/u);
  assert.match(migration, /"fxRate" DECIMAL\(30,16\)/u);
  // No DROP, no rewrite of amountCents, no NOT NULL on new expense columns (old rows stay valid).
  assert.doesNotMatch(migration, /DROP (TABLE|COLUMN)|ALTER COLUMN "amountCents"/u);
  assert.doesNotMatch(migration, /ADD COLUMN "(originalAmount|originalCurrency|fxRate|fxRateSource|fxRateAsOf)"[^;]*NOT NULL/u);
});

test("pending conversions live in their own table so old code never sums them as TWD", () => {
  assert.match(migration, /CREATE TABLE "PersonalPendingConversion"/u);
  assert.match(migration, /"originalAmount" DECIMAL\(24,6\) NOT NULL/u);
  assert.match(migration, /FOREIGN KEY \("ledgerId"\) REFERENCES "PersonalLedger"\("id"\) ON DELETE CASCADE/u);
  assert.doesNotMatch(migration, /"PersonalPendingConversion"[^;]*"amountCents"/u);
});

test("LINE event dedupe table keys on the event and keeps results", () => {
  assert.match(migration, /CREATE TABLE "LineEventReceipt"/u);
  assert.match(migration, /"eventKey" TEXT NOT NULL,[\s\S]*CONSTRAINT "LineEventReceipt_pkey" PRIMARY KEY \("eventKey"\)/u);
  assert.match(migration, /"result" JSONB/u);
});

test("currency confirmation is a new pending action, group tables untouched", () => {
  assert.match(migration, /ALTER TYPE "PersonalLedgerPendingActionType" ADD VALUE 'awaiting_currency'/u);
  assert.doesNotMatch(migration, /"(Group|Ledger|Expense|ExpenseParticipant|Repayment|Member)"\s/u);
  assert.match(schema, /defaultCurrency\s+String\s+@default\("TWD"\)/u);
  assert.match(schema, /model PersonalPendingConversion \{/u);
  assert.match(schema, /model LineEventReceipt \{/u);
  assert.match(schema, /awaiting_currency/u);
});
