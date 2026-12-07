/* ── Progress charts — read-only series for the Progress page.
 *
 * Three pictures, each built only from rows the learner's own actions wrote:
 *
 *  · band trend   — every graded sample over time, per skill. Bands come
 *                    through the evidence policy's single gate, so a mock
 *                    pseudo-band is never a point; reading/listening count
 *                    only attempts attributed to that skill (same rule the
 *                    readiness card uses, so the two never disagree).
 *  · activity     — one cell per local day: how many learning acts happened.
 *                    A mock-graded essay is still an essay the learner wrote,
 *                    so it counts here — as an act, never as a band.
 *  · memory       — where every expression in the memory bank sits on the
 *                    learning ladder (exposure → … → retention).
 *
 * Nothing is stored and nothing is written: these are views over the ledger. */

import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  cetAttempts,
  chunkEvents,
  contentHistory,
  externalSessions,
  ieltsAttempts,
  learningProfiles,
  retrievalItems,
  reviewHistory,
  shadowAttempts,
  speakingAttempts,
  userSentences,
  wrongPracticeLog,
  writingAttempts,
} from "@/db/schema";
import type { ExamProfile } from "@/lib/exam-profiles";
import { attemptBandEvidence, classifyAttemptEvidence } from "@/lib/evidence";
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
import { LEARNING_STATES, type LearningState } from "@/lib/types";

const TREND_SKILLS: { skill: string; label: { en: string; zh: string }; source: BandTrend["source"]; how: { en: string; zh: string } }[] = [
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
  practices: { responses: unknown; band: number | null; createdAt: number }[],
  targetBand: number | null,
): BandTrend[] {
  const graded = (rows: { feedback: unknown; scores: unknown; createdAt: number }[]): BandPoint[] =>
    rows.flatMap((r) => {
      const band = attemptBandEvidence(r);
      return band == null ? [] : [{ at: r.createdAt, band, source: classifyAttemptEvidence(r) }];
    });
  const practicePoints = (skill: string): BandPoint[] =>
    practices.flatMap((a) => {
      const r = a.responses as { taskSkill?: unknown } | null;
      if (r?.taskSkill !== skill || typeof a.band !== "number" || a.band <= 0) return [];
      return [{ at: a.createdAt, band: a.band, source: "deterministic_grade" as const }];
    });
  const points = (skill: string): BandPoint[] => {
    if (skill === "writing") return graded(writes);
    if (skill === "speaking") return graded(speaks);
    return practicePoints(skill);
  };
  return TREND_SKILLS.map((t) => ({
    skill: t.skill,
    label: t.label,
    source: t.source,
    points: points(t.skill),
    targetBand,
    how: t.how,
  }));
}

