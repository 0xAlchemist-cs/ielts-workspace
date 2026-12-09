import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import {
  chunkEvents, chunks as chunksT, contentHistory,
  ieltsAttempts, ieltsTasks, wrongPracticeLog,
} from "@/db/schema";
import { buildLearningMemory, type Insight, type StrengthenedItem } from "./learning-memory";
import { asLearner, type LearnerRef } from "./learner";
import { generateReviewQueue, getReviewBalance } from "./retention";

export interface StoryEvent {
  at: number;
  /** human line: what happened */
  en: string;
  zh: string;
  module: "reading" | "listening" | "review" | "practice" | "writing" | "exam";
  /** rough item label when one exists ("farming → agriculture") */
  item?: string;
}

export interface StoryProblem {
  errorId: number;
  wrongForm: string;
  correctForm: string;
  explanation: string | null;
  occurrenceCount: number;
  lastSeenAt: number | null;
  /** last targeted practice result, if any (wrong→practice log) */
  lastPractice: { result: string; at: number } | null;
  /** the item's retrieval id when it sits in the canonical queue */
  queued: boolean;
}

export interface StoryNext {
  count: number;
  estMinutes: number;
  overdueCount: number;
  atRiskCount: number;
  composition: Record<string, number>;
}

export interface LearningStory {
  recent: StoryEvent[];
  strengthening: { facts: StrengthenedItem[]; improvements: Insight[] };
  problems: StoryProblem[];
  next: StoryNext;
}

const DAY = 86_400_000;

export async function buildLearningStory(ref: LearnerRef): Promise<LearningStory> {
  const L = asLearner(ref);
  const userId = L.userId;
  const now = Date.now();
  const since = now - 14 * DAY;

  const [history, evts, practices, attempts, reads, memory, errors, queue, balance] = await Promise.all([
    L.latestReviews(500),
    db.select({ at: chunkEvents.createdAt, type: chunkEvents.type, text: chunksT.text })
      .from(chunkEvents).leftJoin(chunksT, eq(chunksT.id, chunkEvents.chunkId))
      .where(and(eq(chunkEvents.userId, userId), gte(chunkEvents.createdAt, since))).orderBy(desc(chunkEvents.createdAt)).limit(30),
    db.select().from(wrongPracticeLog).where(eq(wrongPracticeLog.userId, userId)).orderBy(desc(wrongPracticeLog.createdAt)).limit(10),
    db.select({ at: ieltsAttempts.createdAt, prompt: ieltsTasks.prompt })
      .from(ieltsAttempts).leftJoin(ieltsTasks, eq(ieltsAttempts.taskId, ieltsTasks.id))
      .where(eq(ieltsAttempts.userId, userId)).orderBy(desc(ieltsAttempts.createdAt)).limit(5),
    db.select({ lastUsedAt: contentHistory.lastUsedAt, skill: contentHistory.skill })
      .from(contentHistory).where(and(eq(contentHistory.userId, userId), gte(contentHistory.lastUsedAt, since)))
      .orderBy(desc(contentHistory.lastUsedAt)).limit(8),
    buildLearningMemory(L),
    L.errors(),
    generateReviewQueue(L, 10),
    getReviewBalance(L),
  ]);

  const events: StoryEvent[] = [];

  for (const h of history.slice(0, 6).filter((r) => r.createdAt >= since)) {
    events.push({
      at: h.createdAt,
      en: h.quality >= 3 ? "Retrieval practice — recalled from memory" : "Retrieval practice — missed this time",
      zh: h.quality >= 3 ? "提取练习——凭记忆答对" : "提取练习——这次没答对",
      module: "review",
      item: h.expected || undefined,
    });
  }
  for (const e of evts) {
    if (!["ielts_use", "context_transfer", "generation"].includes(e.type)) continue;
    events.push({
      at: e.at,
      en: e.type === "ielts_use" ? "Used an expression in exam practice" : e.type === "context_transfer" ? "Used an expression in a new context" : "Wrote your own sentence with an expression",
      zh: e.type === "ielts_use" ? "在考试练习中用了一个表达" : e.type === "context_transfer" ? "在新语境中用了一个表达" : "用表达造了自己的句子",
      module: e.type === "ielts_use" ? "exam" : "practice",
      item: e.text ?? undefined,
    });
  }
  for (const p of practices) {
    events.push({
      at: p.createdAt,
      en: p.practiceType === "retrieval" ? "Mistake practice — recall" : "Mistake practice — new context",
      zh: p.practiceType === "retrieval" ? "错题练习——回忆" : "错题练习——新语境",
      module: "practice",
      item: p.sourceQuestion ? `${p.sourceQuestion} · targeted practice` : undefined,
    });
  }
  for (const a of attempts) {
    const title = a.prompt?.match(/"([^"]+)"/)?.[1];
    events.push({
      at: a.at,
      en: title ? `Reading practice — ${title}` : "Reading practice",
      zh: title ? `阅读练习——${title}` : "阅读练习",
      module: "exam",
    });
  }
  for (const r of reads) {
    events.push({
      at: r.lastUsedAt,
      en: r.skill === "listening" ? "Listened to a material" : "Read a material",
      zh: r.skill === "listening" ? "听了一段材料" : "读了一篇材料",
      module: r.skill === "listening" ? "listening" : "reading",
    });
  }

  events.sort((a, b) => b.at - a.at);
  const recent = events.slice(0, 9);

  const strengthening = { facts: memory.recentlyStrengthened, improvements: memory.improvements };
  const errorRows = errors.filter((e) => e.lastSeenAt >= now - 30 * DAY)
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt || a.category.localeCompare(b.category) || a.id - b.id)
    .slice(0, 8);
  const practiceByError = new Map<number, (typeof practices)[number]>();
  for (const p of practices) if (!practiceByError.has(p.errorId)) practiceByError.set(p.errorId, p);
  const queuedErrorIds = new Set(queue.filter((q) => q.itemType === "error").map((q) => q.sourceId));
  const problems: StoryProblem[] = errorRows.map((e) => {
    const practice = practiceByError.get(e.id);
    return {
      errorId: e.id,
      wrongForm: e.wrongForm,
      correctForm: e.correctForm,
      explanation: e.explanation,
      occurrenceCount: e.occurrenceCount,
      lastSeenAt: e.lastSeenAt,
      lastPractice: practice ? { result: practice.result, at: practice.createdAt } : null,
      queued: queuedErrorIds.has(e.id),
    };
  });
  const composition: Record<string, number> = {};
  for (const q of queue) composition[q.category] = (composition[q.category] ?? 0) + 1;
  const next: StoryNext = {
    count: queue.length,
    estMinutes: Math.round(queue.length * 1.2),
    overdueCount: balance.overdueCount,
    atRiskCount: balance.atRiskCount,
    composition,
  };

  return { recent, strengthening, problems, next };
}
