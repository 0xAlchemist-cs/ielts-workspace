import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { dailyMissions } from "@/db/schema";
import { computeFullProfile } from "@/server/services/learning-profile";
import { generateReviewQueue, type ReviewQueueEntry } from "@/server/services/retention";
import { getTrajectory } from "@/server/services/trajectory";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import { chooseFocus, rankByNeed } from "@/lib/focus-policy";
import { plural } from "@/lib/plural";
import type { MissionRationale } from "@/lib/types";

/* ── Adaptive Priority Engine ───────────────────────────────────────────────
 * Every mission decision is explainable. The engine computes 6 weighted
 * factors and outputs a rationale the user can read and audit.
 *
 * WHICH skill leads is decided by the pure focus policy (src/lib/focus-policy
 * — rankByNeed + chooseFocus, unit-tested without a database);
 * computeMissionDecision only gathers the evidence and decides the volume. */

export interface PriorityFactor {
  name: string;
  weight: number; // 0-1, how much this factor contributes
  rawScore: number; // 0-100
  weightedScore: number;
  detail: string;
}

export interface MissionDecision {
  primarySkill: "listening" | "reading" | "speaking" | "writing" | "retrieval";
  primarySubSkill: string;
  factors: PriorityFactor[];
  rationale: MissionRationale;
  retrievalItemIds: number[];
  targetChunkIds: number[];
  targetErrorIds: number[];
  recommendedLength: "quick" | "standard" | "deep";
}

const DAY = 86_400_000;

/** Daily length: the time budget first, then the engine's overall urgency —
 *  a screaming day (totalWeighted ≥ 70) earns one more level of practice; a
 *  15-minute day never exceeds quick however urgent. Pure — unit-tested. */
export function recommendLength(dailyMinutes: number, totalWeighted: number): "quick" | "standard" | "deep" {
  const levels = ["quick", "standard", "deep"] as const;
  let idx = dailyMinutes <= 15 ? 0 : dailyMinutes <= 40 ? 1 : 2;
  if (totalWeighted >= 70 && dailyMinutes > 15) idx = Math.min(2, idx + 1);
  return levels[idx];
}

