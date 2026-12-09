import { todayKey } from "./text";
import { shiftDays } from "./goal-plan-math";

export type MeasuredSkill = "listening" | "reading" | "speaking" | "writing";

export interface PolicyDimension {
  label: string;
  score: number | null;
}

export type SkillProfile = Record<MeasuredSkill, readonly PolicyDimension[]>;

export interface SkillStanding {
  skill: MeasuredSkill;
  score: number | null;
  subSkill: string;
}

export function rankByNeed<D extends PolicyDimension>(profile: Record<MeasuredSkill, readonly D[]>) {
  const skills: MeasuredSkill[] = ["listening", "reading", "speaking", "writing"];
  return skills.map((skill) => {
    let weakest: (D & { score: number }) | null = null;
    for (const dimension of profile[skill]) {
      const { score } = dimension;
      if (score !== null && (weakest === null || score < weakest.score)) weakest = { ...dimension, score };
    }
    return { skill, score: weakest?.score ?? null, subSkill: weakest?.label ?? "Building first evidence", weakest };
  }).sort((a, b) => a.score === null ? Number(b.score !== null) : b.score === null ? -1 : a.score - b.score);
}

export interface FocusInput {
  standings: readonly SkillStanding[];
  preferredSkill?: MeasuredSkill;
  last: { skill: string; date: string } | null;
  plateau: ReadonlySet<string>;
  accelerating: ReadonlySet<string>;
}

export interface FocusDecision {
  skill: MeasuredSkill;
  subSkill: string;
  score: number | null;
  plateaued: boolean;
  note?: string;
}

export function chooseFocus(input: FocusInput): FocusDecision {
  const [lead, ...rest] = input.standings;
  if (!lead) throw new Error("chooseFocus: no standings");
  const repeating = input.last?.skill === lead.skill;
  const pool = repeating ? rest : input.standings;
  const measured = pool.filter((s) => s.score !== null);
  const eligible = measured.length ? measured : pool;
  const preferred = input.standings.find((s) => s.skill === input.preferredSkill);
  const chosen = preferred ?? eligible.find((s) => !input.accelerating.has(s.skill)) ?? eligible[0] ?? lead;
  const moved = chosen !== lead;

  let note: string | undefined;
  if (!preferred && moved && repeating && input.last) {
    const now = new Date();
    const yesterday = todayKey(new Date(shiftDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), -1)));
    const when = input.last.date === yesterday ? "Yesterday" : `Your last session (${input.last.date})`;
    note = `${when} also led with ${lead.skill} — rotating to ${chosen.skill}, the next area in need, for balanced training.`;
  } else if (!preferred && moved) {
    note = `${lead.skill} is accelerating — today's focus goes to ${chosen.skill} while it keeps its momentum.`;
  }

  return {
    skill: chosen.skill,
    subSkill: chosen.subSkill,
    score: chosen.score,
    plateaued: input.plateau.has(chosen.skill),
    ...(note ? { note } : {}),
  };
}

export function difficultyFor(dims: readonly PolicyDimension[]): { level: 2 | 3 | 4; avg: number | null } {
  const scores = dims.map((d) => d.score).filter((s): s is number => typeof s === "number");
  if (!scores.length) return { level: 3, avg: null };
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { level: avg > 70 ? 4 : avg > 50 ? 3 : 2, avg };
}

export interface TaskCandidate {
  id: number;
  difficulty: number;
}

export function pickIeltsTask(
  candidates: readonly TaskCandidate[],
  target: number,
  tolerance: number,
  lastAttemptAt: ReadonlyMap<number, number>,
): TaskCandidate | undefined {
  const withinReach = candidates.filter((t) => Math.abs(t.difficulty - target) <= tolerance);
  const pool = withinReach.length ? withinReach : candidates;
  const rank = (t: TaskCandidate) => (withinReach.length ? t.difficulty : -Math.abs(t.difficulty - target));
  const lastAt = (t: TaskCandidate) => lastAttemptAt.get(t.id) ?? -1;
  let best: TaskCandidate | undefined;
  for (const t of pool) {
    if (!best) {
      best = t;
    } else if (rank(t) !== rank(best)) {
      if (rank(t) > rank(best)) best = t;
    } else if (!withinReach.length && t.difficulty !== best.difficulty) {
      if (t.difficulty < best.difficulty) best = t;
    } else if (lastAt(t) < lastAt(best)) {
      best = t;
    }
  }
  return best;
}
