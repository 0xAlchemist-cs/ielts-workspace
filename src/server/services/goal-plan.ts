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
import { asLearner, type LearnerRef } from "./learner";
import { evidenceMean } from "@/lib/evidence";
import { buildReadiness } from "./readiness";

type ActionBucket = "measure" | "push" | "hold";

/* The next step per skill and situation. "measure": no graded samples yet —
 * the skill cannot even be placed against the target. "push": measured and
 * below target. "hold": at or past target. */
const ACTION: Record<string, Record<ActionBucket, { href: string; en: string; zh: string }>> = {
  reading: {
    measure: { href: "/ielts", en: "Import a full reading practice report with a band estimate", zh: "导入一份带估分的完整阅读练习报告" },
    push: { href: "/ielts", en: "Short reading sets, then review every miss", zh: "短套阅读练习，逐题复盘错因" },
    hold: { href: "/ielts", en: "One reading set a week keeps the level", zh: "每周一组阅读，保持手感" },
  },
  listening: {
    measure: { href: "/ielts", en: "Practise listening and review your accuracy; these sets do not produce a band", zh: "完成听力练习并复盘正确率；站内套题不换算雅思分" },
    push: { href: "/ielts", en: "Listening sets, then shadow the parts you miss", zh: "听力套题，再对漏听段落做跟读" },
    hold: { href: "/ielts", en: "One listening set a week keeps the level", zh: "每周一组听力，保持手感" },
  },
  writing: {
    measure: { href: "/writing", en: "Write 3 essays and get them AI-graded", zh: "写 3 篇作文并提交 AI 批改" },
    push: { href: "/writing", en: "Two essays a week — rewrite each after feedback", zh: "每周两篇，每篇按反馈重写一次" },
    hold: { href: "/writing", en: "One timed essay a week keeps the level", zh: "每周一篇限时写作，保持水平" },
  },
  speaking: {
    measure: { href: "/external", en: "Complete 3 graded speaking rounds", zh: "完成 3 轮有评分的口语练习" },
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

export async function buildGoalPlan(ref: LearnerRef, exam: ExamProfile): Promise<GoalPlan> {
  const L = asLearner(ref);
  const [readiness, profile] = await Promise.all([buildReadiness(L, exam), L.profile()]);
  const supportsTarget = exam === "ielts";
  const targetBand = readiness.targetBand;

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
  if (targetBand !== null) {
    priority.forEach((s, i) => {
      s.rank = i + 1;
    });
    const minutes = splitMinutesByGap(profile?.dailyMinutes ?? 0, skills);
    skills.forEach((s, i) => {
      s.minutes = minutes[i];
    });
  }

  const overallBand = evidenceMean(skills.flatMap((s) => s.currentBand ?? []));
  // the ladder climbs the first skill that is measured AND still short of
  // the target — the one place where progress toward the goal is countable
  const climb = supportsTarget ? priority.find((s) => s.gap !== null && s.gap > 0) : undefined;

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
