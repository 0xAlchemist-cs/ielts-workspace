import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { db, sqlite } from "@/db";
import {
  chunkEvents,
  dailyMissions,
  errors,
  reviewHistory,
  retrievalItems,
  speakingAttempts,
  userProgress,
  vocabularies,
  writingAttempts,
  chunks as chunksT,
} from "@/db/schema";
import { todayKey } from "@/lib/text";
import { attemptBandEvidence } from "@/lib/evidence";
import { computeFullProfile } from "@/server/services/learning-profile";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import type { MissionCounters } from "@/lib/types";

export type FunnelEvent = keyof MissionCounters;

const ZERO: MissionCounters = { exposure: 0, understood: 0, retrieved: 0, used: 0, retained: 0 };

/** Record real learning events into today's mission counters + progress row.
 *  userProgress.metrics is the CANONICAL daily count; dailyMissions.counters
 *  is a rebuildable display cache of the same numbers. Both are updated with
 *  single-statement atomic JSON increments (SQLite ≥3.38 json functions —
 *  verified 3.53.4 in-tree; step-08) instead of the old read-modify-write,
 *  which lost increments whenever two events raced (rapid taps, retries,
 *  two tabs). Retry boundary: each CALL counts once — de-duplication belongs
 *  to the calling business action (e.g. one recordEvent per graded
 *  submission). */
// the JSON path is one bound parameter ('$.exposure' etc.) — SQLite json
// functions accept bound paths; splicing it inside a quoted literal would
// not produce a placeholder at all (step-08 gotcha)
const ensureProgress = sqlite.prepare("insert or ignore into user_progress (user_id, date, metrics) values (?, ?, ?)");
const bumpProgress = sqlite.prepare(
  "update user_progress set metrics = json_set(metrics, ?, coalesce(json_extract(metrics, ?), 0) + ?) where user_id = ? and date = ?",
);
// display cache on today's mission: same atomic bump (row may not exist —
// days without a mission simply have no cache to update)
const bumpMission = sqlite.prepare(
  "update daily_missions set counters = json_set(counters, ?, coalesce(json_extract(counters, ?), 0) + ?) where user_id = ? and date = ?",
);

// ONE transaction: the canonical row and its display cache are two copies of
// the same number and can never commit apart.
const record = sqlite.transaction((userId: number, date: string, path: string, n: number) => {
  ensureProgress.run(userId, date, JSON.stringify(ZERO));
  bumpProgress.run(path, path, n, userId, date);
  bumpMission.run(path, path, n, userId, date);
});

export async function recordEvent(
  userId: number,
  event: FunnelEvent,
  n = 1,
): Promise<void> {
  record(userId, todayKey(), `$.${event}`, n);
}

/** Rebuild today's mission counters cache from the canonical metrics row —
 *  the recovery/verification path when the two copies ever diverge. */
export async function syncMissionCounters(userId: number): Promise<void> {
  const date = todayKey();
  const [row] = await db
    .select({ metrics: userProgress.metrics })
    .from(userProgress)
    .where(and(eq(userProgress.userId, userId), eq(userProgress.date, date)))
    .limit(1);
  if (!row) return;
  const metrics = { ...ZERO, ...(row.metrics as Partial<MissionCounters>) };
  await db
    .update(dailyMissions)
    .set({ counters: metrics })
    .where(and(eq(dailyMissions.userId, userId), eq(dailyMissions.date, date)));
}

export async function getTodayFunnel(userId: number): Promise<MissionCounters> {
  const date = todayKey();
  const [row] = await db
    .select()
    .from(userProgress)
    .where(and(eq(userProgress.userId, userId), eq(userProgress.date, date)))
    .limit(1);
  return { ...ZERO, ...(row?.metrics as Partial<MissionCounters>) };
}

/* ── Mission Outcome — "What changed today?" ─────────────────────────────────
 * Concrete, evidence-backed wins for the day (real DB rows, never estimates):
 * the felt-progress layer the honest funnel alone doesn't give. */
export interface DailyEvidence {
  activated: number;        // chunks Passive → Active today
  savedExpressions: number; // expressions saved while reading
  usedInOutput: number;     // expressions produced in speaking/writing/IELTS
  wordsAdded: number;       // new vocabulary saved
  reviewAnswers: number;    // retrieval prompts answered
  reviewCorrect: number;    // …of which correct
  errorsCaptured: number;   // new errors banked for revenge practice
}

