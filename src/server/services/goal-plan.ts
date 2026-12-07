/* ── Goal plan — the learner's target band (Settings) turned into an order of
 * attack. Derived on demand from the SAME evidence the readiness card reads
 * (buildReadiness); nothing is stored, nothing is predicted.
 *
 * What the plan states, and nothing more:
 *   · where each skill measurably stands (mean of live graded samples) and
 *     how far that is from the target — or that it is not measured yet;
 *   · which skill to attack first (largest gap, then the unmeasured ones);
 *   · how the learner's own daily minutes split across them;
 *   · the next concrete step per skill.
 * It never claims when a target will be reached — that would be a score
 * prediction, and this product does not make those. */

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { learningProfiles } from "@/db/schema";
import type { ExamProfile } from "@/lib/exam-profiles";
import {
  gapToTarget,
  ladderToTarget,
  samplesNeeded,
  sortSkillsByPriority,
  splitMinutesByGap,
} from "@/lib/goal-plan-math";
import type { GoalPlan, SkillGoal } from "@/lib/goal-plan-types";
import type { SkillReadiness } from "@/lib/readiness-types";
import { buildReadiness } from "./readiness";

type ActionBucket = "measure" | "push" | "hold";

/* The next step per skill and situation. "measure": no graded samples yet —
 * the skill cannot even be placed against the target. "push": measured and
 * below target. "hold": at or past target. */
const ACTION: Record<string, Record<ActionBucket, { href: string; en: string; zh: string }>> = {
  reading: {
    measure: { href: "/ielts", en: "Do 3 reading practice sets to get a graded baseline", zh: "做 3 组阅读练习，拿到评分基线" },
    push: { href: "/ielts", en: "Short reading sets, then review every miss", zh: "短套阅读练习，逐题复盘错因" },
    hold: { href: "/ielts", en: "One reading set a week keeps the level", zh: "每周一组阅读，保持手感" },
  },
  listening: {
    measure: { href: "/ielts", en: "Do 3 listening practice sets to get a graded baseline", zh: "做 3 组听力练习，拿到评分基线" },
    push: { href: "/ielts", en: "Listening sets, then shadow the parts you miss", zh: "听力套题，再对漏听段落做跟读" },
    hold: { href: "/ielts", en: "One listening set a week keeps the level", zh: "每周一组听力，保持手感" },
  },
  writing: {
    measure: { href: "/writing", en: "Write 3 essays and get them AI-graded", zh: "写 3 篇作文并提交 AI 批改" },
    push: { href: "/writing", en: "Two essays a week — rewrite each after feedback", zh: "每周两篇，每篇按反馈重写一次" },
    hold: { href: "/writing", en: "One timed essay a week keeps the level", zh: "每周一篇限时写作，保持水平" },
  },
  speaking: {
    measure: { href: "/external", en: "Log 3 speaking sessions with your coach or the AI", zh: "和教练或 AI 完成 3 轮口语并记录" },
    push: { href: "/external", en: "Ten recorded minutes a day — replay and note one fix", zh: "每天 10 分钟录音口语，回听记一个改进点" },
    hold: { href: "/external", en: "Two speaking sessions a week keep the level", zh: "每周两轮口语，保持水平" },
  },
};

const CET_ACTION = { href: "/cet", en: "Keep practising in the CET section", zh: "到四六级练习里继续" };

/** Fixed display order of the four IELTS skills (any other skill follows). */
const IELTS_ORDER = ["reading", "listening", "writing", "speaking"];

function bucketOf(state: SkillReadiness["state"]): ActionBucket {
  if (state === "none" || state === "building") return "measure";
  if (state === "needs_work") return "push";
  return "hold";
}

export async function buildGoalPlan(userId: number, exam: ExamProfile): Promise<GoalPlan> {
  const [readiness, [profile]] = await Promise.all([
    buildReadiness(userId, exam),
    db
      .select({ dailyMinutes: learningProfiles.dailyMinutes, targetBand: learningProfiles.targetBand })
      .from(learningProfiles)
      .where(eq(learningProfiles.userId, userId))
      .limit(1),
  ]);
  const supportsTarget = exam === "ielts";
  const targetBand = supportsTarget ? readiness.targetBand : null;

  const bySkill = new Map(readiness.skills.map((s) => [s.skill, s]));
  const ordered: SkillReadiness[] = [
    ...IELTS_ORDER.map((k) => bySkill.get(k)).filter((s): s is SkillReadiness => !!s),
    ...readiness.skills.filter((s) => !IELTS_ORDER.includes(s.skill)),
  ];

  const skills: SkillGoal[] = ordered.map((s) => {
    const table = ACTION[s.skill];
    return {
      skill: s.skill,
      label: s.label,
      state: s.state,
      evidenceCount: s.bandedSamples,
      source: s.source,
      currentBand: supportsTarget ? s.meanBand : null,
      targetBand,
      gap: supportsTarget ? gapToTarget(s.meanBand, targetBand) : null,
      samplesNeeded: supportsTarget ? samplesNeeded(s.bandedSamples) : 0,
      rank: null,
      minutes: null,
      action: supportsTarget && table ? table[bucketOf(s.state)] : CET_ACTION,
    };
  });

  const priority = sortSkillsByPriority(skills);
  if (supportsTarget) {
    priority.forEach((s, i) => {
      s.rank = i + 1;
    });
    const minutes = splitMinutesByGap(profile?.dailyMinutes ?? 0, skills);
    skills.forEach((s, i) => {
      s.minutes = minutes[i];
    });
  }

  const measured = skills.filter((s) => s.currentBand != null);
  const overallBand = measured.length
    ? measured.reduce((a, s) => a + (s.currentBand ?? 0), 0) / measured.length
    : null;
  // the ladder climbs the first skill that is measured AND still short of
  // the target — the one place where progress toward the goal is countable
  const climb = supportsTarget ? priority.find((s) => (s.gap ?? 0) > 0) : undefined;

  return {
    exam,
    supportsTarget,
    targetBand,
    dailyMinutes: profile?.dailyMinutes ?? 0,
    skills,
    priority,
    overallBand,
    ladderSkill: climb ? climb.skill : null,
    ladder: climb ? ladderToTarget(climb.currentBand, targetBand) : [],
  };
}
