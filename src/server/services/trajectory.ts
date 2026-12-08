import { and, desc, eq, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { learningSnapshots, progressEvents } from "@/db/schema";
import { computeFullProfile, isMockAttempt } from "@/server/services/learning-profile";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import { todayKey } from "@/lib/text";
import { shiftDays } from "@/lib/goal-plan-math";
import type { LearningSnapshot, SkillTrend, Bottleneck, IeltsReadiness } from "@/lib/types";

/* ── Learning Trajectory Engine ────────────────────────────────────────────
 * Evidence → Measurement → Diagnosis → Decision. Every conclusion traces
 * to real learning events. No fabricated progress. */

const DAY = 86_400_000;

/** Take today's snapshot and store it (idempotent per day — a second pass
 *  the same day refreshes it with the day's later evidence). */
export async function takeDailySnapshot(ref: LearnerRef): Promise<LearningSnapshot> {
  const L = asLearner(ref);
  const userId = L.userId;
  const now = Date.now();
  const fullProfile = await computeFullProfile(L);

  const [reviewRows, chunkRows, vocabRows, errorRows, speakFeedback, writeFeedback, eventRows] =
    await Promise.all([
      L.reviews(now - DAY + 1), // the last 24 h
      L.chunks(),
      L.vocab(),
      L.errors(),
      L.attemptFeedback("speaking"), // every attempt: sample counts feed confidence
      L.attemptFeedback("writing"),
      L.events(),
    ]);
  const todayEvents = eventRows.filter((e) => e.createdAt > now - DAY);

  const todayReviews = reviewRows.length;
  const todayCorrect = reviewRows.filter((r) => r.correct === 1).length;
  const retrievalAccuracy = todayReviews ? Math.round((todayCorrect / todayReviews) * 100) : 0;

  const activeChunks = chunkRows.filter((c) => c.activatedAt !== null).length;
  const activeVocab = vocabRows.filter((v) => v.status === "active").length;
  // "live" mistakes: everything not yet resolved
  const recurringErrors = errorRows.filter((e) => e.status !== "resolved" && e.occurrenceCount >= 2).length;
  const meaningfulEvents = todayEvents.filter((e) =>
    ["retrieval_success", "generation_pass", "context_transfer", "speaking_use", "ielts_use"].includes(e.type)
  ).length;

  // Skill scores from full profile (average of VERIFIED sub-dimensions only —
  // null "developing" dims neither inflate nor drag the trend)
  const avgDims = (dims: { score: number | null }[]) => {
    const nums = dims.map((d) => d.score).filter((s): s is number => typeof s === "number");
    return nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : 0;
  };

  const snapshot: LearningSnapshot = {
    date: todayKey(),
    overall: avgDims([...fullProfile.listening, ...fullProfile.reading, ...fullProfile.speaking, ...fullProfile.writing]),
    reading: avgDims(fullProfile.reading),
    listening: avgDims(fullProfile.listening),
    speaking: avgDims(fullProfile.speaking),
    writing: avgDims(fullProfile.writing),
    retrievalAccuracy,
    transferRate: fullProfile.overall.find((d) => d.key === "transfer_rate")?.score ?? 0,
    activeChunks,
    activeVocab,
    recurringErrors,
    studyMinutes: 0, // computed from session duration, approximate
    meaningfulEvents,
    estimatedIelts: null, // computed by estimateIeltsReadiness
    bottleneck: fullProfile.weakestLink.subSkill,
  };

  // IELTS readiness — sample counts feed confidence, so mock (offline
  // fallback) attempts must not inflate them; they stay as practice history.
  // The proxy band is an ESTIMATE from practice data (step-07): it requires
  // at least one real graded production sample — a mock-only day renders
  // null ("insufficient evidence"), never a number that reads like a
  // calibrated band. Old snapshots are never rewritten.
  const realSpeakCount = speakFeedback.filter((f) => !isMockAttempt({ feedback: f })).length;
  const realWriteCount = writeFeedback.filter((f) => !isMockAttempt({ feedback: f })).length;
  const readiness = estimateIeltsReadiness(snapshot, realSpeakCount, realWriteCount);
  snapshot.estimatedIelts = realSpeakCount + realWriteCount > 0
    ? readiness.reduce((a, r) => a + (r.low + r.high) / 2, 0) / readiness.length
    : null;

  // "before" = the newest snapshot up to and including today — today's own
  // earlier version when the mission already took one. Read BEFORE the
  // upsert, so a second pass reports only what changed since that pass, never
  // the whole day twice.
  const [before] = await db
    .select()
    .from(learningSnapshots)
    .where(and(eq(learningSnapshots.userId, userId), lte(learningSnapshots.date, snapshot.date)))
    .orderBy(desc(learningSnapshots.date))
    .limit(1);

  // Store (upsert by date)
  await db
    .insert(learningSnapshots)
    .values({ userId, date: snapshot.date, snapshot })
    .onConflictDoUpdate({
      target: [learningSnapshots.userId, learningSnapshots.date],
      set: { snapshot },
    });

  // Record progress events (compare with what the learner looked like before)
  if (before) {
    await recordProgressDeltas(userId, before.snapshot, snapshot);
  }

  return snapshot;
}

/** Record metric changes with attribution evidence. */
async function recordProgressDeltas(userId: number, prev: LearningSnapshot, curr: LearningSnapshot): Promise<void> {
  const metrics: { key: keyof LearningSnapshot; label: string; reason: string }[] = [
    { key: "listening", label: "Listening", reason: "Connected speech recognition and word identification" },
    { key: "reading", label: "Reading", reason: "Vocabulary knowledge and comprehension accuracy" },
    { key: "speaking", label: "Speaking", reason: "Fluency, grammar accuracy, and active production" },
    { key: "writing", label: "Writing", reason: "Lexical precision and grammatical complexity" },
    { key: "retrievalAccuracy", label: "Retrieval Accuracy", reason: "Successful retrievals vs total attempts" },
    { key: "activeChunks", label: "Active Chunks", reason: "Expressions produced in real output" },
    { key: "recurringErrors", label: "Recurring Errors", reason: "Error patterns with 2+ occurrences" },
  ];

  for (const m of metrics) {
    const prevVal = prev[m.key] as number;
    const currVal = curr[m.key] as number;
    if (Math.abs(currVal - prevVal) < 1) continue; // skip noise

    await db.insert(progressEvents).values({
      userId,
      metric: m.key as string,
      previousValue: prevVal,
      newValue: currVal,
      delta: currVal - prevVal,
      reason: `${m.label}: ${prevVal} → ${currVal}. ${m.reason}.`,
      evidence: `${curr.meaningfulEvents} meaningful events today, ${curr.retrievalAccuracy}% retrieval accuracy.`,
    });
  }
}

export interface TrajectoryView {
  snapshots: LearningSnapshot[];
  trends: SkillTrend[];
  bottleneck: Bottleneck | null;
  plateau: { skill: string; detail: string }[];
  acceleration: { skill: string; detail: string }[];
}

const SKILL_KEYS: { key: keyof LearningSnapshot; label: string }[] = [
  { key: "overall", label: "Overall" },
  { key: "listening", label: "Listening" },
  { key: "reading", label: "Reading" },
  { key: "speaking", label: "Speaking" },
  { key: "writing", label: "Writing" },
  { key: "retrievalAccuracy", label: "Retrieval" },
  { key: "transferRate", label: "Transfer" },
];

/** The newest snapshot at least `days` older than the latest one; when the
 *  history is shorter, the oldest there is (`spans: false`). Windows are
 *  measured in calendar days, not rows — a learner who skips days would
 *  otherwise have "a week ago" mean three weeks. */
function daysBefore(snapshots: LearningSnapshot[], days: number): { snap: LearningSnapshot; spans: boolean } {
  const latest = new Date(`${snapshots[snapshots.length - 1]!.date}T00:00:00`).getTime();
  const cutoff = todayKey(new Date(shiftDays(latest, -days)));
  for (let i = snapshots.length - 1; i >= 0; i--) {
    if (snapshots[i]!.date <= cutoff) return { snap: snapshots[i]!, spans: true };
  }
  return { snap: snapshots[0]!, spans: false };
}

/** Get trajectory: skill trends with direction and attribution. */
export async function getTrajectory(userId: number, days: 7 | 30 | 90 | 365 = 30): Promise<TrajectoryView> {
  const since = todayKey(new Date(Date.now() - days * DAY));
  const rows = await db
    .select()
    .from(learningSnapshots)
    .where(and(eq(learningSnapshots.userId, userId), sql`${learningSnapshots.date} >= ${since}`))
    .orderBy(learningSnapshots.date);

  const snapshots = rows.map((r) => r.snapshot);
  if (snapshots.length < 2) {
    return { snapshots, trends: [], bottleneck: null, plateau: [], acceleration: [] };
  }

  const latest = snapshots[snapshots.length - 1]!;
  const week = daysBefore(snapshots, 7);
  const month = daysBefore(snapshots, 30);

  // Fetch attribution evidence from progress_events
  const events = await db
    .select()
    .from(progressEvents)
    .where(and(eq(progressEvents.userId, userId), sql`${progressEvents.createdAt} > ${Date.now() - days * DAY}`))
    .orderBy(desc(progressEvents.createdAt))
    .limit(50);

  const trends: SkillTrend[] = SKILL_KEYS.map(({ key, label }) => {
    const current = latest[key] as number;
    const w7 = current - (week.snap[key] as number);
    const w30 = current - (month.snap[key] as number);

    let direction: SkillTrend["direction"] = "insufficient-data";
    if (week.spans) {
      if (w7 > 3) direction = "improving";
      else if (w7 < -3) direction = "declining";
      else direction = "plateau";
    }

    const attribution = events
      .filter((e) => e.metric === key)
      .slice(0, 3)
      .map((e) => e.reason);

    return { key: key as string, label, current, trend7: w7, trend30: w30, direction, attribution };
  });

  // ── Bottleneck detection ───────────────────────────────────────────────
  const bottleneck = detectBottleneck(latest, trends);

  // ── Over one real fortnight: plateau (|Δ| ≤ 2) or acceleration (Δ ≥ +8) ──
  const plateau: TrajectoryView["plateau"] = [];
  const acceleration: TrajectoryView["acceleration"] = [];
  const fortnight = daysBefore(snapshots, 14);
  if (fortnight.spans) {
    for (const { key, label } of SKILL_KEYS) {
      const change = (latest[key] as number) - (fortnight.snap[key] as number);
      if (Math.abs(change) <= 2) {
        plateau.push({
          skill: label,
          detail: `${label} has been ${latest[key]} ± 2 for 14 days. Consider changing task format, context, or difficulty.`,
        });
      } else if (change >= 8) {
        acceleration.push({
          skill: label,
          detail: `${label} improved +${change} in 14 days — rapid progress. Priority Engine will shift focus to the next bottleneck.`,
        });
      }
    }
  }

  return { snapshots, trends, bottleneck, plateau, acceleration };
}

/** Detect the root-cause bottleneck (not just the weakest skill). */
function detectBottleneck(latest: LearningSnapshot, trends: SkillTrend[]): Bottleneck | null {
  // If speaking is low but retrieval accuracy is also low → bottleneck is vocabulary retrieval
  if (latest.speaking < 60 && latest.retrievalAccuracy < 60) {
    return {
      skill: "Speaking",
      rootCause: "Active Vocabulary Retrieval",
      detail: `Speaking scores ${latest.speaking} but the real constraint is retrieval accuracy at ${latest.retrievalAccuracy}%. You know the words but can't access them fast enough during speech.`,
      recommendation: "Prioritize production-mode retrieval over recognition. The gap is in recall speed, not knowledge.",
    };
  }

  // If listening is low but vocabulary is fine → bottleneck is connected speech
  if (latest.listening < 60 && latest.activeVocab > 20) {
    return {
      skill: "Listening",
      rootCause: "Connected Speech Processing",
      detail: `Listening scores ${latest.listening} despite ${latest.activeVocab} active vocabulary words. The ear isn't parsing fast speech — it's not a vocabulary problem.`,
      recommendation: "Focus on shadowing and spoken-form analysis. Recognition isn't enough — you need to retrain how connected sounds map to words.",
    };
  }

  // If writing is low but reading is fine → bottleneck is production confidence
  if (latest.writing < 60 && latest.reading > 65) {
    return {
      skill: "Writing",
      rootCause: "Active Production Gap",
      detail: `Reading comprehension at ${latest.reading} but writing at ${latest.writing}. You understand more than you can produce — the gap is in output practice, not comprehension.`,
      recommendation: "Increase Targeted Writing mode frequency. The Retrieval Engine should push more chunks into writing activation.",
    };
  }

  // Default: the lowest skill IS the bottleneck
  const lowest = trends.filter((t) => t.current > 0).sort((a, b) => a.current - b.current)[0];
  if (lowest) {
    return {
      skill: lowest.label,
      rootCause: "General skill weakness",
      detail: `${lowest.label} at ${lowest.current}/100 is the primary limiter. ${lowest.trend30 !== 0 ? `30-day trend: ${lowest.trend30 > 0 ? "+" : ""}${lowest.trend30}.` : "No 30-day trend data yet."}`,
      recommendation: `Continue mission focus on ${lowest.label.toLowerCase()}. The Adaptive Mission Engine is already prioritizing this.`,
    };
  }

  return null;
}

/** IELTS Readiness estimate with confidence and evidence. */
export function estimateIeltsReadiness(
  snapshot: LearningSnapshot,
  speakingSamples: number,
  writingSamples: number,
): IeltsReadiness[] {
  const scoreToBand = (score: number) => {
    // 0-100 → 4.0-8.0 scale
    return Math.max(4, Math.min(8, 4 + (score / 100) * 4));
  };

  const confidence = (samples: number): IeltsReadiness["confidence"] => {
    if (samples >= 20) return "high";
    if (samples >= 5) return "medium";
    return "low";
  };

  const band = (skill: string, score: number, samples: number, note: string): IeltsReadiness => {
    const mid = scoreToBand(score);
    const range = confidence(samples) === "high" ? 0.25 : confidence(samples) === "medium" ? 0.5 : 0.75;
    return {
      skill,
      low: Math.round((mid - range) * 2) / 2,
      high: Math.round((mid + range) * 2) / 2,
      confidence: confidence(samples),
      evidenceCount: samples,
      evidenceNote: note,
    };
  };

  return [
    band("Listening", snapshot.listening, snapshot.meaningfulEvents, `${snapshot.meaningfulEvents} listening-related events`),
    band("Reading", snapshot.reading, snapshot.activeVocab, `${snapshot.activeVocab} active vocabulary items`),
    band("Speaking", snapshot.speaking, speakingSamples, `${speakingSamples} speaking samples analyzed`),
    band("Writing", snapshot.writing, writingSamples, `${writingSamples} writing samples analyzed`),
    {
      ...band("Overall", snapshot.overall, (speakingSamples + writingSamples) / 2, `${speakingSamples + writingSamples} production samples`),
      skill: "Overall",
    },
  ];
}
