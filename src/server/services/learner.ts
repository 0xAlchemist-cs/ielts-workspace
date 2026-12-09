
import { and, desc, eq, gte, type SQLWrapper } from "drizzle-orm";
import { db, schema } from "@/db";
import { practiceEvidence } from "@/lib/evidence";
import type { Chunk, ErrorRow, LearningProfile, RetrievalItem, Vocabulary } from "@/db/schema";

export type ChunkEvent = typeof schema.chunkEvents.$inferSelect;
export type ListeningMiss = typeof schema.listeningMisses.$inferSelect;
export type ContentHistoryRow = typeof schema.contentHistory.$inferSelect;
export type ReviewRow = typeof schema.reviewHistory.$inferSelect;
export interface AttemptRow {
  feedback: unknown;
  scores: unknown;
  createdAt: number;
}
export type AttemptKind = "speaking" | "writing";

export const ATTEMPT_WINDOW = 10;

export interface Learner {
  readonly userId: number;
  profile(): Promise<LearningProfile | undefined>;
  items(): Promise<RetrievalItem[]>;
  chunks(): Promise<Chunk[]>;
  vocab(): Promise<Vocabulary[]>;
  errors(): Promise<ErrorRow[]>;
  events(): Promise<ChunkEvent[]>;
  listeningMisses(): Promise<ListeningMiss[]>;
  /** every content-history row (what was opened, when, how often), id order */
  contentHistory(): Promise<ContentHistoryRow[]>;
  /** review rows with createdAt ≥ sinceMs, oldest first. A wider window
   *  already loaded serves narrower windows. */
  reviews(sinceMs: number): Promise<ReviewRow[]>;
  latestReviews(limit: number): Promise<ReviewRow[]>;
  lastReviewAt(): Promise<number | null>;
  latestAttempts(kind: AttemptKind): Promise<AttemptRow[]>;
  recentObjectiveEvidence(): Promise<NonNullable<ReturnType<typeof practiceEvidence>>[]>;
  /** chunks with ≥1 successful retention check across the whole history */
  retainedChunkIds(): Promise<Set<number>>;
}

export type LearnerRef = number | Learner;

export const asLearner = (ref: LearnerRef): Learner => (typeof ref === "number" ? learner(ref) : ref);

const sinceRows = <T extends { createdAt: number }>(rows: T[], sinceMs: number) =>
  rows.filter((r) => r.createdAt >= sinceMs);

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
