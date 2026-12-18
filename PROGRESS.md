# LINE 小二（PANDABILL）｜工程交接

## VB-20261218-02 Phase 4 續作｜多幣別資料層與對話邏輯（2026-12-18 22:30，Claude Code，老闆核准本機續作）

- migration 檔 prisma/migrations/20261218150000_personal_multicurrency（只寫檔，未套任何資料庫）：PersonalLedger.defaultCurrency（預設 TWD，舊帳本不變）；PersonalExpense 增加 originalAmount Decimal(24,6)、originalCurrency、fxRate Decimal(30,16)、fxRateSource、fxRateAsOf（皆可空，舊資料視為台幣）；新表 PersonalPendingConversion（待換算另放，舊程式加總 amountCents 不會把它算成 0）；新表 LineEventReceipt（事件去重，主鍵 eventKey）；待確認新增 awaiting_currency。schema.prisma 同步；prisma migrate diff 由舊→新 schema 產生的 SQL 與手寫檔一致。本機拋棄式 PostgreSQL 18 從頭套 12 個 migration 全部成功，舊帳本預設 TWD、舊支出原幣為 NULL、待換算隨帳本刪除連動、重複事件鍵被主鍵擋下。
- lib/personal-ledger/fx-provider.ts：可替換的匯率介面 FxRateProvider＋假匯率 createStubFxProvider（不連外、不需金鑰）＋safeQuote（錯誤、幣別不符、過期一律視為沒有匯率）。
- lib/personal-ledger/fx-flow.ts：開場語（單一國家推薦一種幣別並提供確認／台幣／自選；多國或不明只請使用者選）、幣別回覆解析、逐行計畫（任一行錯誤整批不寫並指出行號）、逐行換算（每種外幣一批只查一次；缺匯率→待換算不猜）、回覆格式（約 NT$、匯率、來源、日期；待換算另列不計入台幣）。
- lib/line/event-dedupe.ts：事件鍵（webhookEventId，缺少時頻道＋訊息 ID）與 runOnce（重送回傳原結果、不重跑；並發輸家回傳贏家結果）。
- 測試先行：新增 4 檔 22 案例（migration 4、對話與換算 11、去重 4、群組不換幣回歸 3）；全套 106/106，tsc --noEmit 通過。
- 未做（需隔離資料庫才能驗證）：Prisma repository 寫入新欄位、service.ts 接上新流程（建議加 PERSONAL_FX_ENABLED 開關預設關）、runOnce 與業務寫入同一交易、真實匯率提供者（待老闆註冊 ExchangeRate-API）、補換算與更正指令（第三批）。
- 紅線：未套任何資料庫、未部署、未推 main；本分支 vercel.json 自動部署仍關閉。

## VB-20261218-02 Phase 4｜個人記帳多幣別（2026-12-18，Claude Code）

- 接手時發現 Codex 未提交成果（分支 codex/xiaoer-welcome-quick-replies：歡迎快速回覆、選單、docs/personal-fx-plan.md），測試 79/79，原樣保存為本機 commit 601a90a（未推送、未審查）。
- 新分支 claude/xiaoer-personal-fx（從 601a90a 開出，僅本機）：
  - lib/personal-ledger/fx.ts（純函式，不連 DB／網路）：14 種幣別與中文別名、帳本名稱推薦幣別（單一國家才推薦；多國含同幣別、不明地點一律請使用者選）、單筆明示幣別優先（「機票5568台幣」只影響該筆）、單獨 $／¥ 與矛盾幣別不猜、千分位與小數、BigInt 精確換算（每筆四捨五入至台幣分、Int 上限檢查）、匯率報價驗證（≤72 小時、拒絕未來／非正數），無可用匯率時「待換算」不當 0。
  - tests/personal-fx.test.ts 5 案例；全套 84/84，tsc --noEmit 通過。
- 尚未接入：Prisma schema／Neon 遷移（帳本 defaultCurrency 等、支出原幣欄位、待換算表、webhook 去重）、匯率提供者與快取、LINE 對話流程與開場語、群組不換幣回歸。
- 待老闆裁決：① 匯率服務（計畫建議 ExchangeRate-API 免費版，需註冊帳號與後端金鑰）② Neon 遷移與正式部署（build:production 會自動 migrate deploy）③ 推送分支前確認 Vercel Preview 環境不連正式 Neon。
- 2026-12-18：panda_bill 的 Preview 與 Production 共用 DATABASE_URL、LINE 金鑰與 Supabase service role（僅看名稱）。故在 vercel.json 對本分支與 Codex 分支關閉自動部署後才推送；隔離測試庫仍待建立。
