/* ── IELTSCB adapter — deterministic raw JSON → CanonicalReadingTest.
 *    No AI, no OCR, no guessing: every mapping is traceable to a site field,
 *    every doubt becomes a warning, every raw value is preserved. */

import type {
  CanonicalCoreWord,
  CanonicalEvidence,
  CanonicalExplanation,
  CanonicalPassage,
  CanonicalQuestion,
  CanonicalQuestionGroup,
  CanonicalQuestionType,
  CanonicalReadingTest,
  CanonicalSynonym,
  ImportDiagnostic,
  ImportDiagnostics,
  IeltscbReportData,
  IeltscbWarning,
} from "./types";
import { IELTSCB_PARSER_VERSION } from "./types";
import type { IeltscbReportParams } from "./url";


interface SentenceMarker {
  tag: string | null;
  questionId: string | null;
  text: string;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<sentence\b[^>]*>/gi, "")
    .replace(/<\/sentence>/gi, "")
    .replace(/<space\b[^>]*>/gi, "____")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*/g, "\n")
    .trim();
}

function extractSentenceMarkers(html: string): { markers: SentenceMarker[]; text: string } {
  const markers: SentenceMarker[] = [];
  for (const m of html.matchAll(/<sentence\b([^>]*)>([\s\S]*?)<\/sentence>/gi)) {
    const attrs = m[1];
    const tag = attrs.match(/data-tag=['"]([^'"]+)['"]/i)?.[1] ?? null;
    const questionId = attrs.match(/data-question=['"]([^'"]+)['"]/i)?.[1] ?? null;
    markers.push({ tag, questionId, text: htmlToText(m[2]) });
  }
  return { markers, text: htmlToText(html) };
}

interface SpaceSlot {
  sid: string;
  number: number;
}
function extractSpaceSlots(html: string): SpaceSlot[] {
  const slots: SpaceSlot[] = [];
  for (const m of html.matchAll(/<space\b([^>]*)>/gi)) {
    const sid = m[1].match(/data-sid=['"]([^'"]+)['"]/i)?.[1] ?? null;
    const num = m[1].match(/data-number=['"]([^'"]+)['"]/i)?.[1] ?? null;
    if (sid && num && /^\d+$/.test(num)) slots.push({ sid, number: Number(num) });
  }
  return slots;
}


export function splitAnswerVariants(raw: string): string[] {
  const parts = raw
    .split(/[\/|]/)
    .map((s) => s.replace(/\u00a0/g, " ").trim())
    .filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = p.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

export function tolerantEqual(a: string, b: string): boolean {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/(\d),(\d)/g, "$1$2")
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return norm(a) === norm(b);
}

export function dedupeVariants(variants: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of variants) {
    const k = v.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(v);
    }
  }
  return out;
}

function leadingLetter(s: string): string | null {
  const m = s.trim().match(/^([A-Za-z])(?=[\s.,：:]|$)/);
  return m ? m[1].toUpperCase() : null;
}

function answersAgree(listAnswer: string, cardAnswer: string): boolean {
  const la = leadingLetter(listAnswer);
  const ca = leadingLetter(cardAnswer);
  if (la && ca) return la === ca;
  if (la || ca) {
    const letter = la ?? ca;
    const other = la ? cardAnswer : listAnswer;
    return leadingLetter(other) === letter || tolerantEqual(listAnswer, cardAnswer);
  }
  const variants = splitAnswerVariants(cardAnswer);
  return variants.some((v) => tolerantEqual(v, listAnswer)) || tolerantEqual(listAnswer, cardAnswer);
}


const TYPE_BY_REAL_TYPE: Record<string, CanonicalQuestionType> = {
  "7": "matching_information",
  "14": "matching_classification",
  "11": "diagram_label",
};

