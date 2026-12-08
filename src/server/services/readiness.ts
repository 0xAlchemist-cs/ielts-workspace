import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { cetAttempts, externalSessions, learningProfiles, writingAttempts } from "@/db/schema";
import type { ExamProfile } from "@/lib/exam-profiles";
import { attemptBandEvidence, evidenceMean, practiceEvidence } from "@/lib/evidence";
import { gapToTarget, MIN_RELIABLE_SAMPLES, sortSkillsByPriority } from "@/lib/goal-plan-math";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import type { ReadinessState, ReadinessSnapshot, SkillReadiness } from "@/lib/readiness-types";
import type { MeasuredSkill } from "@/lib/focus-policy";

export type { ReadinessState, ReadinessSnapshot, SkillReadiness };

const SKILL_LABEL: Record<string, { en: string; zh: string }> = {
  reading: { en: "Reading", zh: "阅读" },
  listening: { en: "Listening", zh: "听力" },
  writing: { en: "Writing", zh: "写作" },
  speaking: { en: "Speaking", zh: "口语" },
  translation: { en: "Translation", zh: "翻译" },
};

function ieltsSkill<S extends MeasuredSkill>(
  skill: S, bands: number[], target: number | null, source: SkillReadiness["source"], otherPractice = 0,
): SkillReadiness & { skill: S } {
  const meanBand = evidenceMean(bands);
  const evidenceCount = bands.length + otherPractice;
  const label = SKILL_LABEL[skill];
  const state = evidenceCount === 0 ? "none"
    : bands.length < MIN_RELIABLE_SAMPLES || meanBand === null ? "building"
    : target === null ? "measured"
    : meanBand >= target + 0.5 ? "strong"
    : meanBand >= target - 0.5 ? "on_track" : "needs_work";
  const why = meanBand === null
    ? otherPractice > 0
      ? { en: `${otherPractice} practice records; no usable IELTS band yet.`, zh: `已有 ${otherPractice} 条练习记录，暂无可用的雅思分数。` }
      : { en: "No graded samples yet.", zh: "暂无有效评分样本。" }
    : target === null || state === "building"
      ? { en: `Practice band ${meanBand.toFixed(1)} across ${bands.length} graded samples.`, zh: `${bands.length} 次有效评分的平均练习分为 ${meanBand.toFixed(1)}。` }
      : { en: `Practice band ${meanBand.toFixed(1)} vs your target ${target.toFixed(1)} across ${bands.length} graded samples.`, zh: `${bands.length} 次有效评分的平均练习分为 ${meanBand.toFixed(1)}，个人目标为 ${target.toFixed(1)}。` };
  return {
    skill, label, state, why, evidenceCount, bandedSamples: bands.length, meanBand, source,
    devExplanation: { evidence: [`graded samples: ${bands.length}`, `unbanded practice: ${otherPractice}`], state },
  };
}

