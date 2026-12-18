// Personal (1:1 chat) multi-currency core. Pure functions only: no DB, no network.
// Group ledgers, splits and settlements are never converted (see docs/personal-fx-plan.md).

export const SUPPORTED = ["TWD", "KRW", "JPY", "USD", "HKD", "MOP", "CNY", "THB", "SGD", "EUR", "GBP", "MYR", "VND", "AUD"] as const;
export type Currency = (typeof SUPPORTED)[number];

// Longest aliases first so "新台幣" wins over "台幣", "澳門幣" over "澳幣".
const ALIASES: Array<[string, Currency]> = ([
  ["新台幣", "TWD"], ["台幣", "TWD"], ["臺幣", "TWD"], ["NTD", "TWD"], ["NT$", "TWD"], ["TWD", "TWD"], ["元台幣", "TWD"],
  ["韓元", "KRW"], ["韓幣", "KRW"], ["韓圜", "KRW"], ["韓圓", "KRW"], ["KRW", "KRW"], ["₩", "KRW"],
  ["日圓", "JPY"], ["日元", "JPY"], ["日幣", "JPY"], ["JPY", "JPY"], ["円", "JPY"],
  ["美元", "USD"], ["美金", "USD"], ["US$", "USD"], ["USD", "USD"],
  ["港幣", "HKD"], ["港元", "HKD"], ["HK$", "HKD"], ["HKD", "HKD"],
  ["澳門幣", "MOP"], ["葡幣", "MOP"], ["MOP", "MOP"],
  ["人民幣", "CNY"], ["RMB", "CNY"], ["CNY", "CNY"],
  ["泰銖", "THB"], ["THB", "THB"], ["฿", "THB"],
  ["新加坡幣", "SGD"], ["新幣", "SGD"], ["S$", "SGD"], ["SGD", "SGD"],
  ["歐元", "EUR"], ["EUR", "EUR"], ["€", "EUR"],
  ["英鎊", "GBP"], ["GBP", "GBP"], ["£", "GBP"],
  ["馬幣", "MYR"], ["令吉", "MYR"], ["RM", "MYR"], ["MYR", "MYR"],
  ["越南盾", "VND"], ["VND", "VND"], ["₫", "VND"],
  ["澳幣", "AUD"], ["澳元", "AUD"], ["A$", "AUD"], ["AUD", "AUD"]
] as Array<[string, Currency]>).sort((a, b) => b[0].length - a[0].length);

// Place → currency. Several countries (even with one currency) or unknown places are never decided for the user.
const PLACES: Array<[RegExp, string, Currency]> = [
  [/台灣|臺灣|台北|臺北|高雄|台中|臺中|台南|臺南|花蓮|墾丁|宜蘭/u, "台灣", "TWD"],
  [/韓國|首爾|釜山|濟州|大邱|仁川|慶州/u, "韓國", "KRW"],
  [/日本|東京|大阪|京都|北海道|札幌|福岡|沖繩|名古屋|奈良|神戶|橫濱/u, "日本", "JPY"],
  [/美國|紐約|洛杉磯|舊金山|夏威夷|西雅圖|拉斯維加斯/u, "美國", "USD"],
  [/香港/u, "香港", "HKD"],
  [/澳門/u, "澳門", "MOP"],
  [/中國|上海|北京|廣州|深圳|成都|廈門/u, "中國", "CNY"],
  [/泰國|曼谷|清邁|普吉/u, "泰國", "THB"],
  [/新加坡/u, "新加坡", "SGD"],
  [/法國|巴黎|尼斯/u, "法國", "EUR"], [/德國|柏林|慕尼黑/u, "德國", "EUR"], [/義大利|羅馬|米蘭|威尼斯|佛羅倫斯/u, "義大利", "EUR"],
  [/西班牙|巴塞隆納|馬德里/u, "西班牙", "EUR"], [/荷蘭|阿姆斯特丹/u, "荷蘭", "EUR"], [/奧地利|維也納/u, "奧地利", "EUR"],
  [/希臘|雅典/u, "希臘", "EUR"], [/葡萄牙|里斯本/u, "葡萄牙", "EUR"], [/芬蘭|赫爾辛基/u, "芬蘭", "EUR"], [/比利時|布魯塞爾/u, "比利時", "EUR"],
  [/英國|倫敦|愛丁堡/u, "英國", "GBP"],
  [/馬來西亞|吉隆坡|檳城|沙巴/u, "馬來西亞", "MYR"],
  [/越南|河內|胡志明|峴港/u, "越南", "VND"],
  [/澳洲|雪梨|墨爾本|布里斯本/u, "澳洲", "AUD"]
];

export type Recommendation =
  | { kind: "single"; currency: Currency; place: string }
  | { kind: "ask"; candidates: Currency[]; places: string[] };

// One recommendation only when exactly one country matches; otherwise the user chooses.
export function recommendCurrency(title: string): Recommendation {
  const hits = PLACES.filter(([re]) => re.test(title));
  if (hits.length === 1) return { kind: "single", currency: hits[0][2], place: hits[0][1] };
  return { kind: "ask", candidates: [...new Set(hits.map((h) => h[2]))], places: hits.map((h) => h[1]) };
}

