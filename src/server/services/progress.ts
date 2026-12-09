import { and, eq, gte, lte, sql } from "drizzle-orm";
import { db, sqlite } from "@/db";
import {
  chunkEvents,
  dailyMissions,
  reviewHistory,
  retrievalItems,
  speakingAttempts,
  userProgress,
  writingAttempts,
  chunks as chunksT,
} from "@/db/schema";
import { todayKey } from "@/lib/text";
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

export function recordEvent(
  userId: number,
  event: FunnelEvent,
  n = 1,
): void {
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
  activated: number;
  usedInOutput: number;
  reviewAnswers: number;
  reviewCorrect: number;
}

export async function getTodayEvidence(userId: number, since = new Date().setHours(0, 0, 0, 0)): Promise<DailyEvidence> {
  const [activated, used, [reviews]] = await Promise.all([
    db.$count(chunksT, and(eq(chunksT.userId, userId), gte(chunksT.activatedAt, since))),
    db.$count(chunkEvents, and(eq(chunkEvents.userId, userId), eq(chunkEvents.type, "ielts_use"), gte(chunkEvents.createdAt, since))),
    db.select({ n: sql<number>`count(*)`, ok: sql<number | null>`sum(${reviewHistory.correct})` })
      .from(reviewHistory)
      .where(and(eq(reviewHistory.userId, userId), gte(reviewHistory.createdAt, since))),
  ]);

  return {
    activated,
    usedInOutput: used,
    reviewAnswers: reviews.n,
    reviewCorrect: reviews.ok ?? 0,
  };
}

export async function getStudyDayCount(userId: number): Promise<number> {
  const [row] = await db.select({ count: sql<number>`count(distinct ${userProgress.date})` })
    .from(userProgress).where(eq(userProgress.userId, userId));
  return row.count;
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
export async function getTrend14(userId: number): Promise<{ days: string[]; produced: number[]; accuracy: (number | null)[] }> {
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
  const accuracy = totals.map((t, i) => (t ? Math.round((hits[i] / t) * 100) : null));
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
