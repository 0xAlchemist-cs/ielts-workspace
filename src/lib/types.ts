
export type CEFR = "A2" | "B1" | "B2" | "C1";
export type ContentType = "reading" | "listening";
export type VocabStatus = "passive" | "active";
export type ErrorCategory =
  | "grammar"
  | "vocabulary"
  | "collocation"
  | "preposition"
  | "article"
  | "tense"
  | "word_choice"
  | "sentence_structure"
  | "naturalness"
  | "pronunciation"
  | "spelling"
  | "chinese_english"
  | "listening_recognition"
  | "ielts_specific";
export type ErrorStatus = "active" | "improving" | "stable" | "resolved";
export type RetrievalItemType = "chunk" | "vocab" | "grammar" | "error" | "sentence_pattern" | "spoken_pattern";
export const REVIEW_MODES = ["recognition", "cued_recall", "production", "cloze", "context_transfer", "audio_retrieval", "retention_check"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export type StepStatus = "pending" | "done" | "skipped";

/** The seven learning states — every LanguageItem walks this ladder.
 *  Seeing ≠ learning; each state is earned by the learner producing evidence. */
export const LEARNING_STATES = [
  "exposure",
  "understanding",
  "recognition",
  "retrieval",
  "usage",
  "transfer",
  "retention",
] as const;
export type LearningState = (typeof LEARNING_STATES)[number];

export type ModuleContext = "reading" | "listening" | "speaking" | "writing" | "review" | "ielts";

export interface ItemLearningState {
  state: LearningState;
  achievedAt: Partial<Record<LearningState, number>>;
  contexts: ModuleContext[];
  productionHits: number;
  productionMisses: number;
  contextualHits: number;
  contextualMisses: number;
  lastProductionAt?: number;
  lastContextualAt?: number;
}

export interface SpeechPhenomenon {
  type: "linking" | "weak_form" | "reduction" | "elision" | "assimilation";
  span: string;
  spoken: string;
  note: string;
}


export interface MissionReadingStep {
  contentId: number;
  title: string;
  minutes: number;
  status: StepStatus;
  strength?: { en: string | null; zh: string | null };
  why?: { en: string; zh: string };
}
export interface MissionListeningStep {
  contentId: number;
  title: string;
  minutes: number;
  status: StepStatus;
  strength?: { en: string | null; zh: string | null };
  why?: { en: string; zh: string };
}
export interface MissionNoticeStep {
  contentId: number;
  chunkIds: number[];
  savedCount: number;
  status: StepStatus;
}
export interface MissionDeepStep {
  chunkIds: number[];
  status: StepStatus;
}
export interface MissionRetrievalStep {
  itemIds: number[];
  doneCount: number;
  status: StepStatus;
}
export interface MissionSpeakingStep {
  prompt: string;
  requiredChunkIds: number[];
  rounds: number;
  status: StepStatus;
}
export interface MissionTransferStep {
  cueCard: string;
  part3: string[];
  status: StepStatus;
}

export interface LearningSnapshot {
  measured?: true;
  date: string;
  overall: number | null;
  reading: number | null;
  listening: number | null;
  speaking: number | null;
  writing: number | null;
  retrievalAccuracy: number | null;
  transferRate: number | null;
  activeChunks: number;
  activeVocab: number;
  recurringErrors: number;
  studyMinutes: number;
  meaningfulEvents: number;
  estimatedIelts: number | null;
  bottleneck: string | null;
}

export interface SkillTrend {
  key: string;
  label: string;
  current: number;
  trend7: number | null;
  trend30: number | null;
  direction: "improving" | "plateau" | "declining" | "insufficient-data";
  attribution: string[];
}

export type IeltsSkill = "listening" | "reading" | "speaking" | "writing";
export type IeltsMode = "learning" | "exam";
export type IeltsTaskType =
  | "listening_section" | "reading_passage"
  | "speaking_part1" | "speaking_part2" | "speaking_part3"
  | "writing_task1" | "writing_task2";

export interface IeltsTask {
  id: number;
  taskType: IeltsTaskType;
  skill: IeltsSkill;
  difficulty: number;
  topic: string;
  prompt: string;
  content?: string;
  questions?: { question: string; options?: string[]; answer: string; subSkill: string }[];
  targetChunkIds: number[];
  estimatedBand: number;
  timeLimitMinutes: number;
  source: string;
}

export interface MissionRationale {
  headline: string;
  factors: { name: string; weight: number; rawScore: number; weightedScore: number; detail: string }[];
  primaryFocus: { skill: string; subSkill: string; score: number | null };
  diversityNote?: string;
  urgentItems: string[];
  planWhy?: {
    evidenceBased?: true; mode: string; en: string; zh: string };
}

export interface MissionPlan {
  lite?: boolean;
  length?: "quick" | "standard" | "deep";
  rationale?: MissionRationale;
  reading: MissionReadingStep;
  listening: MissionListeningStep;
  notice: MissionNoticeStep;
  deep: MissionDeepStep;
  retrieval: MissionRetrievalStep;
  speaking: MissionSpeakingStep;
  transfer: MissionTransferStep;
}

export interface MissionCounters {
  exposure: number;
  understood: number;
  retrieved: number;
  used: number;
  retained: number;
}


export interface WordAnalysis {
  word: string;
  contextualMeaning: string;
  grammar: string;
  registerNote: string;
  simpleDefinition: string;
  example: string;
  collocations: string[];
  meaningZh: string;
  cefr: string;
  isMock: boolean;
}

export interface SentenceAnalysis {
  sentence: string;
  meaning: string;
  meaningZh: string;
  structure: string;
  whyThisExpression: string;
  nativeLogic: string;
  alternatives: { expression: string; note: string }[];
  differences: string;
  collocations: string[];
  transfer: { daily: string; speaking: string; writing: string };
  detectedChunks: string[];
  isMock: boolean;
}

export interface RetrievalGrade {
  quality: 0 | 3 | 5;
  correct: boolean;
  verdict: string;
  targetAnswer: string;
  missingPieces: string[];
  isMock: boolean;
}

export interface IeltsSubScores {
  fluency?: number;
  coherence?: number;
  lexical?: number;
  grammar?: number;
  pronunciation?: number;
  taskResponse?: number;
}

export interface SpeakingFeedback {
  ielts: IeltsSubScores;
  overallEstimate: number;
  corrections: {
    priority: "P1" | "P2" | "P3" | "P4" | "P5";
    original: string;
    improved: string;
    explanation: string;
    kind?: "error" | "ambiguity" | "register" | "style";
  }[];
  chunksUsed: { text: string; used: boolean }[];
  acquisitions: {
    newExpressionsUsed: string[];
    failedRetrievals: string[];
    overusedWords: string[];
    chineseStyleEnglish: string[];
    paraphraseOpportunities: string[];
  };
  followUp: string;
  summary: string;
  isMock: boolean;
}

export interface RewriteTask {
  id: number;
  original: string;
  problem: string;
  fix: string;
  explanation: string;
  hint: string;
  kind?: "error" | "ambiguity" | "register" | "style";
  userRewrite?: string;
  betterVersion?: string; // revealed only after user attempts
}

export interface DrillInput {
  wrongForm: string;
  correctForm: string;
  category: string;
  explanation?: string;
}

export interface DrillItem {
  context: string;
  answer: string;
  scene: string;
}

export interface DrillSet {
  items: DrillItem[];
  isMock: boolean;
}

export interface LanguageAcquisitionReport {
  activeItemsUsed: { text: string; itemId: number; wasTargeted: boolean }[];
  successfulRetrievals: string[];
  failedRetrievals: string[];
  newErrors: string[];
  reusedExpressions: string[];
  transferSuccess: number;
  sentenceVariety: number;
  paraphrasingScore: number;
}

export interface WritingFeedback {
  ielts: IeltsSubScores;
  overallEstimate: number;
  comparisons: { original: string; better: string; why: string }[];
  repeatedMistakes: string[];
  abilityDiagnosis: string[];
  summary: string;
  isMock: boolean;
  rewriteTasks: RewriteTask[];
  acquisition: LanguageAcquisitionReport;
  usedChunkIds: number[];
  usedChunkTexts: string[];
}

export interface ParaphraseFeedback {
  variation: number;
  naturalness: number;
  ieltsRelevance: number;
  analysis: string;
  modelParaphrases: string[];
  isMock: boolean;
}

export interface TutorReply {
  reply: string;
  isMock: boolean;
}
