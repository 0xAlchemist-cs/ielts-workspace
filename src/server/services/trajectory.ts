import { and, desc, eq, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { learningSnapshots, progressEvents } from "@/db/schema";
import { computeFullProfile, type FullLearningProfile } from "@/server/services/learning-profile";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import { todayKey } from "@/lib/text";
import { shiftDays } from "@/lib/goal-plan-math";
import { evidenceMean, retrievalAccuracy } from "@/lib/evidence";
import type { LearningSnapshot, SkillTrend } from "@/lib/types";

const DAY = 86_400_000;

/** Take today's snapshot and store it (idempotent per day — a second pass
 *  the same day refreshes it with the day's later evidence). */
export async function takeDailySnapshot(ref: LearnerRef, measuredProfile?: FullLearningProfile): Promise<LearningSnapshot> {
  const L = asLearner(ref);
  const userId = L.userId;
  const now = Date.now();
  const fullProfile = measuredProfile ?? await computeFullProfile(L);

  const [reviewRows, chunkRows, vocabRows, errorRows, eventRows] =
    await Promise.all([
      L.reviews(now - DAY + 1), // the last 24 h
      L.chunks(),
      L.vocab(),
      L.errors(),
      L.events(),
    ]);
  const todayEvents = eventRows.filter((e) => e.createdAt > now - DAY);

  const activeChunks = chunkRows.filter((c) => c.activatedAt !== null).length;
  const activeVocab = vocabRows.filter((v) => v.status === "active").length;
  // "live" mistakes: everything not yet resolved
  const recurringErrors = errorRows.filter((e) => e.status !== "resolved" && e.occurrenceCount >= 2).length;
  const meaningfulEvents = todayEvents.filter((e) =>
    ["retrieval_success", "generation_pass", "context_transfer", "speaking_use", "ielts_use"].includes(e.type)
  ).length;

  const measured = (dims: { score: number | null }[]) => {
    const scores = dims.flatMap((d) => d.score ?? []);
    const mean = evidenceMean(scores);
    return scores.length === dims.length && mean !== null ? Math.round(mean) : null;
  };
  const listening = measured(fullProfile.listening.filter((d) => d.key === "comprehension"));
  const reading = measured(fullProfile.reading);
  const speaking = measured(fullProfile.speaking);
  const writing = measured(fullProfile.writing);

  const snapshot: LearningSnapshot = {
    measured: true,
    date: todayKey(),
    overall: measured([listening, reading, speaking, writing].map((score) => ({ score }))),
    reading, listening, speaking, writing,
    retrievalAccuracy: retrievalAccuracy(reviewRows),
    transferRate: fullProfile.overall.find((d) => d.key === "transfer_rate")?.score ?? null,
    activeChunks,
    activeVocab,
    recurringErrors,
    studyMinutes: 0, // computed from session duration, approximate
    meaningfulEvents,
    estimatedIelts: null,
    bottleneck: fullProfile.weakestLink?.subSkill ?? null,
  };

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
  if (before?.snapshot.measured) {
    await recordProgressDeltas(userId, before.snapshot, snapshot);
  }

  return snapshot;
}

/** Record metric changes with attribution evidence. */
async function recordProgressDeltas(userId: number, prev: LearningSnapshot, curr: LearningSnapshot): Promise<void> {
  const metrics: { key: keyof LearningSnapshot; label: string; reason: string }[] = [
    { key: "listening", label: "Listening", reason: "Accuracy on graded listening practice" },
    { key: "reading", label: "Reading", reason: "Accuracy on graded reading practice" },
    { key: "speaking", label: "Speaking", reason: "Graded fluency, grammar and lexical resource" },
    { key: "writing", label: "Writing", reason: "Graded writing criteria" },
    { key: "retrievalAccuracy", label: "Retrieval Accuracy", reason: "Successful retrievals vs total attempts" },
    { key: "activeChunks", label: "Active Chunks", reason: "Expressions produced in real output" },
    { key: "recurringErrors", label: "Recurring Errors", reason: "Error patterns with 2+ occurrences" },
  ];

  for (const m of metrics) {
    const prevVal = prev[m.key];
    const currVal = curr[m.key];
    if (typeof prevVal !== "number" || typeof currVal !== "number") continue;
    if (Math.abs(currVal - prevVal) < 1) continue; // skip noise

    await db.insert(progressEvents).values({
      userId,
      metric: m.key,
      previousValue: prevVal,
      newValue: currVal,
      delta: currVal - prevVal,
      reason: `${m.label}: ${prevVal} → ${currVal}. ${m.reason}.`,
      evidence: `${curr.meaningfulEvents} meaningful events today, retrieval accuracy: ${curr.retrievalAccuracy === null ? "not measured" : `${curr.retrievalAccuracy}%`}.`,
    });
  }
}

export interface TrajectoryView {
  snapshots: LearningSnapshot[];
  trends: SkillTrend[];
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

  const snapshots = rows.flatMap((r) => r.snapshot.measured ? [r.snapshot] : []);
  if (snapshots.length < 2) {
    return { snapshots, trends: [], plateau: [], acceleration: [] };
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

  const trends: SkillTrend[] = SKILL_KEYS.flatMap(({ key, label }) => {
    const current = latest[key];
    if (typeof current !== "number") return [];
    const delta = ({ snap, spans }: ReturnType<typeof daysBefore>) => {
      const previous = snap[key];
      return spans && typeof previous === "number" ? current - previous : null;
    };
    const trend7 = delta(week);
    const trend30 = delta(month);
    const direction = trend7 === null ? "insufficient-data" : trend7 > 3 ? "improving" : trend7 < -3 ? "declining" : "plateau";
    const attribution = events.filter((e) => e.metric === key && e.createdAt >= new Date(`${snapshots[0].date}T00:00:00`).getTime())
      .slice(0, 3).map((e) => e.reason);
    return { key, label, current, trend7, trend30, direction, attribution };
  });

  // ── Over one real fortnight: plateau (|Δ| ≤ 2) or acceleration (Δ ≥ +8) ──
  const plateau: TrajectoryView["plateau"] = [];
  const acceleration: TrajectoryView["acceleration"] = [];
  const fortnight = daysBefore(snapshots, 14);
  if (fortnight.spans) {
    for (const { key, label } of SKILL_KEYS) {
      const current = latest[key];
      const previous = fortnight.snap[key];
      if (typeof current !== "number" || typeof previous !== "number") continue;
      const change = current - previous;
      if (Math.abs(change) <= 2) {
        plateau.push({
          skill: label,
          detail: `${label} has been ${current} ± 2 for 14 days. Consider changing task format, context, or difficulty.`,
        });
      } else if (change >= 8) {
        acceleration.push({
          skill: label,
          detail: `${label} improved +${change} in 14 days — rapid progress. Priority Engine will shift focus to the next bottleneck.`,
        });
      }
    }
  }

  return { snapshots, trends, plateau, acceleration };
}
