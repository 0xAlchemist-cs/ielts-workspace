/* ── Focus policy — pure, shared by the mission engine, the IELTS task
 * engine and the regression suite. No DB, no server imports.
 *
 * Three questions, three pure functions, each answering one line of the
 * same decision "what should I practise next?":
 *   rankByNeed     — which skill is in most need (and its own weak spot)?
 *   chooseFocus    — which one leads this session, and why not the top one?
 *   difficultyFor  — how hard should the task be for that skill?
 *   pickIeltsTask  — which concrete task from the bank? */

import { todayKey } from "./text";
import { shiftDays } from "./goal-plan-math";

export type MeasuredSkill = "listening" | "reading" | "speaking" | "writing";

/** The part of a profile dimension the policy reads (DimensionScore fits). */
export interface PolicyDimension {
  label: string;
  /** null = practiced at most, never verified */
  score: number | null;
}

export type SkillProfile = Record<MeasuredSkill, readonly PolicyDimension[]>;

export interface SkillStanding {
  skill: MeasuredSkill;
  /** the lowest VERIFIED dimension in this skill; null = nothing verified yet */
  score: number | null;
  subSkill: string;
}

/** The four measured skills in need order: weakest verified dimension first,
 *  unmeasured skills last in profile order. The first entry is always the
 *  profile's weakest link. Pure. */
export function rankByNeed(profile: SkillProfile): SkillStanding[] {
  const standing = (skill: MeasuredSkill, dims: readonly PolicyDimension[]): SkillStanding => {
    let low: PolicyDimension | null = null;
    let lowScore = 0;
    for (const d of dims) {
      const score = d.score;
      if (typeof score !== "number" || score <= 0) continue; // weakestLink's own rule
      if (!low || score < lowScore) {
        low = d;
        lowScore = score;
      }
    }
    return { skill, score: low?.score ?? null, subSkill: low?.label ?? "Building first evidence" };
  };
  // stable sort: measured first (ascending); ties and unmeasured keep profile order
  return [
    standing("listening", profile.listening),
    standing("reading", profile.reading),
    standing("speaking", profile.speaking),
    standing("writing", profile.writing),
  ].sort((a, b) => Number(a.score == null) - Number(b.score == null) || (a.score ?? 0) - (b.score ?? 0));
}

export interface FocusInput {
  standings: readonly SkillStanding[];
  /** the previous session's lead skill (lower-case) and date, if any */
  last: { skill: string; date: string } | null;
  /** lower-case skill names flat for a fortnight */
  plateau: ReadonlySet<string>;
  /** lower-case skill names that gained ≥ 8 in a fortnight */
  accelerating: ReadonlySet<string>;
}

export interface FocusDecision {
  skill: MeasuredSkill;
  subSkill: string;
  /** the chosen skill's weakest verified dimension; 50 (neutral) when unmeasured */
  score: number;
  plateaued: boolean;
  /** why this skill and not the one most in need */
  note?: string;
}

/** Which skill leads this session. The whole focus policy in one function:
 *   1. the skill most in need leads;
 *   2. unless it led the previous session too — then the NEXT skill in need
 *      order, never a fixed rotation, so no area is drilled two sessions
 *      running while another measured area waits;
 *   3. a skill accelerating hard steps aside while another is not;
 *   4. whichever is chosen, its OWN weakest dimension is the sub-skill — the
 *      old code rotated the skill but kept the previous skill's sub-skill, and
 *      announced an acceleration shift it never made. */
export function chooseFocus(input: FocusInput): FocusDecision {
  const [lead, ...rest] = input.standings;
  if (!lead) throw new Error("chooseFocus: no standings");
  const repeating = input.last?.skill === lead.skill;
  const pool = repeating ? rest : input.standings;
  const chosen = pool.find((s) => !input.accelerating.has(s.skill)) ?? pool[0] ?? lead;
  const moved = chosen !== lead;

  let note: string | undefined;
  if (moved && repeating && input.last) {
    const now = new Date();
    const yesterday = todayKey(new Date(shiftDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), -1)));
    const when = input.last.date === yesterday ? "Yesterday" : `Your last session (${input.last.date})`;
    note = `${when} also led with ${lead.skill} — rotating to ${chosen.skill}, the next area in need, for balanced training.`;
  } else if (moved) {
    note = `${lead.skill} is accelerating — today's focus goes to ${chosen.skill} while it keeps its momentum.`;
  }

  return {
    skill: chosen.skill,
    subSkill: chosen.subSkill,
    score: chosen.score ?? 50,
    plateaued: input.plateau.has(chosen.skill),
    ...(note ? { note } : {}),
  };
}

/** Task difficulty 2–4 from a skill's VERIFIED dimensions only (unverified
 *  ones neither inflate nor deflate the average); 3 — mid — when nothing is
 *  verified yet. `avg` is the evidence behind the level, null when there is
 *  none, so the caller never has to recompute it for its explanation. */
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

/** The task to serve out of a bank: the hardest within `tolerance` levels of
 *  the learner's level (the whole skill when nothing qualifies) and, among
 *  those, the one practised longest ago — never attempted counts as oldest,
 *  equal recency keeps bank order.
 *
 *  Breaking ties by bank order alone (as the old code did) serves the same
 *  single task for a skill × level forever and leaves the rest of the bank
 *  unreachable. And the old "+1 headroom, hardest first" rule ignored
 *  whether there was any evidence: a brand-new learner was told "mid
 *  difficulty" and served the hardest band. Callers pass tolerance 0 when
 *  the level is a guess. When nothing is within reach at all, the task
 *  CLOSEST to the level is served, and an equally far easier task wins over a
 *  harder one — never harder than needed (the old code took the bank's first
 *  row). */
export function pickIeltsTask(
  candidates: readonly TaskCandidate[],
  target: number,
  tolerance: number,
  lastAttemptAt: ReadonlyMap<number, number>,
): TaskCandidate | undefined {
  const withinReach = candidates.filter((t) => Math.abs(t.difficulty - target) <= tolerance);
  const pool = withinReach.length ? withinReach : candidates;
  // within reach the hardest task ranks first; otherwise the nearest one
  const rank = (t: TaskCandidate) => (withinReach.length ? t.difficulty : -Math.abs(t.difficulty - target));
  const lastAt = (t: TaskCandidate) => lastAttemptAt.get(t.id) ?? -1; // never attempted = oldest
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
