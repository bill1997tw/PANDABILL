import { test } from "node:test";
import assert from "node:assert/strict";
import { recommendCurrency, parseLine, toTwdCents, convert, usableQuote, FxInputError, type RateQuote } from "../lib/personal-ledger/fx.ts";

const now = new Date("2026-12-18T08:00:00Z");
const krw: RateQuote = { base: "TWD", currency: "KRW", perTwd: "42.5", source: "fixture", asOf: "2026-12-18T00:00:00Z" };

test("ledger title recommends one currency only for a single country", () => {
  assert.deepEqual(recommendCurrency("韓國釜山五天"), { kind: "single", currency: "KRW", place: "韓國" });
  assert.equal(recommendCurrency("東京自由行").kind, "single");
  const multi = recommendCurrency("日本韓國連走");
  assert.equal(multi.kind, "ask");
  assert.deepEqual(multi.kind === "ask" && multi.candidates.sort(), ["JPY", "KRW"]);
  assert.deepEqual(recommendCurrency("巴黎加羅馬"), { kind: "ask", candidates: ["EUR"], places: ["法國", "義大利"] },
    "two countries ask even with one currency");
  assert.deepEqual(recommendCurrency("週末小旅行"), { kind: "ask", candidates: [], places: [] });
});

test("an explicit currency on a line overrides the ledger default for that line only", () => {
  assert.deepEqual(parseLine("機票5568台幣", "KRW"), { item: "機票", amount: "5568", currency: "TWD", explicit: true });
  assert.deepEqual(parseLine("炸雞 23,000韓元", "JPY"), { item: "炸雞", amount: "23000", currency: "KRW", explicit: true });
  assert.deepEqual(parseLine("拉麵 1200", "JPY"), { item: "拉麵", amount: "1200", currency: "JPY", explicit: false });
  assert.deepEqual(parseLine("午餐 NT$350", "KRW"), { item: "午餐", amount: "350", currency: "TWD", explicit: true });
  assert.deepEqual(parseLine("咖啡 5.50 USD", "TWD"), { item: "咖啡", amount: "5.5", currency: "USD", explicit: true });
  assert.deepEqual(parseLine("7-11 85", "TWD").item, "7-11", "numbers inside item names stay in the item");
  assert.equal(parseLine("新台幣 機票 3000", "KRW").currency, "KRW", "a currency word inside the item is not a tag");
});

test("ambiguous or invalid input is never guessed", () => {
  const code = (fn: () => unknown) => { try { fn(); return "ok"; } catch (e) { return (e as FxInputError).code; } };
  assert.equal(code(() => parseLine("午餐 $300", "TWD")), "AMBIGUOUS_SYMBOL");
  assert.equal(code(() => parseLine("拉麵 ¥900", "JPY")), "AMBIGUOUS_SYMBOL");
  assert.equal(code(() => parseLine("午餐 NT$300日圓", "TWD")), "CONFLICTING_CURRENCY");
  assert.equal(code(() => parseLine("午餐", "TWD")), "NO_AMOUNT");
  assert.equal(code(() => parseLine("500", "TWD")), "NO_ITEM");
  assert.equal(code(() => parseLine("水 0", "TWD")), "INVALID_AMOUNT");
});

test("conversion is exact decimal, rounded half-up once per expense", () => {
  assert.equal(toTwdCents("23000", "KRW", krw), 54118); // 23000/42.5 = 541.176… → 541.18
  assert.equal(toTwdCents("5568", "TWD"), 556800);
  assert.equal(toTwdCents("0.1", "USD", { ...krw, currency: "USD", perTwd: "0.03" }), 333); // 3.333… → 3.33
  assert.equal(toTwdCents("1", "JPY", { ...krw, currency: "JPY", perTwd: "8" }), 13); // 0.125 → 0.13 half-up
  assert.throws(() => toTwdCents("100", "JPY", krw), /RATE_MISMATCH/);
  assert.throws(() => toTwdCents("100", "KRW", { ...krw, perTwd: "0" }), /RATE_INVALID/);
  assert.throws(() => toTwdCents("99999999999", "TWD"), FxInputError, "beyond the Int column");
});

test("missing, stale or future quotes keep the expense pending instead of counting it as 0", () => {
  const line = parseLine("炸雞 23000", "KRW");
  assert.deepEqual(convert(line, undefined, now), { status: "pending" });
  assert.deepEqual(convert(line, { ...krw, asOf: "2026-12-14T00:00:00Z" }, now), { status: "pending" }, "older than 72h");
  assert.deepEqual(convert(line, { ...krw, asOf: "2026-12-19T00:00:00Z" }, now), { status: "pending" }, "future quote");
  const done = convert(line, krw, now);
  assert.equal(done.status, "converted");
  assert.equal(done.status === "converted" && done.rateSource, "fixture");
  assert.equal(convert(parseLine("機票5568台幣", "KRW"), undefined, now).status, "converted", "TWD needs no external rate");
  assert.equal(usableQuote({ ...krw, asOf: "not a date" }, now), false);
});