export function detectQuestionType(
  guide: string,
  rawMeta: { style?: string | null; realType?: string | null; questionType?: string | null; type?: string | null },
): CanonicalQuestionType {
  const g = guide.toLowerCase();
  const has = (...words: string[]) => words.every((w) => g.includes(w));
  if (g.includes("which paragraph") || g.includes("contains the following information")) return "matching_information";
  if (g.includes("choose the correct heading")) return "matching_headings";
  if (g.includes("match each") || g.includes("match a")) return "matching_classification";
  if (g.includes("label the diagram")) return "diagram_label";
  if (g.includes("flow-chart")) return "flow_chart_completion";
  if (g.includes("complete the table")) return "table_completion";
  if (g.includes("complete the notes")) return "note_completion";
  if (g.includes("complete the summary")) return "summary_completion";
  if (g.includes("complete the sentences")) return "sentence_completion";
  if (g.includes("answer the questions below") || (g.includes("choose") && has("one word"))) return "short_answer";
  if (g.includes("choose the correct letter") || g.includes("choose two letters")) return "multiple_choice";
  if (rawMeta.realType && TYPE_BY_REAL_TYPE[rawMeta.realType]) return TYPE_BY_REAL_TYPE[rawMeta.realType];
  if (rawMeta.style === "input") return "sentence_completion";
  return "unknown";
}


export function deriveErrorType(q: {
  userAnswer: string | null;
  type: string;
  paraphrases: { questionWord: string; passageWords: string }[];
}): { en: string; zh: string } {
  if (!q.userAnswer) return { en: "Left blank", zh: "未作答" };
  if (q.paraphrases.length) return { en: "Synonym bridge missed", zh: "同义替换未识别" };
  if (q.type === "matching_information" || q.type === "matching_classification" || q.type === "matching_headings") {
    return { en: "Location / match off", zh: "定位偏差" };
  }
  if (q.type.includes("completion") || q.type === "diagram_label" || q.type === "short_answer") {
    return { en: "Word recall gap", zh: "词汇产出缺口" };
  }
  return { en: "Question strategy", zh: "题型策略" };
}

function groupImageUrl(img: string | null | undefined): { url: string | null; type: string | null } {
  const raw = (img ?? "").trim();
  if (!raw) return { url: null, type: null };
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (u.hostname === "www.ieltscb.com" || u.hostname === "ieltscb.com") return { url: raw, type: null };
      return { url: raw, type: "external" };
    } catch {
      return { url: null, type: null };
    }
  }
  const abs = `https://www.ieltscb.com/${raw.replace(/^\/+/, "")}`;
  return { url: abs, type: "relative" };
}


