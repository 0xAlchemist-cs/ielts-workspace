/* ── Learner — one read per table per decision pass ────────────────────────
 * The engines used to run their own `db.select()` for the same handful of
 * learner tables, so a single Today-page load read learning_profiles five
 * times and chunks twenty-six times. A Learner is the fix: a memoised view of
 * ONE learner's evidence. Nothing is loaded until an engine asks for it; once
 * loaded, a table is not read again for the life of the object.
 *
 * Contract
 *  · a Learner is a READ pass — create it, run engines, drop it. After any
 *    write, start a new one; `learner(userId)` never caches across passes.
 *  · engines accept a LearnerRef: a userId (fresh, private pass) or an
 *    existing Learner (shared pass). An orchestrator that runs several
 *    engines creates ONE Learner and hands it to all of them.
 *  · row order is PINNED to what the engines already depended on (stable-sort
 *    ties, first-match picks), so a new index can never reshuffle a decision.
 *
 * The decision rules themselves are pure and live outside this module
 * (src/lib/focus-policy, src/lib/error-lifecycle), so they are unit-tested
 * without a database; a Learner only carries the evidence they read. */

import { and, desc, eq, gte, type SQLWrapper } from "drizzle-orm";
import { db, schema } from "@/db";
import { practiceEvidence } from "@/lib/evidence";
import type { Chunk, ErrorRow, LearningProfile, RetrievalItem, Vocabulary } from "@/db/schema";

export type ChunkEvent = typeof schema.chunkEvents.$inferSelect;
export type ListeningMiss = typeof schema.listeningMisses.$inferSelect;
export type ContentHistoryRow = typeof schema.contentHistory.$inferSelect;
export type ReviewRow = typeof schema.reviewHistory.$inferSelect;
/** The evidence slice of a graded speaking/writing attempt. */
export interface AttemptRow {
  feedback: unknown;
  scores: unknown;
  createdAt: number;
}
export type AttemptKind = "speaking" | "writing";

/** How many graded attempts a decision looks at, per skill. */
export const ATTEMPT_WINDOW = 10;

export interface Learner {
  readonly userId: number;
  /** the learning-profile row (daily minutes, CEFR, target band) */
  profile(): Promise<LearningProfile | undefined>;
  /** every retrieval item, earliest due first (ties: id) */
  items(): Promise<RetrievalItem[]>;
  /** the personal expression bank (corpus rows excluded), id order */
  chunks(): Promise<Chunk[]>;
  /** the personal vocabulary, headword order */
  vocab(): Promise<Vocabulary[]>;
  /** the whole error bank, most-recurring first (ties: category, id) */
  errors(): Promise<ErrorRow[]>;
  /** the whole chunk-event ledger */
  events(): Promise<ChunkEvent[]>;
  listeningMisses(): Promise<ListeningMiss[]>;
  /** every content-history row (what was opened, when, how often), id order */
  contentHistory(): Promise<ContentHistoryRow[]>;
  /** review rows with createdAt ≥ sinceMs, oldest first. A wider window
   *  already loaded serves narrower windows. */
  reviews(sinceMs: number): Promise<ReviewRow[]>;
  /** the newest `limit` review rows, newest first */
  latestReviews(limit: number): Promise<ReviewRow[]>;
  /** createdAt of the newest review, null when the learner never reviewed */
  lastReviewAt(): Promise<number | null>;
  /** the newest ATTEMPT_WINDOW graded attempts of one kind, newest first */
  latestAttempts(kind: AttemptKind): Promise<AttemptRow[]>;
  recentObjectiveEvidence(): Promise<NonNullable<ReturnType<typeof practiceEvidence>>[]>;
  /** chunks with ≥1 successful retention check across the whole history */
  retainedChunkIds(): Promise<Set<number>>;
}

/** A userId (fresh pass) or an existing Learner (shared pass). */
export type LearnerRef = number | Learner;

export const asLearner = (ref: LearnerRef): Learner => (typeof ref === "number" ? learner(ref) : ref);

const sinceRows = <T extends { createdAt: number }>(rows: T[], sinceMs: number) =>
  rows.filter((r) => r.createdAt >= sinceMs);

