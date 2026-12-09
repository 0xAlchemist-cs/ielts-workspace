
import type { z } from "zod";
import { BASE_PROMPT } from "./prompts/base";
import { examPromptProfile } from "./prompts";
import { cefrPrompt } from "./prompts/cefr";
import {
  wordSchema, sentenceSchema, speakingSchema,
  writingSchema, paraphraseSchema, tutorSchema, drillSchema,
  contentLevelSchema, cetWritingFeedbackSchema,
  WORD_PROMPT, SENTENCE_PROMPT, SPEAKING_PROMPT,
  WRITING_PROMPT, PARAPHRASE_PROMPT, TUTOR_PROMPT, DRILL_PROMPT,
} from "./tasks";
import { IELTS_CONTENT_LEVEL_PROMPT } from "./prompts/ielts-content-level";
import { CET_WRITING_FEEDBACK_PROMPT } from "./prompts/cet-writing-feedback";
import type { ExamProfile } from "@/lib/exam-profiles";


export interface PromptDescriptor<S extends z.ZodTypeAny = z.ZodTypeAny> {
  promptId: string;
  version: string;
  systemPrompt: string;
  responseSchema: S;
  examScope: "ielts" | "cet" | null;
  usesCefr: boolean;
}

type TaskKey =
  | "word" | "sentence" | "speaking" | "writing"
  | "paraphrase" | "tutor" | "drills"
  | "classifyContentLevel" | "cetWritingFeedback";


export const PROMPT_REGISTRY: Record<TaskKey, PromptDescriptor> = {
  word: {
    promptId: "word-analysis", version: "v1",
    systemPrompt: WORD_PROMPT, responseSchema: wordSchema,
    examScope: null, usesCefr: true,
  },
  sentence: {
    promptId: "sentence-analysis", version: "v1",
    systemPrompt: SENTENCE_PROMPT, responseSchema: sentenceSchema,
    examScope: null, usesCefr: true,
  },
  speaking: {
    promptId: "ielts-speaking-feedback", version: "v1",
    systemPrompt: SPEAKING_PROMPT, responseSchema: speakingSchema,
    examScope: "ielts", usesCefr: true,
  },
  writing: {
    promptId: "ielts-writing-evaluation", version: "v1",
    systemPrompt: WRITING_PROMPT, responseSchema: writingSchema,
    examScope: "ielts", usesCefr: true,
  },
  paraphrase: {
    promptId: "paraphrase-evaluation", version: "v1",
    systemPrompt: PARAPHRASE_PROMPT, responseSchema: paraphraseSchema,
    examScope: null, usesCefr: true,
  },
  tutor: {
    promptId: "ai-tutor", version: "v1",
    systemPrompt: TUTOR_PROMPT, responseSchema: tutorSchema,
    examScope: null, usesCefr: true,
  },
  drills: {
    promptId: "parallel-drills", version: "v1",
    systemPrompt: DRILL_PROMPT, responseSchema: drillSchema,
    examScope: null, usesCefr: false,
  },
  classifyContentLevel: {
    promptId: "content-level-classifier", version: "v1",
    systemPrompt: IELTS_CONTENT_LEVEL_PROMPT, responseSchema: contentLevelSchema,
    examScope: "ielts", usesCefr: false, // classification must never bend to learner level
  },
  cetWritingFeedback: {
    promptId: "cet-writing-feedback", version: "v1",
    systemPrompt: CET_WRITING_FEEDBACK_PROMPT, responseSchema: cetWritingFeedbackSchema,
    examScope: "cet", usesCefr: false,
  },
};


export interface ResolvePromptInput {
  task: TaskKey;
  exam: ExamProfile;
  cefr?: string | null;
}

export interface ResolvedPrompt {
  promptId: string;
  version: string;
  systemPrompt: string;
  responseSchema: z.ZodTypeAny;
}

export function resolvePrompt(input: ResolvePromptInput): ResolvedPrompt {
  const descriptor = PROMPT_REGISTRY[input.task];

  // exam-scope check: a CET-scoped task must never run under IELTS and vice versa
  if (descriptor.examScope === "ielts" && input.exam !== "ielts") {
    throw new Error(`Task ${input.task} is IELTS-only (active exam: ${input.exam})`);
  }
  if (descriptor.examScope === "cet" && input.exam === "ielts") {
    throw new Error(`Task ${input.task} is CET-only (active exam: ${input.exam})`);
  }

  let prompt = descriptor.systemPrompt;

  const examSpecific = descriptor.examScope !== null;
  if (!examSpecific) {
    prompt += `\n\n---\n${examPromptProfile(input.exam)}`;
  }

  if (descriptor.usesCefr && input.exam === "ielts" && input.cefr) {
    const cefrBlock = cefrPrompt(input.cefr);
    if (cefrBlock) prompt += `\n\n---\n${cefrBlock}`;
  }

  prompt += `\n\n---\n${BASE_PROMPT}`;

  return {
    promptId: descriptor.promptId,
    version: descriptor.version,
    systemPrompt: prompt,
    responseSchema: descriptor.responseSchema,
  };
}
