
import type { EvidenceSource } from "./evidence";
import type { ReadinessState } from "./readiness-types";
import type { LearningState } from "./types";

export type PlanExam = "ielts" | "cet4" | "cet6";

export interface SkillGoal {
  skill: string;
  label: { en: string; zh: string };
  state: ReadinessState;
  evidenceCount: number;
  source: EvidenceSource | null;
  currentBand: number | null;
  targetBand: number | null;
  gap: number | null;
  samplesNeeded: number;
  rank: number | null;
  minutes: number | null;
  action: { href: string; en: string; zh: string };
}

export interface GoalPlan {
  exam: PlanExam;
  supportsTarget: boolean;
  targetBand: number | null;
  dailyMinutes: number;
  skills: SkillGoal[];
  priority: SkillGoal[];
  overallBand: number | null;
  ladderSkill: string | null;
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
  source: EvidenceSource | null;
  points: BandPoint[];
  targetBand: number | null;
  how: { en: string; zh: string };
}

export interface ActivityDay {
  date: string;
  count: number;
  future: boolean;
}

export interface ActivityHeatmap {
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
  count: number;
  reached: number;
}

export interface ProgressCharts {
  trend: BandTrend[] | null;
  activity: ActivityHeatmap;
  memory: MemoryStage[];
  memoryTotal: number;
}