export async function computeMissionDecision(
  ref: LearnerRef,
  /** the canonical queue, when the caller already built it (≥ 12 entries) */
  queue?: readonly ReviewQueueEntry[],
): Promise<MissionDecision> {
  const L = asLearner(ref);
  const now = Date.now();
  // ── Gather the evidence (one Learner pass) ──────────────────────────────
  const [fullProfile, items, reviews, errors, [lastMission], profile, trajectory] = await Promise.all([
    computeFullProfile(L),
    L.items(),
    L.latestReviews(20),
    L.errors(),
    db.select({ date: dailyMissions.date, plan: dailyMissions.plan }).from(dailyMissions)
      .where(eq(dailyMissions.userId, L.userId)).orderBy(desc(dailyMissions.createdAt)).limit(1),
    L.profile(),
    getTrajectory(L.userId, 30),
  ]);
  const dailyMinutes = profile?.dailyMinutes ?? 45;
  const errorPatterns = fullProfile.errorPatterns;
  const dueItems = items.filter((i) => i.dueAt <= now + DAY).slice(0, 20);
  const activeErrors = errors.filter((e) => e.status !== "resolved").slice(0, 5);
  const recentReviews = reviews.filter((r) => r.createdAt > now - 7 * DAY);
  const lastPlan = lastMission?.plan as { rationale?: { primaryFocus?: { skill?: string } } } | null;
  const lastSkill = lastPlan?.rationale?.primaryFocus?.skill;

  // ── Factor 1: Weakness (from learning profile) — weight 0.30 ────────────
  // weakest.score === null means "no VERIFIED evidence yet": the weakness
  // factor goes neutral (50) instead of pretending 100 − 0 = max weakness.
  const weakest = fullProfile.weakestLink;
  const weakestScore = typeof weakest.score === "number" ? weakest.score : 50;
  const weaknessScore = 100 - weakestScore;
  const weaknessFactor: PriorityFactor = {
    name: "Weakness",
    weight: 0.30,
    rawScore: weaknessScore,
    weightedScore: weaknessScore * 0.30,
    detail: typeof weakest.score === "number"
      ? `${weakest.skill} → ${weakest.subSkill} scored ${weakest.score}/100. ${weakest.evidence}`
      : `${weakest.skill} → ${weakest.subSkill}: ${weakest.evidence}`,
  };

  // ── Factor 2: Error Risk (from error patterns) — weight 0.25 ───────────
  const highSeverityCount = errorPatterns.filter((p) => p.severity === "high").length;
  const totalErrorOccurrences = errorPatterns.reduce((a, p) => a + p.occurrences, 0);
  const errorRiskScore = Math.min(100, totalErrorOccurrences * 8 + highSeverityCount * 20);
  const errorRiskFactor: PriorityFactor = {
    name: "Error Risk",
    weight: 0.25,
    rawScore: errorRiskScore,
    weightedScore: errorRiskScore * 0.25,
    detail: totalErrorOccurrences > 0
      ? `${errorPatterns.length} recurring patterns (${totalErrorOccurrences} total occurrences, ${highSeverityCount} high-severity). Top: "${errorPatterns[0]?.label ?? "none"}"`
      : "No recurring error patterns — clean slate.",
  };

  // ── Factor 3: Retrieval Urgency (from SM-2 due dates) — weight 0.20 ────
  const overdueCount = dueItems.filter((i) => i.dueAt <= now).length;
  const dueSoonCount = dueItems.length - overdueCount;
  const urgencyScore = Math.min(100, overdueCount * 15 + dueSoonCount * 5);
  const urgencyFactor: PriorityFactor = {
    name: "Retrieval Urgency",
    weight: 0.20,
    rawScore: urgencyScore,
    weightedScore: urgencyScore * 0.20,
    detail: `${plural(overdueCount, "item")} overdue, ${dueSoonCount} due within 24h. Forgetting curve decay active.`,
  };

  // ── Factor 4: IELTS Relevance — weight 0.15 ─────────────────────────────
  // No attempts this week is no evidence either way. It used to score as 0%
  // accuracy — the worst possible week — for a learner who simply had not
  // reviewed yet. Neutral 50, the same rule the weakness factor follows.
  const weekFailures = recentReviews.filter((r) => r.correct === 0).length;
  const recentAccuracy = recentReviews.length
    ? Math.round((recentReviews.filter((r) => r.correct === 1).length / recentReviews.length) * 100)
    : 0;
  const ieltsScore = recentReviews.length ? Math.max(0, 100 - recentAccuracy) : 50;
  const ieltsFactor: PriorityFactor = {
    name: "IELTS Relevance",
    weight: 0.15,
    rawScore: ieltsScore,
    weightedScore: ieltsScore * 0.15,
    detail: recentReviews.length
      ? `Recent accuracy: ${recentAccuracy}% (${plural(recentReviews.length, "attempt")}, ${plural(weekFailures, "failure")} this week).`
      : "No retrieval attempts this week — neutral until there is evidence.",
  };

  // ── Factor 5: Transfer Value (cross-module items) — weight 0.10 ─────────
  const lowTransferChunks = dueItems.filter((i) => i.learningState?.state === "retrieval" || i.learningState?.state === "usage");
  const transferScore = Math.min(100, lowTransferChunks.length * 20);
  const transferFactor: PriorityFactor = {
    name: "Transfer Value",
    weight: 0.10,
    rawScore: transferScore,
    weightedScore: transferScore * 0.10,
    detail: `${plural(lowTransferChunks.length, "item")} ready for transfer (at retrieval/usage state but not yet transferred).`,
  };

  // ── Factor 6: Time Decay (items not seen recently) — weight 0.10 ────────
  const staleItems = dueItems.filter((i) => {
    if (!i.learningState?.lastProductionAt && !i.learningState?.lastContextualAt) return false;
    const lastSeen = Math.max(i.learningState.lastProductionAt ?? 0, i.learningState.lastContextualAt ?? 0);
    return now - lastSeen > 3 * DAY;
  });
  const decayScore = Math.min(100, staleItems.length * 25);
  const decayFactor: PriorityFactor = {
    name: "Time Decay",
    weight: 0.10,
    rawScore: decayScore,
    weightedScore: decayScore * 0.10,
    detail: staleItems.length > 0
      ? `${plural(staleItems.length, "item")} not produced in 3+ days — memory traces fading.`
      : "All items recently exercised.",
  };

  // ── Trajectory feedback: which skill leads, and whether it is flat ──────
  const focus = chooseFocus({
    standings: rankByNeed(fullProfile),
    last: lastSkill ? { skill: String(lastSkill).toLowerCase(), date: lastMission!.date } : null,
    plateau: new Set(trajectory.plateau.map((p) => p.skill.toLowerCase())),
    accelerating: new Set(trajectory.acceleration.map((a) => a.skill.toLowerCase())),
  });
  // A plateaued focus skill raises the retrieval urgency: same area, new format
  if (focus.plateaued) {
    urgencyFactor.rawScore = Math.min(100, urgencyFactor.rawScore + 20);
    urgencyFactor.weightedScore = urgencyFactor.rawScore * urgencyFactor.weight;
    urgencyFactor.detail += ` [Plateau detected: ${focus.skill} flat for 14 days — format change needed.]`;
  }

  // ── Normalize factor weights to exactly 100%, then let overall urgency
  // co-decide the day's length. The declared shares are relative magnitudes
  // (they historically summed to 110%); the rationale UI displays both weight
  // and weightedScore, so both must live on a true 0-1 scale. ──────────────
  const factors = [weaknessFactor, errorRiskFactor, urgencyFactor, ieltsFactor, transferFactor, decayFactor];
  const weightSum = factors.reduce((a, f) => a + f.weight, 0);
  for (const f of factors) {
    f.weight = f.weight / weightSum;
    f.weightedScore = f.rawScore * f.weight;
  }
  const totalWeighted = factors.reduce((a, f) => a + f.weightedScore, 0);

  // ── Length recommendation ────────────────────────────────────────────────
  const recommendedLength = recommendLength(dailyMinutes, totalWeighted);

  // ── Select retrieval items (step-03: canonical queue is the single
  // source of WHICH items, in WHICH order). The engine keeps only the
  // VOLUME decision: recommendedLength → 5/8/12. ──────────────────────────
  const canonicalCount = recommendedLength === "quick" ? 5 : recommendedLength === "standard" ? 8 : 12;
  const canonicalQueue = queue ? queue.slice(0, canonicalCount) : await generateReviewQueue(L, canonicalCount);
  const retrievalItemIds = canonicalQueue.map((q) => q.retrievalItemId);

  // ── Select target chunks: the chunk entities behind the same canonical
  // queue (deep-study anchors must be items the queue deems reviewable) ──
  const targetChunkIds = canonicalQueue
    .filter((q) => q.itemType === "chunk")
    .map((q) => q.itemId)
    .slice(0, 4);

  const targetErrorIds = activeErrors.slice(0, 3).map((e) => e.id);

  // ── Compose rationale ────────────────────────────────────────────────────
  const urgentItems: string[] = [];
  if (overdueCount > 0) urgentItems.push(`${plural(overdueCount, "item")} overdue for retrieval`);
  if (highSeverityCount > 0) urgentItems.push(`${plural(highSeverityCount, "high-severity error pattern")} active`);
  const failedItems = dueItems.filter((i) => i.failCount >= 2);
  if (failedItems.length > 0) urgentItems.push(`${plural(failedItems.length, "item")} with repeated retrieval failures`);

  const rationale: MissionRationale = {
    headline: `Focus: ${focus.skill} → ${focus.subSkill}. ` +
      (urgentItems.length > 0
        ? `Urgent: ${urgentItems[0]}.`
        : "Maintaining steady progress across all skills."),
    factors,
    primaryFocus: { skill: focus.skill, subSkill: focus.subSkill, score: focus.score },
    ...(focus.note ? { diversityNote: focus.note } : {}),
    urgentItems,
  };

  return {
    primarySkill: focus.skill,
    primarySubSkill: focus.subSkill,
    factors,
    rationale,
    retrievalItemIds,
    targetChunkIds,
    targetErrorIds,
    recommendedLength,
  };
}
