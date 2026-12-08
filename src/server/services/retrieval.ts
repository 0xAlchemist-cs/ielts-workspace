import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { chunks, reviewHistory, retrievalItems } from "@/db/schema";

const DAY = 86_400_000;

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

export async function retrievalStats(userId: number): Promise<{
  totalItems: number;
  accuracy30d: number | null;
  averageStrength: number;
  dueNow: number;
}> {
  const [totalRow] = await db
    .select({ c: sql<number>`count(*)` })
    .from(retrievalItems)
    .where(eq(retrievalItems.userId, userId));
  const [histRow] = await db
    .select({
      total: sql<number>`count(*)`,
      correct: sql<number>`sum(case when ${reviewHistory.correct} = 1 then 1 else 0 end)`,
    })
    .from(reviewHistory)
    .where(
      and(eq(reviewHistory.userId, userId), sql`${reviewHistory.createdAt} > ${Date.now() - 30 * DAY}`),
    );
  const [strengthRow] = await db
    .select({
      avg: sql<number>`avg(case when ${retrievalItems.itemType} = 'chunk' then ${chunks.retrievalStrength} else null end)`,
    })
    .from(retrievalItems)
    .leftJoin(chunks, and(eq(retrievalItems.itemType, "chunk"), eq(retrievalItems.itemId, chunks.id)))
    .where(eq(retrievalItems.userId, userId));
  const [dueRow] = await db
    .select({ c: sql<number>`count(*)` })
    .from(retrievalItems)
    .where(and(eq(retrievalItems.userId, userId), lte(retrievalItems.dueAt, Date.now())));

  const histTotal = histRow?.total ?? 0;
  const histCorrect = histRow?.correct ?? 0;
  return {
    totalItems: totalRow?.c ?? 0,
    accuracy30d: histTotal ? Math.round((histCorrect / histTotal) * 100) : null,
    averageStrength: strengthRow?.avg ? Math.round(strengthRow.avg) : 0,
    dueNow: dueRow?.c ?? 0,
  };
}

/** Items whose chunk ids are in the given list (for mission retrieval step). */
export async function retrievalIdsForChunks(
  userId: number,
  chunkIds: number[],
): Promise<number[]> {
  if (!chunkIds.length) return [];
  const rows = await db
    .select({ id: retrievalItems.id })
    .from(retrievalItems)
    .where(
      and(eq(retrievalItems.userId, userId), eq(retrievalItems.itemType, "chunk"), inArray(retrievalItems.itemId, chunkIds)),
    );
  return rows.map((r) => r.id);
}
