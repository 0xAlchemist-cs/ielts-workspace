import Database from "better-sqlite3";
import { NextResponse } from "next/server";
import { getUserIdOrNull } from "@/server/current-user";
import { submitRetentionReview } from "@/server/services/retention";
import { consumeServedReview, peekServedReview, recordServedReview } from "@/server/services/served-review";
import { badRequest, readJsonBody } from "@/lib/request";
import type { ReviewMode } from "@/lib/types";

const REVIEW_MODES: readonly ReviewMode[] = [
  "recognition", "cued_recall", "production", "cloze", "context_transfer", "audio_retrieval", "retention_check",
];
const MAX_RESPONSE_CHARS = 2_000;

export async function POST(req: Request) {
  const userId = await getUserIdOrNull();
  if (!userId) return NextResponse.json({ error: "no user" }, { status: 401 });
  const body = await readJsonBody<{
    retrievalItemId?: unknown;
    mode?: unknown;
    response?: unknown;
    attemptId?: unknown;
  }>(req);
  const itemId = body?.retrievalItemId;
  if (typeof itemId !== "number" || !Number.isInteger(itemId) || itemId <= 0) {
    return badRequest("retrievalItemId must be a positive integer");
  }
  const mode = REVIEW_MODES.find((value) => value === body?.mode);
  if (!mode) return badRequest(`mode required (one of: ${REVIEW_MODES.join(", ")})`);
  const response = body?.response === undefined ? "" : body.response;
  if (typeof response !== "string" || response.trim().length > MAX_RESPONSE_CHARS) {
    return badRequest(`response must be a string of at most ${MAX_RESPONSE_CHARS} characters`);
  }
  const attemptId = body?.attemptId;
  if (typeof attemptId !== "string" || attemptId.length !== 36) {
    return badRequest("A served review attempt is required", 409);
  }
  const served = peekServedReview(attemptId);
  if (!served || served.userId !== userId || served.retrievalItemId !== itemId || served.mode !== mode) {
    return badRequest("This attempt was already submitted or is not available for this card", 409);
  }

  try {
    const result = submitRetentionReview(userId, itemId, mode, response.trim());
    if (!result) return badRequest("item not found", 404);
    consumeServedReview(attemptId);
    const retryAttemptId = served.canRetryProduction && result.quality < 5
      ? recordServedReview(userId, itemId, "production")
      : undefined;
    return NextResponse.json({ ...result, retryAttemptId });
  } catch (error) {
    if (!(error instanceof Database.SqliteError)) throw error;
    return badRequest("Review was not saved. Try this answer again.", 500);
  }
}
