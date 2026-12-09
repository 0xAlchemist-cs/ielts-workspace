import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  cetAttempts,
  chunkEvents,
  contentHistory,
  externalSessions,
  ieltsAttempts,
  reviewHistory,
  shadowAttempts,
  speakingAttempts,
  userSentences,
  wrongPracticeLog,
  writingAttempts,
} from "@/db/schema";
import type { ExamProfile } from "@/lib/exam-profiles";
import { attemptBandEvidence, practiceEvidence } from "@/lib/evidence";
import {
  activityStreaks,
  heatmapRange,
  localDayKey,
  shiftDays,
} from "@/lib/goal-plan-math";
import type {
  ActivityDay,
  ActivityHeatmap,
  BandPoint,
  BandTrend,
  MemoryStage,
  ProgressCharts,
} from "@/lib/goal-plan-types";
import { asLearner, type LearnerRef } from "./learner";
import { LEARNING_STATES, type LearningState } from "@/lib/types";

const TREND_SKILLS: { skill: "reading" | "listening" | "writing" | "speaking"; label: { en: string; zh: string }; source: BandTrend["source"]; how: { en: string; zh: string } }[] = [
  {
    skill: "reading", label: { en: "Reading", zh: "阅读" }, source: "deterministic_grade",
    how: { en: "A graded reading practice set creates the first point", zh: "做完一组阅读练习，就会出现第一个点" },
  },
  {
    skill: "listening", label: { en: "Listening", zh: "听力" }, source: "deterministic_grade",
    how: { en: "A graded listening practice set creates the first point", zh: "做完一组听力练习，就会出现第一个点" },
  },
  {
    skill: "writing", label: { en: "Writing", zh: "写作" }, source: "ai_band_live",
    how: { en: "An AI-graded essay creates the first point", zh: "一篇 AI 批改的作文，就会出现第一个点" },
  },
  {
    skill: "speaking", label: { en: "Speaking", zh: "口语" }, source: "ai_band_live",
    how: { en: "An AI-graded speaking round creates the first point", zh: "一轮 AI 点评的口语，就会出现第一个点" },
  },
];

const STAGE_LABEL: Record<LearningState, { en: string; zh: string }> = {
  exposure: { en: "Exposed", zh: "接触" },
  understanding: { en: "Understood", zh: "理解" },
  recognition: { en: "Recognised", zh: "认出" },
  retrieval: { en: "Retrieved", zh: "提取" },
  usage: { en: "Used", zh: "使用" },
  transfer: { en: "Transferred", zh: "迁移" },
  retention: { en: "Retained", zh: "保留" },
};

function buildTrend(
  writes: { feedback: unknown; scores: unknown; createdAt: number }[],
  speaks: { feedback: unknown; scores: unknown; createdAt: number }[],
  practices: { responses: unknown; band: number | null; score: number | null; createdAt: number }[],
  targetBand: number | null,
): BandTrend[] {
  const graded = (rows: { feedback: unknown; scores: unknown; createdAt: number }[]): BandPoint[] =>
    rows.flatMap((r) => {
      const band = attemptBandEvidence(r);
      return band == null ? [] : [{ at: r.createdAt, band, source: "ai_band_live" }];
    });
  const practicePoints = { reading: [] as BandPoint[], listening: [] as BandPoint[] };
  for (const a of practices) {
    const evidence = practiceEvidence(a);
    if (evidence?.band !== undefined) {
      practicePoints[evidence.skill].push({ at: a.createdAt, band: evidence.band, source: "deterministic_grade" });
    }
  }
  const points = { ...practicePoints, writing: graded(writes), speaking: graded(speaks) };
  return TREND_SKILLS.map((t) => ({
    skill: t.skill,
    label: t.label,
    source: t.source,
    points: points[t.skill],
    targetBand,
    how: t.how,
  }));
}

