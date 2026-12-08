import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { and, eq, lt } from "drizzle-orm";
import { db } from "@/db";
import { errors as errorsT, retrievalItems, wrongPracticeLog, wrongPracticeSessions } from "@/db/schema";
import { getProvider } from "@/lib/ai";
import { mockDrills } from "@/lib/ai/mock-drills";
import type { DrillSet } from "@/lib/types";
import { ensureRetrievalItem } from "./retrieval";
import { writeRetentionReview } from "./retention";

export interface WrongPracticeStart {
  ok: true;
  sessionId: string;
  errorId: number;
  /** the mistake being practised (wrong form is the subject — fine to show) */
  wrongForm: string;
  category: string;
  why: { en: string; zh: string };
  recall: { context: string; scene: string };
  transfer: { context: string; scene: string };
  isMock: boolean;
}

export type WrongPracticeSubmitResult =
  | {
      ok: true;
      stage: "retrieval" | "transfer";
      result: "correct" | "partial" | "incorrect";
      quality: 0 | 3 | 5;
      verdict: string;
      /** revealed only after grading */
      targetAnswer: string;
      next: "transfer" | "done" | "review-queue";
    }
  | { ok: false; code: "NOT_FOUND" | "SESSION_NOT_ISSUED" | "SESSION_MISMATCH" | "DUPLICATE_STAGE" | "STAGE_ORDER" | "GRADING_FAILED"; message: string };

function describeSource(err: typeof errorsT.$inferSelect): { source: string; sourceQuestion: string | null; why: { en: string; zh: string } } {
  const qMatch = (err.explanation ?? "").match(/\bQ(\d{1,2})\b/);
  const sourceQuestion = qMatch ? `Q${qMatch[1]}` : null;
  if ((err.sourceModule ?? "").startsWith("ieltscb")) {
    return {
      source: "IELTSCB report",
      sourceQuestion,
      why: {
        en: `You missed this in your recent IELTS reading practice${sourceQuestion ? ` (${sourceQuestion})` : ""} — now check whether you can produce the correct form from memory, then use it in a new context.`,
        zh: `你在最近的雅思阅读练习里错过了它${sourceQuestion ? `（${sourceQuestion}）` : ""}——现在检验你能否凭记忆产出正确形式，再换一个语境用一次。`,
      },
    };
  }
  const n = err.occurrenceCount;
  return {
    source: "Error Bank",
    sourceQuestion,
    why: {
      en: `This mistake has come back ${n > 1 ? `${n} times` : "before"} — check whether you can produce the correct form from memory, then use it in a new context.`,
      zh: `这个错误已出现${n > 1 ? ` ${n} 次` : "过"}——检验你能否凭记忆产出正确形式，再换一个语境用一次。`,
    },
  };
}

/** Start a practice session: loads the error (user-scoped → exam isolation is
 *  automatic: a CET user can never address an IELTS user's error), generates
 *  two fresh contexts via the drills prompt, issues a session id. */
