import assert from "node:assert/strict";
import test from "node:test";

import { createStubFxProvider, safeQuote, type FxRateProvider } from "../lib/personal-ledger/fx-provider.ts";
import {
  formatFxRecorded,
  formatLedgerOpening,
  planFxExpenses,
  priceFxExpenses,
  resolveCurrencyReply
} from "../lib/personal-ledger/fx-flow.ts";
import { recommendCurrency } from "../lib/personal-ledger/fx.ts";

const now = new Date("2026-12-18T12:00:00Z");
const asOf = "2026-12-18T00:00:00Z";
const stub = createStubFxProvider({ KRW: "40", JPY: "4.5" }, asOf);

test("opening message recommends one currency for a single country and offers choices", () => {
  const text = formatLedgerOpening("首爾五天", recommendCurrency("首爾五天"));
  assert.match(text, /已開始「首爾五天」/u);
  assert.match(text, /韓元（KRW）/u);
  assert.match(text, /確認/u);
  assert.match(text, /台幣/u);
  assert.match(text, /機票5568台幣/u); // teaches the per-line override
});

test("opening message asks when several countries or none match", () => {
  const multi = formatLedgerOpening("東京首爾十天", recommendCurrency("東京首爾十天"));
  assert.match(multi, /請回覆這本帳要用的幣別/u);
  assert.match(multi, /日圓（JPY）/u);
  assert.match(multi, /韓元（KRW）/u);
  const unknown = formatLedgerOpening("年終出遊", recommendCurrency("年終出遊"));
  assert.match(unknown, /請回覆這本帳要用的幣別/u);
  assert.doesNotMatch(unknown, /小二猜/u);
});

test("currency reply: confirm uses the single recommendation, 台幣 means TWD, aliases pick a currency", () => {
  const single = recommendCurrency("首爾五天");
  assert.equal(resolveCurrencyReply("確認", single), "KRW");
  assert.equal(resolveCurrencyReply("台幣", single), "TWD");
  assert.equal(resolveCurrencyReply("僅台幣", single), "TWD");
  assert.equal(resolveCurrencyReply("日圓", single), "JPY");
  assert.equal(resolveCurrencyReply("確認", recommendCurrency("東京首爾十天")), null); // nothing to confirm
  assert.equal(resolveCurrencyReply("隨便", single), null);
});

test("explicit currency on one line wins and does not change the next line", () => {
  const plan = planFxExpenses("炸雞23000\n機票5568台幣\n咖啡 5000", "KRW");
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.deepEqual(plan.lines.map((l) => [l.item, l.currency, l.explicit]), [
    ["炸雞", "KRW", false], ["機票", "TWD", true], ["咖啡", "KRW", false]
  ]);
});

test("any bad line rejects the whole batch with its line number", () => {
  const plan = planFxExpenses("炸雞23000\n拉麵 $12", "KRW");
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.equal(plan.lineNumber, 2);
  assert.equal(plan.code, "AMBIGUOUS_SYMBOL");
});

test("conversion uses the provider quote and rounds each line to TWD cents", async () => {
  const plan = planFxExpenses("炸雞23000\n機票5568台幣", "KRW");
  assert.ok(plan.ok);
  const priced = await priceFxExpenses(plan.ok ? plan.lines : [], stub, now);
  assert.deepEqual(priced.converted.map((r) => [r.item, r.twdCents, r.rate]), [["炸雞", 57500, "40"], ["機票", 556800, "1"]]);
  assert.equal(priced.pending.length, 0);
});

test("missing, failing or stale rates mark the line pending instead of guessing", async () => {
  const plan = planFxExpenses("麵包 300歐元\n炸雞23000", "KRW");
  assert.ok(plan.ok);
  const lines = plan.ok ? plan.lines : [];
  const missing = await priceFxExpenses(lines, stub, now); // stub has no EUR
  assert.deepEqual(missing.pending.map((p) => [p.item, p.originalAmount, p.originalCurrency]), [["麵包", "300", "EUR"]]);
  assert.deepEqual(missing.converted.map((r) => r.item), ["炸雞"]);

  const failing: FxRateProvider = { name: "down", async getQuote() { throw new Error("network down"); } };
  const down = await priceFxExpenses(lines, failing, now);
  assert.equal(down.converted.length, 0);
  assert.equal(down.pending.length, 2);

  const stale = createStubFxProvider({ KRW: "40", EUR: "0.03" }, "2026-12-10T00:00:00Z");
  const old = await priceFxExpenses(lines, stale, now);
  assert.equal(old.converted.length, 0);
  assert.equal(old.pending.length, 2);
});

test("TWD lines never call the provider", async () => {
  let calls = 0;
  const counting: FxRateProvider = { name: "count", async getQuote() { calls += 1; return undefined; } };
  const plan = planFxExpenses("午餐 250\n車票 120元台幣", "TWD");
  assert.ok(plan.ok);
  const priced = await priceFxExpenses(plan.ok ? plan.lines : [], counting, now);
  assert.equal(calls, 0);
  assert.deepEqual(priced.converted.map((r) => r.twdCents), [25000, 12000]);
});

test("each currency is quoted once per batch", async () => {
  const seen: string[] = [];
  const spy: FxRateProvider = { name: "spy", async getQuote(c, at) { seen.push(c); return stub.getQuote(c, at); } };
  const plan = planFxExpenses("A 100\nB 200\nC 300日圓", "KRW");
  assert.ok(plan.ok);
  await priceFxExpenses(plan.ok ? plan.lines : [], spy, now);
  assert.deepEqual(seen.sort(), ["JPY", "KRW"]);
});

test("safeQuote rejects a quote for another currency", async () => {
  const wrong: FxRateProvider = { name: "wrong", async getQuote() { return { base: "TWD", currency: "JPY", perTwd: "4.5", source: "x", asOf }; } };
  assert.equal(await safeQuote(wrong, "KRW", now), undefined);
});

test("reply shows approximate TWD with source and date, and pending in original currency", async () => {
  const plan = planFxExpenses("炸雞23000\n麵包 300歐元", "KRW");
  assert.ok(plan.ok);
  const priced = await priceFxExpenses(plan.ok ? plan.lines : [], stub, now);
  const text = formatFxRecorded(priced);
  assert.match(text, /炸雞 23,000 KRW ≈ NT\$575\.00（1 台幣 = 40 KRW，stub，2026-12-18）/u);
  assert.match(text, /麵包 300 EUR：待換算/u);
  assert.match(text, /待換算 1 筆，不計入台幣總額/u);
});