export function adaptIeltscbReport(
  raw: IeltscbReportData,
  params: IeltscbReportParams,
  sourceUrl: string,
): { test: CanonicalReadingTest; warnings: IeltscbWarning[] } {
  const warnings: IeltscbWarning[] = [];

  const contentRows = raw.content?.list ?? [];
  const paragraphs = contentRows.map((row) => {
    const html = row.en ?? "";
    const { markers, text } = extractSentenceMarkers(html);
    const label = text.match(/^([A-H])\b/)?.[1] ?? null;
    return {
      label,
      text,
      translation: row.zh ? htmlToText(row.zh) : null,
      rawHtml: html,
      markers,
    };
  });
  const subtitle = paragraphs.length && paragraphs[0].label === null ? paragraphs[0].text : null;
  const bodyParas = paragraphs.filter((p) => p.label !== null);
  const passage: CanonicalPassage = {
    title: raw.content_title?.trim() || "IELTSCB Reading",
    subtitle,
    paragraphs: bodyParas.map(({ label, text, translation, rawHtml }) => ({ label, text, translation, rawHtml })),
  };
  if (!bodyParas.length) warnings.push({ code: "MISSING_PASSAGE" });

  const evidenceByTag = new Map<string, CanonicalEvidence[]>();
  for (const p of bodyParas) {
    for (const m of p.markers) {
      if (!m.tag) continue;
      const qNum = Number(m.tag.replace(/^Q/i, ""));
      if (!Number.isInteger(qNum)) continue;
      const arr = evidenceByTag.get(m.tag) ?? [];
      arr.push({ questionNumber: qNum, paragraphLabel: p.label ?? "", sentenceId: m.questionId, text: m.text });
      evidenceByTag.set(m.tag, arr);
    }
  }

  const synonyms: CanonicalSynonym[] = (raw.synonym?.list ?? [])
    .filter((r) => (r.question_word ?? "").trim() && (r.primeval ?? "").trim())
    .map((r) => ({
      questionNumber: r.question_num ? Number(r.question_num.replace(/^Q/i, "")) || null : null,
      questionWord: (r.question_word ?? "").trim(),
      passageWords: (r.primeval ?? "").trim(),
    }));
  const synonymsByNumber = new Map<number, CanonicalSynonym[]>();
  for (const s of synonyms) {
    if (s.questionNumber == null) continue;
    const arr = synonymsByNumber.get(s.questionNumber) ?? [];
    arr.push(s);
    synonymsByNumber.set(s.questionNumber, arr);
  }

  const explanationByNumber = new Map<number, CanonicalExplanation>();
  for (const row of raw.analysis?.list ?? []) {
    const num = Number(row.sort);
    if (!Number.isInteger(num)) continue;
    explanationByNumber.set(num, {
      questionNumber: num,
      answer: row.answer ?? null,
      officialGuide: row.guide ?? null,
      evidenceEn: row.en ?? null,
      evidenceZh: row.zh ?? null,
      officialReasoning: row.stem ?? null,
      officialParaphrase: row.related ?? null,
      raw: row,
    });
  }

  interface CardRow {
    userAnswer: string;
    isCorrect: boolean;
    correctAnswer: string;
    realType: string | null;
    questionType: string | null;
    number: number;
  }
  const cardByNumber = new Map<number, CardRow>();
  for (const r of raw.answer?.list ?? []) {
    const num = Number(r.sort);
    if (!Number.isInteger(num)) continue;
    cardByNumber.set(num, {
      userAnswer: (r.text ?? "").replace(/\u00a0/g, " ").trim(),
      isCorrect: Number(r.isright) === 1,
      correctAnswer: (r.option_names ?? "").replace(/\u00a0/g, " ").trim(),
      realType: r.real_type ?? null,
      questionType: r.question_type ?? null,
      number: num,
    });
  }

  const groups: CanonicalQuestionGroup[] = [];
  const flat: CanonicalQuestion[] = [];

  for (const g of raw.question_list?.list ?? []) {
    const rawMeta = { style: g.style ?? null, realType: g.real_type ?? null, questionType: g.question_type ?? null, type: g.type ?? null };
    const instruction = g.guide ? htmlToText(g.guide) : "";
    const options = (g.options?.list ?? []).map((o) => (o.prefix ?? "").replace(/\u00a0/g, " ").trim()).filter(Boolean);
    const groupType = detectQuestionType(instruction, rawMeta);
    const img = groupImageUrl(g.img);
    const questions: CanonicalQuestion[] = [];

    if ((g.list ?? []).length > 0) {
      for (const q of g.list ?? []) {
        const num = Number(q.number);
        if (!Number.isInteger(num)) continue;
        const card = cardByNumber.get(num) ?? null;
        const listAnswer = (q.answer ?? "").replace(/\u00a0/g, " ").trim();
        if (card && card.correctAnswer && listAnswer && !answersAgree(listAnswer, card.correctAnswer)) {
          warnings.push({ code: "ANSWER_CONFLICT", questionNumber: num, questionListAnswer: listAnswer, cardAnswer: card.correctAnswer });
        }
        const variants = card?.correctAnswer ? splitAnswerVariants(card.correctAnswer) : [];
        const correct = listAnswer || variants[0] || "";
        const accepted = variants.filter((v) => !tolerantEqual(v, correct));
        const type = detectQuestionType(`${instruction} ${q.question ?? ""}`, {
          ...rawMeta,
          realType: card?.realType ?? rawMeta.realType,
        });
        if (type === "unknown") warnings.push({ code: "UNKNOWN_QUESTION_TYPE", questionNumber: num });
        const evidence = evidenceByTag.get(`Q${num}`) ?? [];
        if (!evidence.length) warnings.push({ code: "UNPARSED_EVIDENCE", questionNumber: num });
        questions.push({
          number: num,
          type,
          questionText: htmlToText(q.question ?? ""),
          options,
          correctAnswer: correct,
          acceptedAnswers: accepted,
          userAnswer: card?.userAnswer ?? null,
          isCorrect: card ? card.isCorrect : null,
          evidence,
          explanation: explanationByNumber.get(num) ?? null,
          paraphrases: (synonymsByNumber.get(num) ?? []).map((s) => ({ questionWord: s.questionWord, passageWords: s.passageWords })),
          rawMeta: { ...rawMeta, realType: card?.realType ?? rawMeta.realType },
        });
      }
    } else {
      const slots = extractSpaceSlots(g.question ?? "");
      const answersBySid = new Map((g.answer ?? []).map((a) => [a.sid ?? "", a.answer ?? ""]));
      for (const slot of slots) {
        const num = slot.number;
        const card = cardByNumber.get(num) ?? null;
        const groupVariantsRaw = answersBySid.get(slot.sid) ?? "";
        const listVariants = splitAnswerVariants(groupVariantsRaw);
        const listAnswer = listVariants[0] ?? "";
        if (card && card.correctAnswer && listAnswer && !answersAgree(listAnswer, card.correctAnswer)) {
          warnings.push({ code: "ANSWER_CONFLICT", questionNumber: num, questionListAnswer: listAnswer, cardAnswer: card.correctAnswer });
        }
        const cardVariants = card?.correctAnswer ? splitAnswerVariants(card.correctAnswer) : [];
        const allVariants = dedupeVariants([...listVariants, ...cardVariants]);
        const correct = listAnswer || cardVariants[0] || "";
        const accepted = allVariants.filter((v) => !tolerantEqual(v, correct));
        const type = detectQuestionType(instruction, { ...rawMeta, realType: card?.realType ?? rawMeta.realType });
        if (type === "unknown") warnings.push({ code: "UNKNOWN_QUESTION_TYPE", questionNumber: num });
        const evidence = evidenceByTag.get(`Q${num}`) ?? [];
        if (!evidence.length) warnings.push({ code: "UNPARSED_EVIDENCE", questionNumber: num });
        questions.push({
          number: num,
          type,
          questionText: instruction || `Question ${num}`,
          options: [],
          correctAnswer: correct,
          acceptedAnswers: accepted,
          userAnswer: card?.userAnswer ?? null,
          isCorrect: card ? card.isCorrect : null,
          evidence,
          explanation: explanationByNumber.get(num) ?? null,
          paraphrases: (synonymsByNumber.get(num) ?? []).map((s) => ({ questionWord: s.questionWord, passageWords: s.passageWords })),
          rawMeta: { ...rawMeta, realType: card?.realType ?? rawMeta.realType },
        });
      }
    }

    groups.push({
      number: g.number ?? "",
      type: groupType,
      instruction,
      options,
      questions,
      imageUrl: img.url,
      imageType: img.type,
      imageSource: img.url ? "ieltscb_group_img" : "none",
      rawMeta,
    });
    flat.push(...questions);
  }

  flat.sort((a, b) => a.number - b.number);
  if (!flat.length) warnings.push({ code: "MISSING_QUESTIONS" });
  for (const q of flat) {
    if (q.isCorrect == null) warnings.push({ code: "MISSING_ANSWERS", questionNumber: q.number });
    if (!q.explanation) warnings.push({ code: "MISSING_EXPLANATION", questionNumber: q.number });
    const ua = q.userAnswer;
    if (q.isCorrect != null && ua != null) {
      const locallyRight =
        tolerantEqual(ua, q.correctAnswer) || q.acceptedAnswers.some((a) => tolerantEqual(a, ua));
      if (locallyRight !== q.isCorrect) {
        warnings.push({ code: "GRADING_MISMATCH", questionNumber: q.number, siteIsRight: q.isCorrect, localIsRight: locallyRight });
      }
    }
  }

  const coreWords: CanonicalCoreWord[] = (raw.core_words?.list ?? [])
    .filter((r) => (r.text ?? "").trim())
    .map((r) => ({ text: (r.text ?? "").trim(), note: (r.note ?? "").trim() || null }));

  const rightNumAll = raw.answer?.right_num_all ?? null;
  const correctCount =
    typeof rightNumAll === "number"
      ? rightNumAll
      : flat.filter((q) => q.isCorrect === true).length || null;

  const test: CanonicalReadingTest = {
    source: "ieltscb",
    sourceUrl,
    externalKey: params,
    title: raw.content_title?.trim() || raw.bread_crumbs?.trim() || "IELTSCB Reading",
    breadcrumb: raw.crumbs_text?.trim() ?? raw.bread_crumbs?.trim() ?? null,
    passage,
    passages: [passage],
    questionGroups: groups,
    questions: flat,
    synonyms,
    coreWords,
    officialGuide: raw.guide?.analysis ? htmlToText(raw.guide.analysis) : null,
    summary: {
      totalQuestions: flat.length,
      correctCount,
      rightNumText: raw.answer?.right_num ?? null,
      durationSeconds: raw.answer?.duration ? Number(raw.answer.duration) || null : null,
    },
    warnings,
  };
  return { test, warnings };
}

