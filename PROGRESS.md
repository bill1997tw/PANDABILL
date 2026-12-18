# LINE 小二（PANDABILL）｜工程交接

## VB-20261218-02 Phase 4｜個人記帳多幣別（2026-12-18，Claude Code）

- 接手時發現 Codex 未提交成果（分支 codex/xiaoer-welcome-quick-replies：歡迎快速回覆、選單、docs/personal-fx-plan.md），測試 79/79，原樣保存為本機 commit 601a90a（未推送、未審查）。
- 新分支 claude/xiaoer-personal-fx（從 601a90a 開出，僅本機）：
  - lib/personal-ledger/fx.ts（純函式，不連 DB／網路）：14 種幣別與中文別名、帳本名稱推薦幣別（單一國家才推薦；多國含同幣別、不明地點一律請使用者選）、單筆明示幣別優先（「機票5568台幣」只影響該筆）、單獨 $／¥ 與矛盾幣別不猜、千分位與小數、BigInt 精確換算（每筆四捨五入至台幣分、Int 上限檢查）、匯率報價驗證（≤72 小時、拒絕未來／非正數），無可用匯率時「待換算」不當 0。
  - tests/personal-fx.test.ts 5 案例；全套 84/84，tsc --noEmit 通過。
- 尚未接入：Prisma schema／Neon 遷移（帳本 defaultCurrency 等、支出原幣欄位、待換算表、webhook 去重）、匯率提供者與快取、LINE 對話流程與開場語、群組不換幣回歸。
- 待老闆裁決：① 匯率服務（計畫建議 ExchangeRate-API 免費版，需註冊帳號與後端金鑰）② Neon 遷移與正式部署（build:production 會自動 migrate deploy）③ 推送分支前確認 Vercel Preview 環境不連正式 Neon。
- 2026-12-18：panda_bill 的 Preview 與 Production 共用 DATABASE_URL、LINE 金鑰與 Supabase service role（僅看名稱）。故在 vercel.json 對本分支與 Codex 分支關閉自動部署後才推送；隔離測試庫仍待建立。