export async function buildReadiness(ref: LearnerRef, exam: ExamProfile): Promise<ReadinessSnapshot> {
  const L = asLearner(ref);
  const userId = L.userId;
  const snapshot: ReadinessSnapshot = { exam, targetBand: null, skills: [], topGap: null, practiceFocus: null };

  if (exam === "ielts") {
    const [profile, writes, speaks, rows, logged] = await Promise.all([
      L.profile(), L.latestAttempts("writing"), L.latestAttempts("speaking"), L.latestPractice(),
      db.$count(externalSessions, and(eq(externalSessions.userId, userId), eq(externalSessions.skill, "speaking"))),
    ]);
    const target = profile?.targetBand ?? null;
    const bands = (attempts: typeof writes) => attempts.flatMap((w) => attemptBandEvidence(w) ?? []);
    const practice = rows.flatMap((row) => practiceEvidence(row) ?? []);
    snapshot.targetBand = target;
    const objective = (skill: "reading" | "listening") => {
      const rows = practice.filter((r) => r.skill === skill);
      return ieltsSkill(skill, rows.flatMap((r) => r.band ?? []), target, "deterministic_grade",
        rows.filter((r) => r.band === undefined).length);
    };
    const reading = objective("reading");
    const listening = objective("listening");
    const writing = ieltsSkill("writing", bands(writes), target, "ai_band_live");
    const speaking = ieltsSkill("speaking", bands(speaks), target, "ai_band_live", logged);
    const skills = [writing, reading, listening, speaking];
    snapshot.skills = skills;
    const top = sortSkillsByPriority(skills.filter((s) => s.state === "needs_work")
      .map((s) => ({ ...s, gap: gapToTarget(s.meanBand, target) })))[0];
    if (top) snapshot.topGap = { skill: top.skill, label: top.label };
  } else {
    let lowestAccuracy = Infinity;
    const history = await L.contentHistory();
    const counts: Record<string, number> = {};
    for (const h of history) counts[h.skill] = (counts[h.skill] ?? 0) + 1;
    const writes = await db.$count(writingAttempts, eq(writingAttempts.userId, userId));

    const cetRows = await db
      .select({ section: cetAttempts.section, correct: cetAttempts.correctCount, total: cetAttempts.totalCount })
      .from(cetAttempts)
      .where(eq(cetAttempts.userId, userId));
    const cetBySection = new Map<string, { attempts: number; graded: number; correct: number; total: number }>();
    for (const r of cetRows) {
      const agg = cetBySection.get(r.section) ?? { attempts: 0, graded: 0, correct: 0, total: 0 };
      agg.attempts++;
      if (r.correct !== null && r.total !== null && r.total > 0 && r.correct >= 0 && r.correct <= r.total) {
        agg.graded++;
        agg.correct += r.correct;
        agg.total += r.total;
      }
      cetBySection.set(r.section, agg);
    }

    for (const skill of ["reading", "listening", "writing", "translation"] as const) {
      const cetAgg = cetBySection.get(skill) ?? { attempts: 0, graded: 0, correct: 0, total: 0 };
      const hasObjective = cetAgg.total > 0;
      const count =
        skill === "reading" ? (counts.reading ?? 0) + cetAgg.attempts
        : skill === "listening" ? (counts.listening ?? 0) + cetAgg.attempts
        : skill === "writing" ? writes + cetAgg.attempts
        : cetAgg.attempts;
      let state: ReadinessState;
      let why: { en: string; zh: string };
      if (hasObjective && cetAgg.graded >= MIN_RELIABLE_SAMPLES) {
        const acc = cetAgg.correct / cetAgg.total;
        if ((skill === "reading" || skill === "listening") && acc <= 0.5 && acc < lowestAccuracy) {
          lowestAccuracy = acc;
          snapshot.practiceFocus = { skill, label: SKILL_LABEL[skill] };
        }
        state = acc >= 0.7 ? "on_track" : acc <= 0.5 ? "needs_work" : "building";
        why = {
          en: `${cetAgg.correct}/${cetAgg.total} correct across ${cetAgg.graded} graded practice tasks — practice performance, not an official score.`,
          zh: `${cetAgg.graded} 次已评分练习中答对 ${cetAgg.correct}/${cetAgg.total} —— 练习表现，非官方分数。`,
        };
      } else if (hasObjective) {
        state = "building";
        why = { en: `${cetAgg.correct}/${cetAgg.total} so far — a few more tasks make this reliable.`, zh: `目前 ${cetAgg.correct}/${cetAgg.total}——再多几次就可靠了。` };
      } else {
        state = count >= 1 ? "building" : "none";
        why = state === "none"
          ? { en: "Complete a few sessions to build a clearer picture.", zh: "完成几次练习就能形成更清晰的画像。" }
          : { en: `${count} session${count > 1 ? "s" : ""} recorded — the picture builds with practice.`, zh: `已记录 ${count} 次练习——画像随练习逐步清晰。` };
      }
      snapshot.skills.push({
        skill, label: SKILL_LABEL[skill], state, why,
        evidenceCount: count,
        bandedSamples: 0,
        meanBand: null,
        source: null,
        devExplanation: { evidence: [`sessions: ${count}`, `cet objective: ${cetAgg.correct}/${cetAgg.total} over ${cetAgg.graded}`], state },
      });
    }
  }

  return snapshot;
}

export async function setTargetBand(userId: number, band: number | null): Promise<void> {
  const clamped =
    band == null ? null : Math.min(8, Math.max(5, Math.round(band * 2) / 2));
  await db
    .update(learningProfiles)
    .set({ targetBand: clamped, updatedAt: Date.now() })
    .where(eq(learningProfiles.userId, userId));
}
