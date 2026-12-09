"use server";


import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/server/current-user";
import {
  addError,
  saveCorpusChunk,
  saveCustomChunk,
  saveUserSentence,
  saveVocabulary,
  toggleErrorStatus,
} from "@/server/services/bank";
import type { ErrorCategory } from "@/lib/types";


export async function saveCorpusChunkAction(chunkId: number): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await saveCorpusChunk(cu.user.id, chunkId);
  revalidatePath("/chunks");
  revalidatePath("/");
}

export async function saveCustomChunkAction(input: {
  text: string;
  pattern?: string;
  meaningEn?: string;
  meaningZh?: string;
  examples?: string[];
  sourceContentId?: number | null;
}): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await saveCustomChunk(cu.user.id, input);
  revalidatePath("/chunks");
}

export async function saveVocabAction(word: string, context?: string): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await saveVocabulary(cu.user.id, word, context);
}

export async function saveSentenceAction(
  refType: "chunk" | "vocab" | "grammar",
  refId: number,
  text: string,
): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await saveUserSentence(cu.user.id, refType, refId, text);
}

export async function addErrorAction(input: {
  category: ErrorCategory;
  wrongForm: string;
  correctForm: string;
  explanation?: string;
}): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await addError(cu.user.id, { ...input, source: "manual" });
  revalidatePath("/errors");
}

export async function toggleErrorAction(errorId: number): Promise<void> {
  const cu = await getCurrentUser();
  if (!cu) return;
  await toggleErrorStatus(cu.user.id, errorId);
  revalidatePath("/errors");
}