export async function getTodayEvidence(userId: number): Promise<DailyEvidence> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const since = start.getTime();
  const n = sql<number>`count(*)`;

  const [act, saved, used, words, reviews, errs] = await Promise.all([
    db.select({ n }).from(chunksT).where(and(eq(chunksT.userId, userId), gte(chunksT.activatedAt, since))),
    db.select({ n }).from(chunksT).where(and(eq(chunksT.userId, userId), gte(chunksT.createdAt, since))),
    db.select({ n }).from(chunkEvents).where(and(eq(chunkEvents.userId, userId), eq(chunkEvents.type, "ielts_use"), gte(chunkEvents.createdAt, since))),
    db.select({ n }).from(vocabularies).where(and(eq(vocabularies.userId, userId), gte(vocabularies.createdAt, since))),
    db.select({ n: sql<number>`count(*)`, ok: sql<number>`sum(${reviewHistory.correct})` })
      .from(reviewHistory)
      .where(and(eq(reviewHistory.userId, userId), gte(reviewHistory.createdAt, since))),
    db.select({ n }).from(errors).where(and(eq(errors.userId, userId), gte(errors.createdAt, since))),
  ]);

  return {
    activated: act[0]?.n ?? 0,
    savedExpressions: saved[0]?.n ?? 0,
    usedInOutput: used[0]?.n ?? 0,
    wordsAdded: words[0]?.n ?? 0,
    reviewAnswers: reviews[0]?.n ?? 0,
    reviewCorrect: reviews[0]?.ok ?? 0,
    errorsCaptured: errs[0]?.n ?? 0,
  };
}

export interface DashboardStats {
  activeVocabulary: number;
  passiveVocabulary: number;
  activeChunks: number;
  retrievalAccuracy: number; // % over last 30 days
  averageStrength: number; // avg chunk retrieval strength
  speakingBands: number[]; // recent overall estimates
  ieltsEstimated: number | null;
  weakestLink: { area: string; detail: string; count: number };
  daysStudied: number;
  dueNow: number;
}

export async function getDashboardStats(
  ref: LearnerRef,
  profileIelts: number | null,
): Promise<DashboardStats> {
  const L = asLearner(ref);
  const userId = L.userId;
  const month = Date.now() - 30 * 86_400_000;
  // register the widest review window first, so the profile computed below
  // narrows it in memory instead of reading review_history a second time
  const reviewRowsP = L.reviews(month);

  // ── Weakest Link: multi-level drill-down from the full learning profile ──
  // The counts below come from the rows that profile loads anyway: one read
  // per table per pass, instead of seven aggregates over the same data.
  const [reviewRows, vocabRows, chunkRows, speaking, fullProfile] = await Promise.all([
    reviewRowsP,
    L.vocab(),
    L.chunks(),
    L.latestAttempts("speaking"),
    computeFullProfile(L).catch(() => null), // fallback: simple error-based detection below
  ]);

  const activeV = vocabRows.filter((v) => v.status === "active").length;
  const passiveV = vocabRows.filter((v) => v.status === "passive").length;
  const chunkCount = chunkRows.filter((c) => c.activatedAt !== null).length;
  const correct = reviewRows.filter((r) => r.correct === 1).length;

  let weakest: DashboardStats["weakestLink"];
  if (fullProfile) {
    weakest = {
      area: `${fullProfile.weakestLink.skill} · ${fullProfile.weakestLink.subSkill}`,
      detail: fullProfile.weakestLink.evidence,
      count: fullProfile.errorPatterns.filter((p) => p.severity === "high").length,
    };
  } else {
    const openByCategory = new Map<string, number>();
    for (const e of await L.errors()) {
      if (e.status !== "resolved") openByCategory.set(e.category, (openByCategory.get(e.category) ?? 0) + 1);
    }
    const topErr = [...openByCategory].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];
    const listeningRows = await db
      .select({ category: sql<string>`category`, c: sql<number>`count(*)` })
      .from(sql`listening_misses`)
      .where(sql`user_id = ${userId}`)
      .groupBy(sql`category`)
      .orderBy(desc(sql`count(*)`))
      .limit(1);
    const lisTop = listeningRows[0] as { category: string; c: number } | undefined;
    if (lisTop && lisTop.c > 0) {
      weakest = { area: `listening · ${lisTop.category}`, detail: `diagnosed ${lisTop.c} times`, count: lisTop.c };
    } else if (topErr) {
      weakest = { area: topErr[0], detail: "Your most frequent active error category", count: topErr[1] };
    } else {
      weakest = { area: "listening", detail: "Connected speech — words you know but can't hear", count: 0 };
    }
  }

  const [daysRow, dueRow] = await Promise.all([
    db
      .select({ c: sql<number>`count(distinct ${userProgress.date})` })
      .from(userProgress)
      .where(eq(userProgress.userId, userId)),
    db
      .select({ c: sql<number>`count(*)` })
      .from(retrievalItems)
      .where(and(eq(retrievalItems.userId, userId), sql`${retrievalItems.dueAt} <= ${Date.now()}`)),
  ]);

  // Evidence policy (step-06): the dashboard reads bands through the single
  // gate — live rows resolve via feedback.overallEstimate (legacy shape
  // fallback), mock pseudo-bands never surface. The old code read a
  // non-existent `overall` key, so real bands never showed.
  const speakingBands = speaking
    .slice(0, 5)
    .map((s) => attemptBandEvidence({ feedback: s.feedback, scores: s.ieltsScores }))
    .filter((n): n is number => n != null);

  return {
    activeVocabulary: activeV,
    passiveVocabulary: passiveV,
    activeChunks: chunkCount,
    retrievalAccuracy: reviewRows.length ? Math.round((correct / reviewRows.length) * 100) : 0,
    averageStrength: Math.round(chunkRows.length ? chunkRows.reduce((a, c) => a + c.retrievalStrength, 0) / chunkRows.length : 0),
    speakingBands,
    ieltsEstimated: profileIelts,
    weakestLink: weakest,
    daysStudied: daysRow[0]?.c ?? 0,
    dueNow: dueRow[0]?.c ?? 0,
  };
}