/** Production adapter: every loader is one pinned query. */
export function learner(userId: number, loadedProfile?: LearningProfile): Learner {
  const mine = (table: { userId: unknown }) => eq(table.userId as unknown as SQLWrapper, userId);
  const once = <T>(load: () => Promise<T>) => {
    let pending: Promise<T> | undefined;
    return () => (pending ??= Promise.resolve(load()));
  };
  const attemptTable = (kind: AttemptKind) =>
    kind === "speaking" ? schema.speakingAttempts : schema.writingAttempts;

  const profile = once(async () => loadedProfile ??
    (await db.select().from(schema.learningProfiles).where(mine(schema.learningProfiles)).limit(1))[0]);
  const items = once(() =>
    db.select().from(schema.retrievalItems).where(mine(schema.retrievalItems))
      .orderBy(schema.retrievalItems.dueAt, schema.retrievalItems.id));
  const chunks = once(() =>
    db.select().from(schema.chunks).where(mine(schema.chunks)).orderBy(schema.chunks.id));
  const vocab = once(() =>
    db.select().from(schema.vocabularies).where(mine(schema.vocabularies)).orderBy(schema.vocabularies.headword));
  const errors = once(() =>
    db.select().from(schema.errors).where(mine(schema.errors))
      .orderBy(desc(schema.errors.occurrenceCount), schema.errors.category, schema.errors.id));
  const events = once(() => db.select().from(schema.chunkEvents).where(mine(schema.chunkEvents)));
  const listeningMisses = once(() =>
    db.select().from(schema.listeningMisses).where(mine(schema.listeningMisses)));
  const contentHistory = once(() =>
    db.select().from(schema.contentHistory).where(mine(schema.contentHistory)).orderBy(schema.contentHistory.id));

  let loaded: { since: number; rows: Promise<ReviewRow[]> } | null = null;
  const reviews = (sinceMs: number) => {
    if (!loaded || sinceMs < loaded.since) {
      loaded = {
        since: sinceMs,
        rows: Promise.resolve(db.select().from(schema.reviewHistory)
          .where(and(mine(schema.reviewHistory), gte(schema.reviewHistory.createdAt, sinceMs)))
          .orderBy(schema.reviewHistory.createdAt, schema.reviewHistory.id)),
      };
    }
    const w = loaded;
    return w.rows.then((rows) => (sinceMs === w.since ? rows : sinceRows(rows, sinceMs)));
  };
  const latestReviews = (() => {
    const memo = new Map<number, Promise<ReviewRow[]>>();
    return (limit: number) => {
      let p = memo.get(limit);
      if (!p) {
        p = Promise.resolve(db.select().from(schema.reviewHistory).where(mine(schema.reviewHistory))
          .orderBy(desc(schema.reviewHistory.createdAt)).limit(limit));
        memo.set(limit, p);
      }
      return p;
    };
  })();
  const lastReviewAt = once(async () => {
    const [row] = await db.select({ t: schema.reviewHistory.createdAt }).from(schema.reviewHistory)
      .where(mine(schema.reviewHistory)).orderBy(desc(schema.reviewHistory.createdAt)).limit(1);
    return row?.t ?? null;
  });
  const latestAttempts = (() => {
    const memo = new Map<AttemptKind, Promise<AttemptRow[]>>();
    return (kind: AttemptKind) => {
      let p = memo.get(kind);
      if (!p) {
        const t = attemptTable(kind);
        p = Promise.resolve(db.select({ feedback: t.feedback, scores: t.ieltsScores, createdAt: t.createdAt })
          .from(t).where(mine(t)).orderBy(desc(t.createdAt)).limit(ATTEMPT_WINDOW));
        memo.set(kind, p);
      }
      return p;
    };
  })();
  const practice = schema.ieltsAttempts;
  const recentObjectiveEvidence = once(async () => {
    const rows = await db.select({ responses: practice.responses, band: practice.band, score: practice.score })
      .from(practice).where(mine(practice)).orderBy(desc(practice.createdAt), desc(practice.id)).limit(30);
    return rows.flatMap((row) => practiceEvidence(row) ?? []);
  });
  const retainedChunkIds = once(async () => {
    const rows = await db
      .select({ itemId: schema.retrievalItems.itemId })
      .from(schema.reviewHistory)
      .innerJoin(schema.retrievalItems, eq(schema.retrievalItems.id, schema.reviewHistory.retrievalItemId))
      .where(and(
        eq(schema.reviewHistory.userId, userId),
        eq(schema.reviewHistory.mode, "retention_check"),
        eq(schema.reviewHistory.correct, 1),
        eq(schema.retrievalItems.itemType, "chunk"),
      ));
    return new Set(rows.map((r) => r.itemId));
  });

  return {
    userId, profile, items, chunks, vocab, errors, events, listeningMisses, contentHistory,
    reviews, latestReviews, lastReviewAt, latestAttempts, recentObjectiveEvidence, retainedChunkIds,
  };
}
