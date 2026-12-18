import assert from "node:assert/strict";
import test from "node:test";

import { lineEventKey, runOnce, type EventReceiptStore } from "../lib/line/event-dedupe.ts";

function memoryStore(): EventReceiptStore & { rows: Map<string, unknown> } {
  const rows = new Map<string, unknown>();
  return {
    rows,
    async find(key) { return rows.has(key) ? { result: rows.get(key) } : null; },
    async save(key, result) {
      if (rows.has(key)) return false;
      rows.set(key, result);
      return true;
    }
  };
}

test("event key prefers webhookEventId, falls back to channel + message id", () => {
  assert.equal(lineEventKey({ webhookEventId: "01H123", message: { id: "m1" } }, "chan"), "evt:01H123");
  assert.equal(lineEventKey({ message: { id: "m1" } }, "chan"), "msg:chan:m1");
  assert.equal(lineEventKey({}, "chan"), null);
});

test("a redelivered event returns the stored result and does not run the work again", async () => {
  const store = memoryStore();
  let runs = 0;
  const work = async () => { runs += 1; return { reply: "已記帳 2 筆" }; };
  const first = await runOnce(store, "evt:1", work);
  const second = await runOnce(store, "evt:1", work);
  assert.deepEqual(first, { reply: "已記帳 2 筆", replayed: false });
  assert.deepEqual(second, { reply: "已記帳 2 筆", replayed: true });
  assert.equal(runs, 1);
});

test("without a key the work runs normally (no dedupe possible)", async () => {
  const store = memoryStore();
  let runs = 0;
  await runOnce(store, null, async () => { runs += 1; return { reply: "ok" }; });
  await runOnce(store, null, async () => { runs += 1; return { reply: "ok" }; });
  assert.equal(runs, 2);
  assert.equal(store.rows.size, 0);
});

test("a concurrent duplicate that loses the insert race replays the winner's result", async () => {
  const store = memoryStore();
  const original = store.save.bind(store);
  store.save = async (key, result) => { await original(key, { reply: "winner" }); return original(key, result); };
  const outcome = await runOnce(store, "evt:race", async () => ({ reply: "loser" }));
  assert.deepEqual(outcome, { reply: "winner", replayed: true });
});
