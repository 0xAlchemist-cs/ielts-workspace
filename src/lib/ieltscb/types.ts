
export interface IeltscbEnvelope {
  e?: string | null;
  m?: string | null;
  data?: IeltscbReportData | null;
}

export interface IeltscbReportData {
  e?: string | null;
  m?: string | null;
  bread_crumbs?: string | null;
  crumbs_text?: string | null;
  id?: string | null;
  synonym?: { title?: string | null; list?: IeltscbSynonymRow[] | null } | null;
  synonym_expand?: unknown;
  content_title?: string | null;
  guide?: { title?: string | null; analysis?: string | null } | null;
  core_words?: { title?: string | null; list?: IeltscbCoreWordRow[] | null } | null;
  content?: { title?: string | null; list?: IeltscbContentRow[] | null } | null;
  analysis?: { title?: string | null; list?: IeltscbAnalysisRow[] | null } | null;
  question_list?: { title?: string | null; list?: IeltscbQuestionGroupRow[] | null } | null;
  answer?: IeltscbAnswerCard | null;
  re_test?: unknown;
  ai_note?: unknown;
}

export interface IeltscbSynonymRow {
  question_num?: string | null;
  question_word?: string | null;
  primeval?: string | null;
  status?: string | null;
  url?: string | null;
  id?: string | null;
}

export interface IeltscbCoreWordRow {
  text?: string | null;
  note?: string | null;
  url?: string | null;
}

export interface IeltscbContentRow {
  id?: string | number | null;
  en?: string | null;
  zh?: string | null;
}

/** Official per-question explanation (top-level analysis.list, joined by `sort`). */
export interface IeltscbAnalysisRow {
  id?: string | null;
  title?: string | null;
  question?: string | null;
  question_prefix?: string | null;
  answer?: string | null;
  guide?: string | null;
  guide_prefix?: string | null;
  en?: string | null;
  en_prefix?: string | null;
  zh?: string | null;
  zh_prefix?: string | null;
  stem?: string | null;
  stem_prefix?: string | null;
  related?: string | null;
  related_prefix?: string | null;
  sort?: string | null;
  type?: string | null;
  analysis_key?: number | null;
}

export interface IeltscbQuestionGroupRow {
  style?: string | null;
  number?: string | null;
  guide?: string | null;
  img?: string | null;
  question?: string | null;
  options?: { title?: string | null; list?: { prefix?: string | null; answer?: string | null }[] | null } | null;
  answer?: { sid?: string | null; answer?: string | null; img?: string | null }[] | null;
  analysis?: unknown[] | null;
  type?: string | null;
  real_type?: string | null;
  question_type?: string | null;
  list?: {
    id?: string | null;
    number?: string | null;
    question?: string | null;
    answer?: string | null;
    analysis?: unknown[] | null;
    analysis_key?: number | null;
    select_answer?: string | null;
  }[] | null;
}

export interface IeltscbAnswerCard {
  title?: string | null;
  duration?: string | null;
  right_num?: string | null;
  right_num_all?: number | null;
  avg_right?: number | null;
  list?: {
    text?: string | null;
    isright?: number | string | null;
    question_id?: string | null;
    chapter_id?: string | null;
    option_names?: string | null;
    real_type?: string | null;
    question_type?: string | null;
    sort?: string | null;
    section_id?: string | null;
    analysis_key?: number | null;
  }[] | null;
}


export type CanonicalQuestionType =
  | "matching_information"
  | "matching_classification"
  | "matching_headings"
  | "multiple_choice"
  | "sentence_completion"
  | "summary_completion"
  | "note_completion"
  | "table_completion"
  | "flow_chart_completion"
  | "diagram_label"
  | "short_answer"
  | "unknown";

export interface CanonicalEvidence {
  questionNumber: number;
  paragraphLabel: string;
  sentenceId: string | null;
  text: string;
}

