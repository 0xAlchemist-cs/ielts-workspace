"use server";


import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { writingAttempts, speakingAttempts } from "@/db/schema";
import { getCurrentUser } from "@/server/current-user";
import { recordEvent } from "@/server/services/progress";


export async function saveWritingAction(input: {
  taskType: string;
  prompt: string;
  text: string;
  feedback: unknown;
  ieltsScores: unknown;
  usedChunkIds?: number[];
}): Promise<number> {
  const cu = await getCurrentUser();
  if (!cu) return 0;
  const [row] = await db
    .insert(writingAttempts)
    .values({
      userId: cu.user.id,
      taskType: input.taskType,
      prompt: input.prompt,
      text: input.text,
      feedback: input.feedback as object,
      ieltsScores: input.ieltsScores as object,
      usedChunkIds: input.usedChunkIds ?? [],
    })
    .returning({ id: writingAttempts.id });
  const usedCount = input.usedChunkIds?.length ?? 0;
  if (usedCount > 0) await recordEvent(cu.user.id, "used", usedCount);
  revalidatePath("/ielts");
  return row.id;
}

export async function saveWritingRevisionAction(attemptId: number, revision: string): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await db
    .update(writingAttempts)
    .set({ revisionText: revision })
    .where(and(eq(writingAttempts.id, attemptId), eq(writingAttempts.userId, cu.user.id)));
  revalidatePath("/writing");
}

export async function saveSpeakingAction(input: {
  prompt: string;
  transcript: string;
  feedback: unknown;
  ieltsScores: unknown;
  usedChunkIds: number[];
  round: number;
  followUp: string | null;
  missionSpeaking?: boolean;
}): Promise<number> {
  const cu = await getCurrentUser();
  if (!cu) return 0;
  const [row] = await db
    .insert(speakingAttempts)
    .values({
      userId: cu.user.id,
      prompt: input.prompt,
      transcript: input.transcript,
      feedback: input.feedback as object,
      ieltsScores: input.ieltsScores as object,
      usedChunkIds: input.usedChunkIds,
      round: input.round,
      followUp: input.followUp,
    })
    .returning({ id: speakingAttempts.id });
  const usedCount = input.usedChunkIds.length;
  if (usedCount > 0) await recordEvent(cu.user.id, "used", usedCount);
  revalidatePath("/speaking");
  revalidatePath("/ielts");
  return row.id;
}