export function currencyFromText(text: string): Currency | null {
  const t = text.trim().toUpperCase();
  const hit = ALIASES.find(([alias]) => alias.toUpperCase() === t);
  return hit ? hit[1] : null;
}

export type FxErrorCode = "NO_AMOUNT" | "AMBIGUOUS_SYMBOL" | "CONFLICTING_CURRENCY" | "INVALID_AMOUNT" | "NO_ITEM";
export class FxInputError extends Error {
  readonly code: FxErrorCode;
  constructor(code: FxErrorCode) {
    super(code);
    this.code = code;
  }
}

export interface ParsedLine {
  item: string;
  amount: string; // canonical decimal string, e.g. "23000" or "12.5"
  currency: Currency;
  explicit: boolean; // true when the line itself named a currency (overrides the ledger default for this line only)
}

const AMOUNT = "(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d{1,6}))?";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALIAS_GROUP = "(" + ALIASES.map(([a]) => escape(a)).join("|") + ")";
// [prefix alias] amount [suffix alias] at the end of the line.
const TAIL = new RegExp("^(.*?)\\s*" + ALIAS_GROUP + "?\\s*" + AMOUNT + "\\s*" + ALIAS_GROUP + "?\\s*$", "iu");

export function parseLine(line: string, ledgerDefault: Currency): ParsedLine {
  const text = line.trim();
  if (/[$¥]/u.test(text.replace(/(NT|US|HK|S|A)\$/giu, ""))) {
    throw new FxInputError("AMBIGUOUS_SYMBOL"); // a lone $ or ¥ is never guessed
  }
  const m = TAIL.exec(text);
  if (!m) throw new FxInputError("NO_AMOUNT");
  const [, rawItem, prefix, whole, fraction, suffix] = m;
  const item = rawItem.trim();
  if (!item) throw new FxInputError("NO_ITEM");
  const pre = prefix ? currencyFromText(prefix) : null;
  const post = suffix ? currencyFromText(suffix) : null;
  if (pre && post && pre !== post) throw new FxInputError("CONFLICTING_CURRENCY");
  const digits = whole.replace(/,/g, "");
  const frac = (fraction ?? "").replace(/0+$/, "");
  const amount = frac ? `${BigInt(digits)}.${frac}` : String(BigInt(digits));
  if (/^0(\.0*)?$/.test(amount)) throw new FxInputError("INVALID_AMOUNT");
  const named = pre ?? post;
  return { item, amount, currency: named ?? ledgerDefault, explicit: named !== null };
}

// Exact decimal arithmetic with BigInt; never JS floating point.
function decimal(value: string): { n: bigint; scale: number } {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new FxInputError("INVALID_AMOUNT");
  const [w, f = ""] = value.split(".");
  return { n: BigInt(w + f), scale: f.length };
}

export interface RateQuote {
  base: "TWD";
  currency: Currency;
  perTwd: string; // provider quote: 1 TWD = perTwd units of `currency`
  source: string;
  asOf: string; // ISO timestamp from the provider
}

export const MAX_CENTS = 2_147_483_647; // Prisma Int column limit

// TWD cents = amount / perTwd * 100, rounded half-up once per expense (sum the cents, never re-round totals).
export function toTwdCents(amount: string, currency: Currency, quote?: RateQuote): number {
  const a = decimal(amount);
  let num: bigint, den: bigint;
  if (currency === "TWD") {
    num = a.n * 100n;
    den = 10n ** BigInt(a.scale);
  } else {
    if (!quote || quote.currency !== currency || quote.base !== "TWD") throw new Error("RATE_MISMATCH");
    const r = decimal(quote.perTwd);
    if (r.n <= 0n) throw new Error("RATE_INVALID");
    num = a.n * 100n * 10n ** BigInt(r.scale);
    den = r.n * 10n ** BigInt(a.scale);
  }
  const cents = (2n * num + den) / (2n * den);
  if (cents > BigInt(MAX_CENTS)) throw new FxInputError("INVALID_AMOUNT");
  return Number(cents);
}

// Rejects missing currencies, non-positive or stale/future quotes. maxAgeHours=72 for the fallback cache.
export function usableQuote(quote: RateQuote | undefined, now: Date, maxAgeHours = 72): quote is RateQuote {
  if (!quote) return false;
  const at = Date.parse(quote.asOf);
  if (!Number.isFinite(at) || at > now.getTime() + 5 * 60_000) return false;
  if (now.getTime() - at > maxAgeHours * 3_600_000) return false;
  try { return decimal(quote.perTwd).n > 0n; } catch { return false; }
}

export type Conversion =
  | { status: "converted"; twdCents: number; rate: string; rateSource: string; rateAsOf: string }
  | { status: "pending" }; // kept in the original currency; never counted as 0 TWD

export function convert(line: ParsedLine, quote: RateQuote | undefined, now: Date): Conversion {
  if (line.currency === "TWD") {
    return { status: "converted", twdCents: toTwdCents(line.amount, "TWD"), rate: "1", rateSource: "TWD", rateAsOf: now.toISOString() };
  }
  if (!usableQuote(quote, now) || quote.currency !== line.currency) return { status: "pending" };
  return { status: "converted", twdCents: toTwdCents(line.amount, line.currency, quote), rate: quote.perTwd, rateSource: quote.source, rateAsOf: quote.asOf };
}
