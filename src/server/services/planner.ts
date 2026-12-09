import { asLearner, type LearnerRef } from "@/server/services/learner";


const DAY = 86_400_000;

export interface MemoryPressure {
  dueCount: number;
  atRiskCount: number;
  recentFailures: number;
  daysSinceLastStudy: number | null;
}

export type BalanceMode = "new-heavy" | "balanced" | "review-heavy" | "rescue";

export interface TimeBudget {
  mode: BalanceMode;
  reviewMin: number;
  newMin: number;
  transferMin: number;
  reviewCount: number;
  whyEn: string;
  whyZh: string;
}

export function allocateBudget(dailyMinutes: number, p: MemoryPressure): TimeBudget {
  const minutes = Math.min(240, Math.max(10, Math.round(dailyMinutes)));

  if (p.daysSinceLastStudy != null && p.daysSinceLastStudy >= 3) {
    const reviewCount = Math.max(4, Math.min(8, Math.floor(minutes / 6)));
    return {
      mode: "rescue",
      reviewMin: Math.round(minutes * 0.7),
      newMin: Math.round(minutes * 0.3),
      transferMin: 0,
      reviewCount,
      whyEn: `Welcome back — a small set to rebuild the habit: the ${reviewCount} most valuable reviews first, one short read.`,
      whyZh: `欢迎回来——先用小任务找回节奏：最重要的 ${reviewCount} 项复习，加一小段阅读。`,
    };
  }

  const pressure = Math.min(
    1,
    p.dueCount / 25 + p.atRiskCount / 8 + p.recentFailures / 10,
  );

  let mode: BalanceMode;
  let reviewShare: number;
  if (pressure < 0.25) {
    mode = "new-heavy";
    reviewShare = 0.35;
  } else if (pressure < 0.55) {
    mode = "balanced";
    reviewShare = 0.55;
  } else if (pressure < 0.85) {
    mode = "review-heavy";
    reviewShare = 0.75;
  } else {
    mode = "rescue";
    reviewShare = 0.9;
  }

  const reviewMin = Math.min(Math.round(minutes * reviewShare), Math.round(minutes * 0.8));
  const transferMin = mode === "rescue" ? 0 : Math.min(5, Math.round(minutes * 0.12));
  const newMin = Math.max(Math.min(5, Math.round(minutes * 0.3)), minutes - reviewMin - transferMin);
  const reviewCount = Math.max(3, Math.min(Math.floor(reviewMin / 0.7), 24));

  const whyEn =
    mode === "new-heavy"
      ? `Memory is in good shape — room for new material today, with ${p.dueCount || "no"} item${p.dueCount === 1 ? "" : "s"} to keep warm.`
      : mode === "balanced"
        ? `A balanced day: ${p.dueCount} item${p.dueCount === 1 ? "" : "s"} due plus fresh input.`
        : mode === "review-heavy"
          ? `Review takes priority today — ${p.dueCount} items due${p.atRiskCount ? `, ${p.atRiskCount} becoming harder to recall` : ""}.`
          : `Memory needs attention first: ${p.atRiskCount || p.dueCount} items at risk — new learning pauses until these are back.`;
  const whyZh =
    mode === "new-heavy"
      ? `记忆状态良好——今天有余力学新东西，同时保温 ${p.dueCount} 项。`
      : mode === "balanced"
        ? `均衡的一天：${p.dueCount} 项到期，加上新输入。`
        : mode === "review-heavy"
          ? `今天复习优先——${p.dueCount} 项到期${p.atRiskCount ? `，${p.atRiskCount} 项开始变得难回忆` : ""}。`
          : `记忆需要先照顾：${p.atRiskCount || p.dueCount} 项有风险——先稳住它们，新学习暂缓。`;

  return { mode, reviewMin, newMin, transferMin, reviewCount, whyEn, whyZh };
}

export interface TomorrowProjection {
  successCount: number;
  struggleCount: number;
  successLine: { en: string; zh: string };
  struggleLine: { en: string; zh: string };
}

export function projectTomorrow(input: {
  dueTomorrowCount: number;
  todayRiskCount: number;
}): TomorrowProjection {
  const successCount = input.dueTomorrowCount;
  const struggleCount = input.dueTomorrowCount + input.todayRiskCount;
  return {
    successCount,
    struggleCount,
    successLine: {
      en: `If today goes well: ${successCount} item${successCount === 1 ? "" : "s"} coming up tomorrow.`,
      zh: `如果今天顺利：明天约有 ${successCount} 项。`,
    },
    struggleLine: {
      en: struggleCount > successCount
        ? `If some slip: ${struggleCount} tomorrow — the slipped ones come straight back.`
        : `Either way, about ${struggleCount} tomorrow.`,
      zh: struggleCount > successCount
        ? `如果有遗忘：明天约 ${struggleCount} 项——没记住的会立刻回来。`
        : `无论顺利与否，明天约 ${struggleCount} 项。`,
    },
  };
}

export async function readMemoryPressure(ref: LearnerRef): Promise<{ pressure: MemoryPressure; dailyMinutes: number }> {
  const L = asLearner(ref);
  const now = Date.now();
  const [items, reviews, profile, lastStudyAt] = await Promise.all([
    L.items(),
    L.reviews(now - 7 * DAY),
    L.profile(),
    L.lastReviewAt(),
  ]);
  return {
    pressure: {
      dueCount: items.filter((i) => i.dueAt <= now + DAY).length,
      atRiskCount: items.filter((i) => i.forgettingDetected === 1).length,
      recentFailures: reviews.filter((r) => r.correct === 0).length,
      daysSinceLastStudy: lastStudyAt === null ? null : Math.floor((now - lastStudyAt) / DAY),
    },
    dailyMinutes: profile?.dailyMinutes ?? 45,
  };
}

export async function buildDailyPlan(ref: LearnerRef): Promise<{ budget: TimeBudget; tomorrow: TomorrowProjection }> {
  const L = asLearner(ref);
  const { pressure, dailyMinutes } = await readMemoryPressure(L);
  let budget = allocateBudget(dailyMinutes, pressure);

  try {
    const { buildLearningMemory } = await import("@/server/services/learning-memory");
    const memory = await buildLearningMemory(L);
    if (memory.patterns.some((p) => p.patternId === "fade_after_gap")) {
      budget = {
        ...budget,
        whyEn: `${budget.whyEn} You tend to need one more pass after a break, so today leans toward keeping things fresh.`,
        whyZh: `${budget.whyZh} 你隔段时间常需要再过一遍，所以今天偏向保温。`,
      };
    } else if (memory.patterns.some((p) => p.patternId === "writing_helps")) {
      budget = {
        ...budget,
        whyEn: `${budget.whyEn} Writing helps your expressions stick — today's transfer step is worth finishing.`,
        whyZh: `${budget.whyZh} 写一遍对你的记忆更牢——今天的迁移步骤值得完成。`,
      };
    }
  } catch {
    /* memory is an enhancement — never block the plan */
  }

  const t0 = new Date();
  t0.setHours(0, 0, 0, 0);
  const from = t0.getTime() + 2 * DAY;
  const to = from + DAY;

  const items = await L.items();
  const tomorrow = projectTomorrow({
    dueTomorrowCount: items.filter((i) => i.dueAt >= from && i.dueAt <= to).length,
    todayRiskCount: Math.min(pressure.atRiskCount + pressure.recentFailures, budget.reviewCount),
  });
  return { budget, tomorrow };
}
