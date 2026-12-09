import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { learningProfiles, listeningMisses, shadowAttempts, vocabularies } from "@/db/schema";
import { logChunkEvent } from "@/server/services/events";
import type { MissCategory } from "@/lib/listening-labels";

export type { MissCategory };

export async function saveMiss(input: {
  userId: number;
  contentId: number;
  clipId?: number | null;
  missed: string;
  category: MissCategory;
}): Promise<{ knownButNotRecognized: boolean }> {
  await db.insert(listeningMisses).values({
    userId: input.userId,
    contentId: input.contentId,
    clipId: input.clipId ?? null,
    missed: input.missed.trim().slice(0, 200),
    category: input.category,
  });

  if (input.category === "known_not_recognized") {
    const word = input.missed.toLowerCase().replace(/[^a-z'-]/g, "").split(/\s+/)[0];
    if (word.length >= 2) {
      const existing = await db
        .select()
        .from(vocabularies)
        .where(and(eq(vocabularies.userId, input.userId), eq(vocabularies.headword, word)))
        .limit(1);
      if (existing.length) {
        await db
          .update(vocabularies)
          .set({ listeningStrength: Math.max(0, Math.min(20, existing[0].listeningStrength)) })
          .where(eq(vocabularies.id, existing[0].id));
        return { knownButNotRecognized: true };
      } else {
        await db.insert(vocabularies).values({
          userId: input.userId,
          headword: word,
          status: "passive",
          listeningStrength: 10,
          meaningEn: "(known by you — hearing it is the weak side)",
        });
        return { knownButNotRecognized: true };
      }
    }
  }
  return { knownButNotRecognized: false };
}

export async function getListeningProfile(userId: number): Promise<Record<string, string>> {
  const [profile] = await db
    .select({ listeningProfile: learningProfiles.listeningProfile })
    .from(learningProfiles)
    .where(eq(learningProfiles.userId, userId))
    .limit(1);
  return (profile?.listeningProfile ?? {}) as Record<string, string>;
}

export async function saveShadowAttempt(input: {
  userId: number;
  contentId: number;
  clipId: number;
  clipText: string;
  analysis: Record<string, string>;
  chunkId?: number | null;
}): Promise<void> {
  await db.insert(shadowAttempts).values({
    userId: input.userId,
    contentId: input.contentId,
    clipId: input.clipId,
    clipText: input.clipText.slice(0, 400),
    analysis: input.analysis,
  });
  if (input.chunkId) {
    await logChunkEvent(input.userId, input.chunkId, "listen_shadow", input.clipText.slice(0, 200));
  }
}
