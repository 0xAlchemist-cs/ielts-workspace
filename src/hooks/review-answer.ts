"use client";

import { useRef, useState } from "react";
import type { ReviewMode } from "@/lib/types";
import { z } from "zod";

const answerSchema = z.object({
  quality: z.union([z.literal(0), z.literal(3), z.literal(5)]),
  correct: z.boolean(),
  verdict: z.string(),
  targetAnswer: z.string(),
  missingPieces: z.array(z.string()),
  isMock: z.boolean(),
  intervalDays: z.number(),
  retentionScore: z.number(),
  strength: z.number(),
  category: z.enum(["retention_check", "standard"]),
  isRetentionCheck: z.boolean(),
  forgettingDetected: z.boolean(),
  retryAttemptId: z.uuid().optional(),
});

export type ReviewAnswer = z.infer<typeof answerSchema>;

export function useReviewAnswer() {
  const issued = useRef<{ itemId: number; attempt: Promise<string> } | null>(null);
  const [error, setError] = useState<{ en: string; zh: string } | null>(null);

  async function submit(retrievalItemId: number, response: string, card?: { attemptId: string; mode: ReviewMode }): Promise<ReviewAnswer | null> {
    setError(null);
    const headers = { "Content-Type": "application/json" };
    let attemptId = card?.attemptId;
    try {
      if (!attemptId) {
        if (issued.current?.itemId !== retrievalItemId) {
          const attempt = fetch("/api/review/queue", {
            method: "POST", headers, body: JSON.stringify({ retrievalItemId }), signal: AbortSignal.timeout(15_000),
          }).then(async (res) => {
            if (!res.ok) throw new Error("Unable to issue a practice card");
            const entry = z.object({ attemptId: z.uuid() }).parse(await res.json());
            return entry.attemptId;
          });
          issued.current = { itemId: retrievalItemId, attempt };
        }
        attemptId = await issued.current.attempt;
      }
      const res = await fetch("/api/review/answer", {
        method: "POST", headers, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ retrievalItemId, mode: card?.mode ?? "production", response, attemptId }),
      });
      if (res.ok) return answerSchema.parse(await res.json());
      if (res.status === 409 || res.status === 404) {
        setError({ en: "This card was already submitted or is no longer available. Reload for a fresh card.", zh: "这张卡已提交或不可用，请刷新后重新练习。" });
        return null;
      }
    } catch {
      if (!attemptId) issued.current = null;
    }
    setError({ en: "Could not confirm the answer was saved. Try this answer again.", zh: "未能确认作答已保存，请重试本次作答。" });
    return null;
  }

  return { submit, error };
}