export async function buildProgressCharts(ref: LearnerRef, exam: ExamProfile): Promise<ProgressCharts> {
  const L = asLearner(ref);
  const userId = L.userId;
  const ielts = exam === "ielts";
  const attempts = ielts
    ? Promise.all([
        db.select({ feedback: writingAttempts.feedback, scores: writingAttempts.ieltsScores, createdAt: writingAttempts.createdAt })
          .from(writingAttempts).where(eq(writingAttempts.userId, userId)).orderBy(asc(writingAttempts.createdAt)),
        db.select({ feedback: speakingAttempts.feedback, scores: speakingAttempts.ieltsScores, createdAt: speakingAttempts.createdAt })
          .from(speakingAttempts).where(eq(speakingAttempts.userId, userId)).orderBy(asc(speakingAttempts.createdAt)),
        db.select({ responses: ieltsAttempts.responses, band: ieltsAttempts.band, score: ieltsAttempts.score, createdAt: ieltsAttempts.createdAt })
          .from(ieltsAttempts).where(eq(ieltsAttempts.userId, userId)).orderBy(asc(ieltsAttempts.createdAt)),
        L.profile(),
      ]).then(([writes, speaks, practices, profile]) => ({
        rows: [writes, speaks, practices],
        trend: buildTrend(writes, speaks, practices, profile?.targetBand ?? null),
      }))
    : Promise.all([
        db.select({ createdAt: writingAttempts.createdAt }).from(writingAttempts).where(eq(writingAttempts.userId, userId)),
        db.select({ createdAt: speakingAttempts.createdAt }).from(speakingAttempts).where(eq(speakingAttempts.userId, userId)),
        db.select({ createdAt: ieltsAttempts.createdAt }).from(ieltsAttempts).where(eq(ieltsAttempts.userId, userId)),
      ]).then((rows) => ({ rows, trend: null }));

  const [examActivity, reviews, events, reads, own, logged, pShadows, pWrong, pCet, items] =
    await Promise.all([
      attempts,
      db.select({ at: reviewHistory.createdAt }).from(reviewHistory).where(eq(reviewHistory.userId, userId)),
      db.select({ at: chunkEvents.createdAt }).from(chunkEvents).where(eq(chunkEvents.userId, userId)),
      db.select({ startedAt: contentHistory.startedAt, lastUsedAt: contentHistory.lastUsedAt })
        .from(contentHistory).where(eq(contentHistory.userId, userId)),
      db.select({ at: userSentences.createdAt }).from(userSentences).where(eq(userSentences.userId, userId)),
      db.select({ at: externalSessions.createdAt }).from(externalSessions).where(eq(externalSessions.userId, userId)),
      db.select({ at: shadowAttempts.createdAt }).from(shadowAttempts).where(eq(shadowAttempts.userId, userId)),
      db.select({ at: wrongPracticeLog.createdAt }).from(wrongPracticeLog).where(eq(wrongPracticeLog.userId, userId)),
      db.select({ at: cetAttempts.createdAt }).from(cetAttempts).where(eq(cetAttempts.userId, userId)),
      L.items(),
    ]);

  const countsByDay = new Map<string, number>();
  let firstTs: number | null = null;
  const record = (ts: number, date = localDayKey(ts)) => {
    countsByDay.set(date, (countsByDay.get(date) ?? 0) + 1);
    if (firstTs === null || ts < firstTs) firstTs = ts;
  };
  for (const rows of [reviews, events, own, logged, pShadows, pWrong, pCet]) {
    for (const r of rows) record(r.at);
  }
  for (const rows of examActivity.rows) {
    for (const r of rows) record(r.createdAt);
  }
  for (const r of reads) {
    const started = localDayKey(r.startedAt);
    const lastUsed = localDayKey(r.lastUsedAt);
    record(r.startedAt, started);
    if (lastUsed !== started) record(r.lastUsedAt, lastUsed);
  }

  const { startTs, endTs } = heatmapRange(firstTs);
  const today = localDayKey(Date.now());
  const days: ActivityDay[] = [];
  for (let t = startTs; t <= endTs; t = shiftDays(t, 1)) {
    const date = localDayKey(t);
    days.push({ date, count: countsByDay.get(date) ?? 0, future: date > today });
  }
  const total = days.reduce((a, d) => a + d.count, 0);
  // streaks run over the days that happened — the rest of the week is not a gap
  const streaks = activityStreaks(days.filter((d) => !d.future));
  const activity: ActivityHeatmap = {
    days,
    start: days.length ? days[0].date : localDayKey(startTs),
    end: localDayKey(endTs),
    total,
    activeDays: days.filter((d) => d.count > 0).length,
    max: days.reduce((a, d) => Math.max(a, d.count), 0),
    currentStreak: streaks.current,
    longestStreak: streaks.longest,
  };

  const counts = new Map<LearningState, number>(LEARNING_STATES.map((s) => [s, 0] as const));
  const ladder: readonly string[] = LEARNING_STATES;
  for (const it of items) {
    const raw = it.learningState?.state;
    const state = raw && ladder.includes(raw) ? raw : "exposure"; // a row without a state sits at the bottom rung
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const memory: MemoryStage[] = LEARNING_STATES.map((state) => ({
    state,
    label: STAGE_LABEL[state],
    count: counts.get(state) ?? 0,
    reached: 0,
  }));
  let reached = 0;
  for (let i = memory.length - 1; i >= 0; i--) {
    reached += memory[i].count;
    memory[i].reached = reached;
  }

  return {
    trend: examActivity.trend,
    activity,
    memory,
    memoryTotal: items.length,
  };
}
