import { db } from "@/db";
import { retrievalItems } from "@/db/schema";

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Idempotently register an entity for retrieval scheduling. */
export async function ensureRetrievalItem(
  userId: number,
  itemType: "chunk" | "vocab" | "grammar" | "error" | "sentence_pattern" | "spoken_pattern",
  itemId: number,
): Promise<void> {
  await db
    .insert(retrievalItems)
    .values({ userId, itemType, itemId })
    .onConflictDoNothing();
}
