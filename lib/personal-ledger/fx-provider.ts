// Replaceable exchange-rate source for personal (1:1 chat) ledgers.
// This batch ships only an in-memory stub: no network, no API key.
// A real provider (e.g. ExchangeRate-API, pending owner approval) implements the same interface.
import { usableQuote, type Currency, type RateQuote } from "./fx.ts";

export interface FxRateProvider {
  readonly name: string;
  // 1 TWD = perTwd units of `currency`. Resolve undefined when the provider has no quote.
  getQuote(currency: Currency, now: Date): Promise<RateQuote | undefined>;
}

// Fixed table for tests and local development, e.g. { KRW: "40", JPY: "4.5" }.
export function createStubFxProvider(perTwd: Partial<Record<Currency, string>>, asOf: string): FxRateProvider {
  return {
    name: "stub",
    async getQuote(currency) {
      const rate = perTwd[currency];
      return rate ? { base: "TWD", currency, perTwd: rate, source: "stub", asOf } : undefined;
    }
  };
}

// Never throws: provider errors, wrong currency, stale or invalid quotes all become "no quote" (→ 待換算).
export async function safeQuote(provider: FxRateProvider, currency: Currency, now: Date): Promise<RateQuote | undefined> {
  try {
    const quote = await provider.getQuote(currency, now);
    if (!quote || quote.currency !== currency || quote.base !== "TWD") return undefined;
    return usableQuote(quote, now) ? quote : undefined;
  } catch {
    return undefined;
  }
}