export interface NorthStar {
  produced: number; // chunks successfully produced from memory this week
  reused: number; // chunks used in speaking/writing this week
  both: number; // produced AND reused — the North Star
}

/** North Star: expressions produced from memory AND reused in output, per rolling week. */
export async function getWeeklyNorthStar(userId: number): Promise<NorthStar> {
  const week = Date.now() - 7 * 86_400_000;

  const producedRows = await db
    .select({ itemId: retrievalItems.itemId })
    .from(reviewHistory)
    .innerJoin(retrievalItems, eq(retrievalItems.id, reviewHistory.retrievalItemId))
    .where(
      and(
        eq(reviewHistory.userId, userId),
        gte(reviewHistory.createdAt, week),
        gte(reviewHistory.quality, 3),
        eq(retrievalItems.itemType, "chunk"),
      ),
    );
  const produced = new Set(producedRows.map((r) => r.itemId));

  const attempts = await db
    .select({ used: speakingAttempts.usedChunkIds })
    .from(speakingAttempts)
    .where(and(eq(speakingAttempts.userId, userId), gte(speakingAttempts.createdAt, week)));
  const essays = await db
    .select({ used: writingAttempts.usedChunkIds })
    .from(writingAttempts)
    .where(and(eq(writingAttempts.userId, userId), gte(writingAttempts.createdAt, week)));
  const reused = new Set<number>();
  for (const a of [...attempts, ...essays]) for (const id of a.used ?? []) reused.add(id);

  let both = 0;
  for (const id of produced) if (reused.has(id)) both++;
  return { produced: produced.size, reused: reused.size, both };
}

/** Tomorrow's scheduled returns — the anticipation beat. */
export async function getTomorrowPreview(userId: number): Promise<{ count: number; texts: string[] }> {
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const from = t0.getTime() + 86_400_000;
  const to = from + 86_400_000;

  const [countRow] = await db
    .select({ c: sql<number>`count(*)` })
    .from(retrievalItems)
    .where(and(eq(retrievalItems.userId, userId), gte(retrievalItems.dueAt, from), lte(retrievalItems.dueAt, to)));

  const rows = await db
    .select({ text: chunksT.text })
    .from(retrievalItems)
    .innerJoin(chunksT, and(eq(retrievalItems.itemType, "chunk"), eq(chunksT.id, retrievalItems.itemId)))
    .where(and(eq(retrievalItems.userId, userId), gte(retrievalItems.dueAt, from), lte(retrievalItems.dueAt, to)))
    .limit(4);

  return { count: countRow?.c ?? 0, texts: rows.map((r) => r.text) };
}

/** Last 14 days: daily produced count (quality ≥ 3) and accuracy. */
export async function getTrend14(userId: number): Promise<{ days: string[]; produced: number[]; accuracy: number[] }> {
  const from = Date.now() - 13 * 86_400_000;
  const rows = await db
    .select({
      createdAt: reviewHistory.createdAt,
      correct: reviewHistory.correct,
    })
    .from(reviewHistory)
    .where(and(eq(reviewHistory.userId, userId), gte(reviewHistory.createdAt, from)));

  const produced = Array.from({ length: 14 }, () => 0);
  const hits = Array.from({ length: 14 }, () => 0);
  const totals = Array.from({ length: 14 }, () => 0);
  const days: string[] = [];
  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  for (let i = 13; i >= 0; i--) {
    const d = new Date(t0.getTime() - i * 86_400_000);
    days.push(`${d.getMonth() + 1}/${d.getDate()}`);
  }
  for (const r of rows) {
    const idx = 13 - Math.floor((Date.now() - r.createdAt) / 86_400_000);
    if (idx < 0 || idx > 13) continue;
    totals[idx]++;
    if (r.correct) {
      hits[idx]++;
      produced[idx]++;
    }
  }
  const accuracy = totals.map((t, i) => (t ? Math.round((hits[i] / t) * 100) : 0));
  return { days, produced, accuracy };
}
export async function getReturningToday(userId: number): Promise<string[]> {
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const endOfToday = todayStart.getTime() + 86_400_000;

  const rows = await db
    .select({ text: chunksT.text, created: chunksT.createdAt })
    .from(retrievalItems)
    .innerJoin(chunksT, and(eq(retrievalItems.itemType, "chunk"), eq(chunksT.id, retrievalItems.itemId)))
    .where(and(eq(retrievalItems.userId, userId), lte(retrievalItems.dueAt, endOfToday)));

  return rows
    .filter((r) => r.created !== null && r.created < todayStart.getTime())
    .map((r) => r.text)
    .slice(0, 4);
}
