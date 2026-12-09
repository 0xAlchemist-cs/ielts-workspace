import type {
  DrillSet,
  ParaphraseFeedback,
  SentenceAnalysis,
  SpeakingFeedback,
  TutorReply,
  WordAnalysis,
  WritingFeedback,
} from "@/lib/types";
import type { DrillInput } from "@/lib/types";

export interface WordInput {
  word: string;
  sentenceContext?: string;
}

export interface MatchedChunkHint {
  text: string;
  pattern: string;
  meaningEn: string;
  meaningZh: string;
  examples: string[];
  register?: string;
}

export interface SentenceInput {
  sentence: string;
  matchedChunks: MatchedChunkHint[];
}

export interface SpeakingInput {
  prompt: string;
  transcript: string;
  targetChunks: string[];
  recentErrors: { wrong: string; correct: string }[];
}

export interface WritingInput {
  prompt: string;
  text: string;
  targetChunks?: string[];
}

export interface ParaphraseInput {
  source: string;
  userParaphrase: string;
  models?: string[];
}

export interface TutorInput {
  history: { role: "user" | "assistant"; text: string }[];
  goal?: string;
}

export interface ContentLevelInput {
  title: string;
  content: string;
  resourceType: string;
  currentUserLevel?: string;
}

export interface ContentLevelResult {
  level: "A2" | "B1" | "B2" | "C1";
  confidence: number;
  summary: string;
  isMock: boolean;
}

export interface CetWritingFeedback {
  strengths: string[];
  problems: string[];
  suggestions: string[];
  revisionTargets: string[];
  isMock: boolean;
}

export interface AIProvider {
  readonly name: string;
  readonly isMock: boolean;
  word(input: WordInput): Promise<WordAnalysis>;
  sentence(input: SentenceInput): Promise<SentenceAnalysis>;
  speaking(input: SpeakingInput): Promise<SpeakingFeedback>;
  writing(input: WritingInput): Promise<WritingFeedback>;
  paraphrase(input: ParaphraseInput): Promise<ParaphraseFeedback>;
  tutor(input: TutorInput): Promise<TutorReply>;
  classifyContentLevel(input: ContentLevelInput): Promise<ContentLevelResult>;
  cetWritingFeedback(input: { exam: "cet4" | "cet6"; section: string; prompt: string; answer: string }): Promise<CetWritingFeedback>;
  drills(input: DrillInput): Promise<DrillSet>;
}
