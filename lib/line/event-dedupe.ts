// Idempotent handling of LINE webhook redeliveries. The store is injected; the
// Prisma-backed store (table "LineEventReceipt") is wired once the migration is
// verified on an isolated database.

export type LineEventLike = { webhookEventId?: string; message?: { id?: string } };

export function lineEventKey(event: LineEventLike, channelId: string): string | null {
  if (event.webhookEventId) return `evt:${event.webhookEventId}`;
  if (event.message?.id) return `msg:${channelId}:${event.message.id}`;
  return null;
}

export interface EventReceiptStore {
  find(key: string): Promise<{ result: unknown } | null>;
  // Inserts once; resolves false when another delivery already stored a result.
  save(key: string, result: unknown): Promise<boolean>;
}

export async function runOnce<T extends Record<string, unknown>>(
  store: EventReceiptStore,
  key: string | null,
  work: () => Promise<T>
): Promise<T & { replayed: boolean }> {
  if (!key) return { ...(await work()), replayed: false };
  const seen = await store.find(key);
  if (seen) return { ...(seen.result as T), replayed: true };
  const result = await work();
  if (await store.save(key, result)) return { ...result, replayed: false };
  const winner = await store.find(key);
  return { ...((winner?.result ?? result) as T), replayed: true };
}