export async function startWrongPractice(userId: number, errorId: number): Promise<WrongPracticeStart | { ok: false; code: "NOT_FOUND"; message: string }> {
  const [err] = await db
    .select()
    .from(errorsT)
    .where(and(eq(errorsT.id, errorId), eq(errorsT.userId, userId)))
    .limit(1);
  if (!err) return { ok: false, code: "NOT_FOUND", message: "Error not found for this learner." };

  await ensureRetrievalItem(userId, "error", err.id);

  const input = {
    wrongForm: err.wrongForm,
    correctForm: err.correctForm,
    category: err.category,
    explanation: err.explanation ?? undefined,
  };
  const provider = await getProvider();
  const set: DrillSet = provider.drills ? await provider.drills(input) : mockDrills(input);
  const items = set.items.filter((d) => d.context && d.answer);
  if (items.length < 2) {
    const fallback = mockDrills(input);
    items.push(...fallback.items.slice(0, 2 - items.length));
  }

  const { why } = describeSource(err);
  // issue-then-use: persist the session so a later submission can prove the
  // id was really issued (to THIS learner, for THIS error); sweep this
  // learner's stale sessions (>24h) while we're here
  const sessionId = randomUUID();
  await db
    .delete(wrongPracticeSessions)
    .where(and(
      eq(wrongPracticeSessions.userId, userId),
      lt(wrongPracticeSessions.createdAt, Date.now() - 24 * 3_600_000),
    ));
  await db.insert(wrongPracticeSessions).values({ sessionId, userId, errorId: err.id });
  return {
    ok: true,
    sessionId,
    errorId: err.id,
    wrongForm: err.wrongForm,
    category: err.category,
    why,
    recall: { context: items[0].context, scene: items[0].scene },
    transfer: { context: items[1].context, scene: items[1].scene },
    isMock: set.isMock === true,
  };
}

export async function submitWrongPractice(
  userId: number,
  sessionId: string,
  errorId: number,
  stage: "retrieval" | "transfer",
  response: string,
): Promise<WrongPracticeSubmitResult> {
  try {
    return db.transaction((tx): WrongPracticeSubmitResult => {
      const err = tx.select().from(errorsT)
        .where(and(eq(errorsT.id, errorId), eq(errorsT.userId, userId))).get();
      if (!err) return { ok: false, code: "NOT_FOUND", message: "Error not found for this learner." };

      const issued = tx.select().from(wrongPracticeSessions)
        .where(and(eq(wrongPracticeSessions.sessionId, sessionId), eq(wrongPracticeSessions.userId, userId))).get();
      if (!issued || Date.now() - issued.createdAt > 24 * 3_600_000) {
        return { ok: false, code: "SESSION_NOT_ISSUED", message: "Practice session missing or expired — start a new one." };
      }
      if (issued.errorId !== errorId) return { ok: false, code: "SESSION_MISMATCH", message: "This session belongs to a different mistake." };

      const stages = tx.select({ stage: wrongPracticeLog.practiceType, result: wrongPracticeLog.result })
        .from(wrongPracticeLog).where(eq(wrongPracticeLog.sessionId, sessionId)).all();
      if (stages.some((entry) => entry.stage === stage)) {
        return { ok: false, code: "DUPLICATE_STAGE", message: "This stage was already submitted in this session." };
      }
      if (stage === "transfer" && !stages.some((entry) =>
        entry.stage === "retrieval" && (entry.result === "correct" || entry.result === "partial"))) {
        return { ok: false, code: "STAGE_ORDER", message: "Recall must succeed in this session before transfer." };
      }

      const item = tx.select().from(retrievalItems)
        .where(and(eq(retrievalItems.userId, userId), eq(retrievalItems.itemType, "error"), eq(retrievalItems.itemId, errorId))).get();
      if (!item) return { ok: false, code: "NOT_FOUND", message: "No retrieval item for this error." };

      const mode = stage === "retrieval" ? "production" : "context_transfer";
      const graded = writeRetentionReview(tx, item, { ...err, itemType: "error" }, mode, response);

      const result = graded.quality === 5 ? "correct" : graded.quality >= 3 ? "partial" : "incorrect";
      const { source, sourceQuestion } = describeSource(err);
      tx.insert(wrongPracticeLog).values({
        userId, sessionId, errorId, source, sourceQuestion, practiceType: stage, result, quality: graded.quality,
      }).run();
      return {
        ok: true, stage, result, quality: graded.quality, verdict: graded.verdict, targetAnswer: graded.targetAnswer,
        next: stage === "transfer" ? "done" : graded.quality >= 3 ? "transfer" : "review-queue",
      };
    }, { behavior: "immediate" });
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error;
    return { ok: false, code: "GRADING_FAILED", message: "Practice was not saved. Try this stage again." };
  }
}
