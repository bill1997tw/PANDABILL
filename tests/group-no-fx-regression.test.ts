import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseExpenseBlock } from "../lib/commands/expense.ts";
import { splitAmountEvenly } from "../lib/calcSplit.ts";
import { parseAmountToCents } from "../lib/currency.ts";

// Group / multi-person chats never convert currencies (docs/personal-fx-plan.md).
test("group expense parsing is unchanged: plain amounts only, currency words are not accepted", () => {
  assert.deepEqual(parseExpenseBlock("晚餐 3000 我付"), {
    title: "晚餐", amount: "3000", payerName: "我", payerIsSender: true,
    isBorrowing: false, participantNames: null, shares: []
  });
  assert.deepEqual(parseExpenseBlock("晚餐 3000日圓 我付"), { block: "晚餐 3000日圓 我付", reason: "格式不正確" });
  assert.deepEqual(parseExpenseBlock("晚餐 3000 日圓 我付"), { block: "晚餐 3000 日圓 我付", reason: "格式不正確" });
});

test("group split and amount parsing stay in plain cents", () => {
  assert.equal(parseAmountToCents("3000"), 300000);
  const shares = splitAmountEvenly(1000, ["a", "b", "c"]);
  assert.deepEqual(shares.map((s) => s.shareCents), [334, 333, 333]);
  assert.equal(shares.reduce((n, s) => n + s.shareCents, 0), 1000);
});

test("group modules do not import the personal FX code", () => {
  for (const file of [
    "lib/commands/expense.ts", "lib/calcSplit.ts", "lib/calcSettlement.ts", "lib/ledger-service.ts",
    "lib/group-service.ts", "lib/groupSummary.ts", "lib/commands/settlement.ts", "lib/commands/repayment.ts"
  ]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /personal-ledger\/fx|fx-provider|fx-flow/u, file);
  }
});
