import assert from "node:assert/strict";
import test from "node:test";

import { getUsageGuideText, getWelcomeReply, getXiaoerMenuText } from "../lib/commands/help.ts";
import { parseExpenseBlock } from "../lib/commands/expense.ts";
import { parseRepaymentInput } from "../lib/commands/repayment.ts";
import { replyLineText, toLineTextMessage } from "../lib/line/client.ts";
import { parseLineCommand } from "../lib/line/parser.ts";
import { shouldTreatAsPersonalLedgerNameInput } from "../lib/personal-ledger/routing.ts";

test("xiaoer menu points users to private personal accounting", () => {
  const menu = getXiaoerMenuText();

  assert.match(menu, /^小二來哩～請大人儘管吩咐！\n\n想記錄個人消費？直接輸入【記帳】/u);
  assert.match(menu, /不需建立活動/u);
  assert.match(menu, /或是大人需要【算帳】也沒有問題～$/u);
  assert.match(getXiaoerMenuText(true), /私訊小二輸入【記帳】/u);
  assert.equal(menu.match(/^[1-9]\. /gmu)?.length, 9);
  assert.match(getUsageGuideText(), /私訊小二輸入【記帳】[\s\S]+開始記帳[\s\S]+建立活動/u);
  assert.doesNotMatch(menu + getUsageGuideText(), /外幣|自動換算/u);
});

for (const type of ["user", "group", "room"] as const) {
  test(`${type} welcome and 小二 use five routable text actions`, () => {
    const source = { type, userId: "user-test", ...(type === "group" ? { groupId: "group-test" } :
      type === "room" ? { roomId: "room-test" } : {}) };
    const privateChat = type === "user";
    for (const joining of [true, false]) {
      const message = toLineTextMessage(getWelcomeReply(source, joining));
      assert.ok(message.text.startsWith(getXiaoerMenuText(!privateChat)));
      if (joining && !privateChat) assert.ok(message.text.includes(`群組 ID：${type}-test`));
      if (joining && privateChat) assert.match(message.text, /【設定】/u);
      const items = message.quickReply!.items;
      assert.deepEqual(items.map(item => item.action.label),
        ["個人記帳", "多人分帳", "查看帳本", "算帳", "使用說明"]);
      const kinds = items.map(item => {
        assert.equal(item.type, "action");
        assert.equal(item.action.type, "message");
        const command = parseLineCommand(item.action.text);
        assert.equal(shouldTreatAsPersonalLedgerNameInput(command), false);
        return command.kind;
      });
      assert.deepEqual(kinds, [
        "personal-ledger-menu",
        privateChat ? "group-help" : "create-ledger-help",
        privateChat ? "personal-ledger-history" : "list-ledgers",
        "settlement-help",
        "usage-help"
      ]);
    }
  });
}

test("reply body carries Quick Reply only on the welcome message, without contacting LINE", async t => {
  const original = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  process.env.LINE_CHANNEL_ACCESS_TOKEN = "test-only";
  t.after(() => {
    if (original === undefined) delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    else process.env.LINE_CHANNEL_ACCESS_TOKEN = original;
  });
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 200 });
  });
  const welcome = getWelcomeReply({ type: "user" });
  await replyLineText("test-1", welcome);
  await replyLineText("test-2", "一般回覆");
  assert.deepEqual(requests, [
    { replyToken: "test-1", messages: [toLineTextMessage(welcome)] },
    { replyToken: "test-2", messages: [{ type: "text", text: "一般回覆" }] }
  ]);
});

test("text shortcuts, group expenses, borrowing and repayment remain available", () => {
  assert.equal(parseLineCommand("小二").kind, "xiaoer-help");
  assert.equal(parseLineCommand("查看帳本").kind, "list-ledgers");
  assert.equal(parseLineCommand("建立活動 宜蘭").kind, "create-ledger");
  const expense = parseExpenseBlock("晚餐1000我付");
  assert.ok("payerIsSender" in expense && expense.payerIsSender && expense.amount === "1000");
  const loan = parseExpenseBlock("小明跟小華借14000");
  assert.ok("isBorrowing" in loan && loan.isBorrowing && loan.payerName === "小華");
  assert.deepEqual(loan.participantNames, ["小明"]);
  assert.deepEqual(parseRepaymentInput("小明還款14000給小華"),
    { payerName: "小明", receiverName: "小華", amount: "14000" });
});
