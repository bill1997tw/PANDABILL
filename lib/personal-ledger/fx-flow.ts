// Dialog logic for personal multi-currency ledgers. Pure apart from the injected rate provider.
// Group ledgers never use this module.
import {
  FxInputError,
  convert,
  currencyFromText,
  parseLine,
  type Currency,
  type FxErrorCode,
  type ParsedLine,
  type RateQuote,
  type Recommendation
} from "./fx.ts";
import { safeQuote, type FxRateProvider } from "./fx-provider.ts";

const NAMES: Record<Currency, string> = {
  TWD: "台幣", KRW: "韓元", JPY: "日圓", USD: "美元", HKD: "港幣", MOP: "澳門幣", CNY: "人民幣",
  THB: "泰銖", SGD: "新加坡幣", EUR: "歐元", GBP: "英鎊", MYR: "馬幣", VND: "越南盾", AUD: "澳幣"
};
const label = (c: Currency) => `${NAMES[c]}（${c}）`;

// Sent right after a personal ledger is created.
export function formatLedgerOpening(name: string, rec: Recommendation): string {
  const tip = "單筆可以在金額後面寫幣別，例如「機票5568台幣」，只影響那一筆。";
  if (rec.kind === "single") {
    return [
      `已開始「${name}」。`,
      `小二猜這趟用${label(rec.currency)}記帳：`,
      `回「確認」用${NAMES[rec.currency]}；回「台幣」只記台幣；或直接回其他幣別，例如「日圓」。`,
      tip
    ].join("\n");
  }
  const ask = rec.candidates.length
    ? `請回覆這本帳要用的幣別，可能是：${rec.candidates.map(label).join("、")}。回「台幣」只記台幣。`
    : "請回覆這本帳要用的幣別，例如「韓元」「日圓」；回「台幣」只記台幣。";
  return [`已開始「${name}」。`, ask, tip].join("\n");
}

// Reply to the opening question. null = not understood (ask again), never a guess.
export function resolveCurrencyReply(text: string, rec: Recommendation): Currency | null {
  const t = text.trim();
  if (t === "確認" || t === "確定" || t === "好") return rec.kind === "single" ? rec.currency : null;
  if (t === "台幣" || t === "僅台幣" || t === "只記台幣") return "TWD";
  return currencyFromText(t);
}

export type FxPlan =
  | { ok: true; lines: ParsedLine[] }
  | { ok: false; lineNumber: number; code: FxErrorCode | "TOO_MANY_LINES" };

// One expense per line (or separated by 、). Any invalid line rejects the whole batch.
export function planFxExpenses(text: string, ledgerDefault: Currency, maxLines = 20): FxPlan {
  const raw = text.split(/\r?\n|、/u).map((l) => l.trim()).filter(Boolean);
  if (raw.length > maxLines) return { ok: false, lineNumber: maxLines + 1, code: "TOO_MANY_LINES" };
  const lines: ParsedLine[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    try {
      lines.push(parseLine(raw[i], ledgerDefault));
    } catch (error) {
      if (error instanceof FxInputError) return { ok: false, lineNumber: i + 1, code: error.code };
      throw error;
    }
  }
  return lines.length ? { ok: true, lines } : { ok: false, lineNumber: 1, code: "NO_AMOUNT" };
}

export type ConvertedRow = ParsedLine & {
  order: number; twdCents: number; rate: string; rateSource: string; rateAsOf: string;
};
export type PendingRow = ParsedLine & { order: number; originalAmount: string; originalCurrency: Currency };
export type PricedBatch = { converted: ConvertedRow[]; pending: PendingRow[] };

// Fetches each foreign currency once (outside any DB transaction) and converts line by line.
export async function priceFxExpenses(lines: ParsedLine[], provider: FxRateProvider, now: Date): Promise<PricedBatch> {
  const foreign = [...new Set(lines.map((l) => l.currency).filter((c) => c !== "TWD"))];
  const quotes = new Map<Currency, RateQuote | undefined>();
  await Promise.all(foreign.map(async (c) => quotes.set(c, await safeQuote(provider, c, now))));
  const out: PricedBatch = { converted: [], pending: [] };
  lines.forEach((line, order) => {
    const result = convert(line, quotes.get(line.currency), now);
    if (result.status === "converted") {
      out.converted.push({ ...line, order, twdCents: result.twdCents, rate: result.rate, rateSource: result.rateSource, rateAsOf: result.rateAsOf });
    } else {
      out.pending.push({ ...line, order, originalAmount: line.amount, originalCurrency: line.currency });
    }
  });
  return out;
}

const twd = (cents: number) => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amountText = (amount: string) => {
  const [w, f] = amount.split(".");
  return Number(w).toLocaleString("en-US") + (f ? "." + f : "");
};

export function formatFxRecorded(batch: PricedBatch): string {
  const rows = [
    ...batch.converted.map((r) => ({
      order: r.order,
      text: r.currency === "TWD"
        ? `${r.item} NT$${twd(r.twdCents)}`
        : `${r.item} ${amountText(r.amount)} ${r.currency} ≈ NT$${twd(r.twdCents)}（1 台幣 = ${r.rate} ${r.currency}，${r.rateSource}，${r.rateAsOf.slice(0, 10)}）`
    })),
    ...batch.pending.map((p) => ({ order: p.order, text: `${p.item} ${amountText(p.originalAmount)} ${p.originalCurrency}：待換算` }))
  ].sort((a, b) => a.order - b.order);
  const total = batch.converted.reduce((n, r) => n + r.twdCents, 0);
  const lines = [`已記帳 ${rows.length} 筆：`, ...rows.map((r) => `・${r.text}`), `台幣小計 NT$${twd(total)}`];
  if (batch.pending.length) lines.push(`待換算 ${batch.pending.length} 筆，不計入台幣總額；有匯率後可補換算。`);
  return lines.join("\n");
}