export interface CanonicalExplanation {
  questionNumber: number;
  answer: string | null;
  officialGuide: string | null;
  evidenceEn: string | null;
  evidenceZh: string | null;
  officialReasoning: string | null;
  officialParaphrase: string | null;
  raw: IeltscbAnalysisRow;
}

export interface CanonicalQuestion {
  number: number;
  type: CanonicalQuestionType;
  questionText: string;
  options: string[];
  correctAnswer: string;
  acceptedAnswers: string[];
  userAnswer: string | null;
  isCorrect: boolean | null;
  evidence: CanonicalEvidence[];
  explanation: CanonicalExplanation | null;
  paraphrases: { questionWord: string; passageWords: string }[];
  rawMeta: { style?: string | null; realType?: string | null; questionType?: string | null; type?: string | null };
}

export interface CanonicalQuestionGroup {
  number: string;
  type: CanonicalQuestionType;
  instruction: string;
  options: string[];
  questions: CanonicalQuestion[];
  imageUrl: string | null;
  imageType: string | null;
  imageSource: "ieltscb_group_img" | "none";
  rawMeta: { style?: string | null; realType?: string | null; questionType?: string | null; type?: string | null };
}

/* ── V14.1 §2: structured import diagnostics — one line per pipeline stage,
 *    no credentials ever (the client sends none by design). ─────────────── */

export type DiagnosticStatus = "success" | "warning" | "error";

export interface ImportDiagnostic {
  stage: "fetch" | "api" | "passage" | "questions" | "answers" | "analysis" | "evidence" | "synonym" | "images";
  status: DiagnosticStatus;
  detail: string;
}

export interface ImportDiagnostics {
  parserVersion: string;
  responseHash: string | null;
  /** fetch + adapt wall time, ms */
  importDurationMs: number | null;
  stages: ImportDiagnostic[];
}

export interface CanonicalParagraph {
  label: string | null;
  text: string;
  translation: string | null;
  rawHtml: string;
}

export interface CanonicalPassage {
  title: string;
  subtitle: string | null;
  paragraphs: CanonicalParagraph[];
}

export interface CanonicalSynonym {
  questionNumber: number | null;
  questionWord: string;
  passageWords: string;
}

export interface CanonicalCoreWord {
  text: string;
  note: string | null;
}

export type IeltscbWarning =
  | { code: "ANSWER_CONFLICT"; questionNumber: number; questionListAnswer: string; cardAnswer: string }
  | { code: "MISSING_PASSAGE" }
  | { code: "MISSING_QUESTIONS" }
  | { code: "MISSING_ANSWERS"; questionNumber: number }
  | { code: "MISSING_EXPLANATION"; questionNumber: number }
  | { code: "GRADING_MISMATCH"; questionNumber: number; siteIsRight: boolean; localIsRight: boolean }
  | { code: "UNPARSED_EVIDENCE"; questionNumber: number }
  | { code: "UNKNOWN_QUESTION_TYPE"; questionNumber: number };

export interface CanonicalReadingTest {
  source: "ieltscb";
  sourceUrl: string;
  externalKey: { paperId: number; classify: number; chaptersId: number; pType: number; tid: number };
  title: string;
  breadcrumb: string | null;
  passage: CanonicalPassage;
  passages: CanonicalPassage[];
  questionGroups: CanonicalQuestionGroup[];
  questions: CanonicalQuestion[];
  synonyms: CanonicalSynonym[];
  coreWords: CanonicalCoreWord[];
  officialGuide: string | null;
  summary: {
    totalQuestions: number;
    correctCount: number | null;
    rightNumText: string | null;
    durationSeconds: number | null;
  };
  warnings: IeltscbWarning[];
}

export interface IeltscbImportPreview extends CanonicalReadingTest {
  existing: {
    taskId: number;
    importRowId: number;
    importedAt: number;
    sameReport: boolean;
    attemptId: number | null;
  } | null;
  parserVersion: string;
  diagnostics: ImportDiagnostics;
}

export const IELTSCB_PARSER_VERSION = "1.0.0";
