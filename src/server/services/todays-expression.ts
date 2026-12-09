import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { vocabularies as vocabT } from "@/db/schema";
import { generateReviewQueue, type ReviewQueueEntry } from "./retention";
import type { LearnerRef } from "./learner";


export interface TodaysExpression {
  title: string;
  meaningEn: string;
  meaningZh: string;
  example: string | null;
  audioUrl: string | null;
  category: ReviewQueueEntry["category"];
}

export async function getTodaysExpression(ref: LearnerRef): Promise<TodaysExpression | null> {
  const queue = await generateReviewQueue(ref, 6);
  const top = queue.find((q) => q.itemType === "chunk" || q.itemType === "vocab");
  if (!top) return null;

  let audioUrl: string | null = null;
  if (top.itemType === "vocab") {
    const rows = await db
      .select({ audioUrl: vocabT.audioUrl })
      .from(vocabT)
      .where(eq(vocabT.headword, top.display.title))
      .orderBy(desc(sql`${vocabT.audioUrl} is not null`))
      .limit(1);
    audioUrl = rows[0]?.audioUrl ?? null;
  }

  return {
    title: top.display.title,
    meaningEn: top.display.meaningEn ?? "",
    meaningZh: top.teach?.meaningZh ?? "",
    example: top.teach?.examples?.[0] ?? null,
    audioUrl,
    category: top.category,
  };
}