export interface PassageSentence {
  text: string;
  tags: string[];
}
export interface PassageDisplayParagraph {
  label: string | null;
  sentences: PassageSentence[];
}

export function buildPassageDisplay(test: CanonicalReadingTest): PassageDisplayParagraph[] {
  return test.passages.flatMap((p) =>
    p.paragraphs.map((para) => {
      const { markers } = extractSentenceMarkers(para.rawHtml);
      const body = para.label ? para.text.replace(new RegExp(`^${para.label}\\.\\s*`), "") : para.text;
      const parts = body
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const sentences: PassageSentence[] = parts.map((text) => ({
        text,
        tags: markers.filter((m) => m.tag && text.includes(m.text.slice(0, Math.min(40, m.text.length)))).map((m) => m.tag as string),
      }));
      if (!sentences.length && para.text) sentences.push({ text: para.text, tags: [] });
      return { label: para.label, sentences };
    }),
  );
}


export function buildImportDiagnostics(
  test: CanonicalReadingTest,
  fetch: { ok: boolean; httpStatus?: number; code?: string } | null,
  opts: { responseHash: string | null; importDurationMs: number | null },
): ImportDiagnostics {
  const stages: ImportDiagnostic[] = [];
  const qCount = test.questions.length;

  stages.push(
    fetch === null || fetch.ok
      ? { stage: "fetch", status: "success", detail: "HTTP 200 from /Report/show" }
      : { stage: "fetch", status: "error", detail: `${fetch.code ?? "fetch failed"}${fetch.httpStatus ? ` (HTTP ${fetch.httpStatus})` : ""}` },
  );
  stages.push({ stage: "api", status: fetch === null || fetch.ok ? "success" : "error", detail: fetch === null || fetch.ok ? "e=9999 操作成功" : "API envelope rejected" });

  const paraCount = test.passage.paragraphs.length;
  stages.push(
    paraCount === 0
      ? { stage: "passage", status: "error", detail: "no paragraphs" }
      : { stage: "passage", status: "success", detail: `${paraCount} paragraphs + ${test.passage.subtitle ? "subtitle" : "no subtitle"}` },
  );

  const unknownTypes = test.questions.filter((q) => q.type === "unknown").length;
  stages.push(
    qCount === 0
      ? { stage: "questions", status: "error", detail: "no questions" }
      : unknownTypes > 0
        ? { stage: "questions", status: "warning", detail: `${qCount} questions, ${unknownTypes} unrecognised type(s) kept as unknown` }
        : { stage: "questions", status: "success", detail: `${qCount} questions in ${test.questionGroups.length} groups` },
  );

  const graded = test.questions.filter((q) => q.isCorrect != null).length;
  stages.push(
    graded === 0
      ? { stage: "answers", status: "error", detail: "no graded answers" }
      : graded < qCount
        ? { stage: "answers", status: "warning", detail: `${graded}/${qCount} questions carry your answer` }
        : { stage: "answers", status: "success", detail: `${graded}/${qCount} answers (user + correct separated)` },
  );

  const explained = test.questions.filter((q) => q.explanation).length;
  stages.push(
    explained === 0
      ? { stage: "analysis", status: "error", detail: "no official explanations" }
      : explained < qCount
        ? { stage: "analysis", status: "warning", detail: `${explained}/${qCount} official explanations` }
        : { stage: "analysis", status: "success", detail: `${explained}/${qCount} official explanations` },
  );

  const evidenced = test.questions.filter((q) => q.evidence.length > 0).length;
  stages.push(
    evidenced === 0
      ? { stage: "evidence", status: "error", detail: "no evidence sentences located" }
      : evidenced < qCount
        ? { stage: "evidence", status: "warning", detail: `${evidenced}/${qCount} questions carry evidence markers` }
        : { stage: "evidence", status: "success", detail: `${evidenced}/${qCount} evidence sentences mapped` },
  );

  stages.push(
    test.synonyms.length > 0
      ? { stage: "synonym", status: "success", detail: `${test.synonyms.length} synonym mappings` }
      : { stage: "synonym", status: "warning", detail: "no synonym mappings in this report" },
  );

  const withImage = test.questionGroups.filter((g) => g.imageUrl).length;
  stages.push(
    withImage > 0
      ? { stage: "images", status: "success", detail: `${withImage} group image(s) linked from source` }
      : { stage: "images", status: "warning", detail: "no source image provided — honest fallback (instruction + question number)" },
  );

  return {
    parserVersion: IELTSCB_PARSER_VERSION,
    responseHash: opts.responseHash,
    importDurationMs: opts.importDurationMs,
    stages,
  };
}
