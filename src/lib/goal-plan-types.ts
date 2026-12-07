/* ── Goal plan + progress charts — shared shapes (client-safe, no server
 * imports). Built by server/services/goal-plan.ts and
 * server/services/progress-charts.ts, drawn by
 * components/progress-charts.tsx.
 *
 * One rule for everything below: a number is either backed by graded
 * evidence or it is null. Mock pseudo-bands never appear; an unmeasured skill
 * says so instead of showing a zero. */

import type { EvidenceSource } from "./evidence";
import type { ReadinessState } from "./readiness-types";
import type { LearningState } from "./types";

export type PlanExam = "ielts" | "cet4" | "cet6";

export interface SkillGoal {
  skill: string;
  label: { en: string; zh: string };
  state: ReadinessState;
  /** graded samples behind currentBand (0 → no band) */
  evidenceCount: number;
  /** the kind of evidence that draws this band */
  source: EvidenceSource | null;
  /** mean band of the live graded samples; null = not measured yet */
  currentBand: number | null;
  targetBand: number | null;
  /** targetBand − currentBand in bands; null when either side is unknown */
  gap: number | null;
  /** graded samples still missing before the reading is reliable */
  samplesNeeded: number;
  /** position in the plan, 1 = attack first; null without a target model */
  rank: number | null;
  /** prescribed minutes per day; null without a target model */
  minutes: number | null;
  /** the concrete next step */
  action: { href: string; en: string; zh: string };
}

export interface GoalPlan {
  exam: PlanExam;
  /** IELTS only — CET carries no score model */
  supportsTarget: boolean;
  /** the target band from Settings; null = not set yet */
  targetBand: number | null;
  dailyMinutes: number;
  /** fixed display order (reading, listening, writing, speaking) */
  skills: SkillGoal[];
  /** the same skills in the order the plan attacks them */
  priority: SkillGoal[];
  /** mean band of the measured skills; null when none is measured */
  overallBand: number | null;
  /** the first skill still below target — the one the ladder climbs */
  ladderSkill: string | null;
  /** half-band steps from that skill's current band to the target */
  ladder: { band: number; reached: boolean }[];
}

export interface BandPoint {
  at: number;
  band: number;
  source: EvidenceSource;
}

export interface BandTrend {
  skill: string;
  label: { en: string; zh: string };
  /** the kind of graded evidence this skill's band comes from */
  source: EvidenceSource | null;
  points: BandPoint[];
  targetBand: number | null;
  /** what creates the first evidence, for a skill without samples */
  how: { en: string; zh: string };
}

export interface ActivityDay {
  /** YYYY-MM-DD local */
  date: string;
  count: number;
  /** later than today — the current week is still running; always 0 */
  future: boolean;
}

export interface ActivityHeatmap {
  /** every day of the range in order (empty days included) */
  days: ActivityDay[];
  start: string;
  end: string;
  total: number;
  activeDays: number;
  max: number;
  currentStreak: number;
  longestStreak: number;
}

export interface MemoryStage {
  state: LearningState;
  label: { en: string; zh: string };
  /** items currently sitting at this rung */
  count: number;
  /** items that have reached this rung or a higher one */
  reached: number;
}

export interface ProgressCharts {
  /** null for CET — no band model */
  trend: BandTrend[] | null;
  activity: ActivityHeatmap;
  /** the seven learning states in ladder order */
  memory: MemoryStage[];
  /** every retrieval item of the learner, counted once */
  memoryTotal: number;
}
