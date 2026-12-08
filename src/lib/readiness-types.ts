import type { MeasuredSkill } from "./focus-policy";
import type { EvidenceSource } from "./evidence";

export type ReadinessState = "none" | "building" | "measured" | "needs_work" | "on_track" | "strong";

export interface SkillReadiness {
  skill: string;
  label: { en: string; zh: string };
  state: ReadinessState;
  why: { en: string; zh: string };
  evidenceCount: number;
  devExplanation: { evidence: string[]; state: string };
  /** Graded samples that actually drew the band (evidenceCount may also
   * include self-logged external sessions, which never do). */
  bandedSamples: number;
  /** Mean band of those samples, or null when the skill has no usable graded
   * sample. The number the goal plan and the charts draw — never parsed out
   * of devExplanation, never a mock pseudo-band. */
  meanBand: number | null;
  /** The kind of evidence that draws this band (what a missing band needs);
   * null where the exam has no score model at all (CET). */
  source: EvidenceSource | null;
}

export interface ReadinessSnapshot {
  exam: string;
  targetBand: number | null;
  skills: SkillReadiness[];
  topGap: { skill: MeasuredSkill; label: { en: string; zh: string } } | null;
  practiceFocus: { skill: "reading" | "listening"; label: { en: string; zh: string } } | null;
}

export const READINESS_STATE_TEXT: Record<ReadinessState, { en: string; zh: string }> = {
  none: { en: "Not enough evidence yet", zh: "证据还不够" },
  building: { en: "Building", zh: "积累中" },
  measured: { en: "Measured · no target set", zh: "已有测量 · 未设置目标" },
  needs_work: { en: "Needs work", zh: "需要加强" },
  on_track: { en: "On track", zh: "在正轨上" },
  strong: { en: "Strong evidence", zh: "证据充分" },
};

export function readinessStateText(state: ReadinessState) {
  return READINESS_STATE_TEXT[state];
}
