import { randomUUID } from "node:crypto";
import type { ReviewMode } from "@/lib/types";

const TTL_MS = 24 * 86_400_000;

interface ServedEntry {
  userId: number;
  retrievalItemId: number;
  mode: ReviewMode;
  expiresAt: number;
  canRetryProduction: boolean;
}

declare global {
  var __ieltsReviewAttempts: Map<string, ServedEntry> | undefined;
}

const ledger = (globalThis.__ieltsReviewAttempts ??= new Map());

export function recordServedReview(
  userId: number, retrievalItemId: number, mode: ReviewMode, canRetryProduction = false,
): string {
  const now = Date.now();
  if (ledger.size > 500) {
    for (const [id, entry] of ledger) if (entry.expiresAt <= now) ledger.delete(id);
  }
  const id = randomUUID();
  ledger.set(id, { userId, retrievalItemId, mode, expiresAt: now + TTL_MS, canRetryProduction });
  return id;
}

export function peekServedReview(id: string): ServedEntry | undefined {
  const entry = ledger.get(id);
  if (entry && entry.expiresAt <= Date.now()) {
    ledger.delete(id);
    return undefined;
  }
  return entry;
}

export function consumeServedReview(id: string): void {
  ledger.delete(id);
}
