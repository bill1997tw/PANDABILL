import type { LineEventSource } from "../line/types.ts";

export type MenuMode = "xiaoer" | "settlement" | "personal-accounting";

export function getXiaoerMenuText(inGroup = false) {
  return [
    "小二來哩～請大人儘管吩咐！",
    "",
    `想記錄個人消費？${inGroup ? "請私訊小二" : "直接"}輸入【記帳】，小二就能為您建立獨立帳本，不需建立活動，也能輕鬆記錄日常及旅遊開銷！`,
    "",
    "若大人需要多人分帳，小二也能幫您處理以下事務：",
    "",
    "1. 建立活動：請直接輸入活動名稱",
    "2. 加入 + ／退出活動 - 或手動新增/刪除成員",
    "3. 確認成員：僅活動建立者",
    "4. 設定收款方式：私訊小二設定",
    "5. 新增支出",
    "6. 查看目前支出",
    "7. 刪除支出",
    "8. 更正支出",
    "9. 更正還款",
    "",
    "或是大人需要【算帳】也沒有問題～"
  ].join("\n");
}

export function getWelcomeReply(source: LineEventSource, joining = false) {
  const inGroup = source.type !== "user";
  const lines = [getXiaoerMenuText(inGroup)];
  if (joining && inGroup) {
    lines.push(
      "",
      `群組 ID：${source.groupId ?? source.roomId ?? "未知"}`,
      "例如輸入：建立活動 宜蘭三天兩夜"
    );
  } else if (joining) {
    lines.push("", "多人分帳請邀請小二加入群組；私訊輸入【設定】可設定收款方式。");
  }
  return {
    text: lines.join("\n"),
    quickReplies: [
      { label: "個人記帳", text: "記帳" },
      { label: "多人分帳", text: inGroup ? "建立活動" : "多人分帳" },
      { label: "查看帳本", text: inGroup ? "查看帳本" : "查看歷史記帳" },
      { label: "算帳", text: "算帳" },
      { label: "使用說明", text: "使用說明" }
    ]
  };
}

export function getGroupGuideText() {
  return [
    "大人，請先邀請小二加入 LINE 群組，再在群組裡依序輸入：",
    "①【建立活動 宜蘭三天兩夜】",
    "② 請同行的大人輸入【+】加入，或輸入【新增成員 小明 小華】。",
    "③ 由活動建立者輸入【確認成員】。",
    "④ 輸入【晚餐1000我付】記錄支出，再用【算帳】查看結算選單。",
    "輸入【查看帳本】可列出群組活動；收款方式請私訊小二輸入【設定】。"
  ].join("\n");
}

export function getUsageGuideText() {
  return [
    "大人想自己記帳？請私訊小二輸入【記帳】，不必建立活動～",
    "選【1】開始記帳，輸入帳本名稱，再輸入【早餐80】。多筆請分行輸入。",
    "已有帳本可直接輸入【記帳】繼續，或用【查看本次花費】、【查看歷史記帳】查詢。",
    "",
    getGroupGuideText(),
    "",
    "隨時輸入【小二】可重新開啟主選單。"
  ].join("\n");
}

export function getSettlementMenuText() {
  return [
    "大人您要結帳了嗎?~小二聽您差遣~您需要...",
    "",
    "1. 查看目前結算",
    "2. 帳本結算",
    "3. 代墊 MVP",
    "4. 結束活動並封存帳本",
    "5. 查看帳本"
  ].join("\n");
}

export function getExpenseGuideText() {
  return [
    "可用語法：",
    "",
    "晚餐1000我付",
    "晚餐1000我付 小明 小華分",
    "晚餐1000我付400小明200小華",
    "",
    "借款（借款人是唯一分攤者）：",
    "小八玩偶14000小華付小明借款",
    "小明跟小華借14000",
    "",
    "品項含數字也可直接輸入：",
    "小8玩偶17000小明付",
    "3COINS13400小華付",
    "若品項名稱以數字結尾，請在金額前空一格。",
    "",
    "多筆可用 / 分隔：",
    "",
    "晚餐1000我付 / 飲料500小華付",
    "",
    "中途還款：",
    "小明還款14000給小華"
  ].join("\n");
}

export function getPaymentSetupGuideText() {
  return "請私聊小二，並輸入【設定】哦～";
}