export async function buildProgressCharts(userId: number, exam: ExamProfile): Promise<ProgressCharts> {
  const ielts = exam === "ielts";
  const [writes, speaks, practices, target, reviews, events, reads, own, logged, pIelts, pWrites, pSpeaks, pShadows, pWrong, pCet, items] =
    await Promise.all([
      ielts
        ? db.select({ feedback: writingAttempts.feedback, scores: writingAttempts.ieltsScores, createdAt: writingAttempts.createdAt })
            .from(writingAttempts).where(eq(writingAttempts.userId, userId)).orderBy(asc(writingAttempts.createdAt))
        : Promise.resolve([]),
      ielts
        ? db.select({ feedback: speakingAttempts.feedback, scores: speakingAttempts.ieltsScores, createdAt: speakingAttempts.createdAt })
            .from(speakingAttempts).where(eq(speakingAttempts.userId, userId)).orderBy(asc(speakingAttempts.createdAt))
        : Promise.resolve([]),
      ielts
        ? db.select({ responses: ieltsAttempts.responses, band: ieltsAttempts.band, createdAt: ieltsAttempts.createdAt })
            .from(ieltsAttempts).where(eq(ieltsAttempts.userId, userId)).orderBy(asc(ieltsAttempts.createdAt))
        : Promise.resolve([]),
      ielts
        ? db.select({ targetBand: learningProfiles.targetBand }).from(learningProfiles).where(eq(learningProfiles.userId, userId)).limit(1)
        : Promise.resolve([]),
      db.select({ at: reviewHistory.createdAt }).from(reviewHistory).where(eq(reviewHistory.userId, userId)),
      db.select({ at: chunkEvents.createdAt }).from(chunkEvents).where(eq(chunkEvents.userId, userId)),
      db.select({ startedAt: contentHistory.startedAt, lastUsedAt: contentHistory.lastUsedAt })
        .from(contentHistory).where(eq(contentHistory.userId, userId)),
      db.select({ at: userSentences.createdAt }).from(userSentences).where(eq(userSentences.userId, userId)),
      db.select({ at: externalSessions.createdAt }).from(externalSessions).where(eq(externalSessions.userId, userId)),
      db.select({ at: ieltsAttempts.createdAt }).from(ieltsAttempts).where(eq(ieltsAttempts.userId, userId)),
      db.select({ at: writingAttempts.createdAt }).from(writingAttempts).where(eq(writingAttempts.userId, userId)),
      db.select({ at: speakingAttempts.createdAt }).from(speakingAttempts).where(eq(speakingAttempts.userId, userId)),
      db.select({ at: shadowAttempts.createdAt }).from(shadowAttempts).where(eq(shadowAttempts.userId, userId)),
      db.select({ at: wrongPracticeLog.createdAt }).from(wrongPracticeLog).where(eq(wrongPracticeLog.userId, userId)),
      db.select({ at: cetAttempts.createdAt }).from(cetAttempts).where(eq(cetAttempts.userId, userId)),
      db.select({ state: retrievalItems.learningState }).from(retrievalItems).where(eq(retrievalItems.userId, userId)),
    ]);

  /* ── activity ─────────────────────────────────────────────────────────── */
  const stamps: number[] = [];
  for (const rows of [reviews, events, own, logged, pIelts, pWrites, pSpeaks, pShadows, pWrong, pCet]) {
    for (const r of rows) stamps.push(r.at);
  }
  // a reading/listening session is one act on the day it opened; a later
  // revisit is one more act on that day
  for (const r of reads) {
    stamps.push(r.startedAt);
    if (localDayKey(r.lastUsedAt) !== localDayKey(r.startedAt)) stamps.push(r.lastUsedAt);
  }
  let firstTs: number | null = null;
  for (const ts of stamps) if (firstTs == null || ts < firstTs) firstTs = ts;

  const { startTs, endTs } = heatmapRange(firstTs);
  const today = localDayKey(Date.now());
  const days: ActivityDay[] = [];
  for (let t = startTs; t <= endTs; t = shiftDays(t, 1)) {
    const date = localDayKey(t);
    days.push({ date, count: 0, future: date > today });
  }
  const indexOf = new Map(days.map((d, i) => [d.date, i] as const));
  for (const ts of stamps) {
    const i = indexOf.get(localDayKey(ts));
    if (i !== undefined) days[i].count += 1;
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

  /* ── memory ladder ────────────────────────────────────────────────────── */
  const counts = new Map<LearningState, number>(LEARNING_STATES.map((s) => [s, 0] as const));
  const ladder: readonly string[] = LEARNING_STATES;
  for (const it of items) {
    const raw = (it.state as { state?: unknown } | null)?.state;
    const state = ladder.includes(raw as string) ? (raw as LearningState) : "exposure"; // a row without a state sits at the bottom rung
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const memory: MemoryStage[] = LEARNING_STATES.map((state) => ({
    state,
    label: STAGE_LABEL[state],
    count: counts.get(state) ?? 0,
    reached: 0,
  }));
  // reaching a higher rung implies having passed the lower ones → cumulative
  for (let i = 0; i < memory.length; i++) {
    memory[i].reached = memory.slice(i).reduce((a, m) => a + m.count, 0);
  }

  return {
    trend: ielts ? buildTrend(writes, speaks, practices, target[0]?.targetBand ?? null) : null,
    activity,
    memory,
    memoryTotal: items.length,
  };
}
