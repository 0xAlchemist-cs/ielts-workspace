/* ── Engine policy regression — pure functions, no database ─────────────────
 * The decision rules that used to live inside database-bound services are
 * pure modules under src/lib (focus-policy, error-lifecycle, multi-match,
 * body-stats). This suite pins their contracts without opening any database —
 * static imports below are of pure modules only (none imports src/db).
 *
 *  P1 rankByNeed: weakest VERIFIED dimension first, unmeasured skills last in
 *     profile order — and its first entry IS the weakest link the profile
 *     reported before the module existed (cross-checked on random profiles);
 *  P2 chooseFocus: the neediest skill leads unless it led last time — then the
 *     NEXT one in need, never a fixed rotation; an accelerating skill steps
 *     aside; the sub-skill is the chosen skill's own, never the leader's;
 *  P3 difficultyFor: verified dimensions only, mid when nothing is verified;
 *  P4 pickIeltsTask: hardest within tolerance, least recently practised among
 *     equals, the whole bank as fallback — and identical to the old bank-order
 *     rule when nothing was ever attempted (random cross-check);
 *  P5 the two defects the task pick fixes: a bank is no longer one task per
 *     skill × level forever, and a no-evidence learner is served mid, not the
 *     top band;
 *  P6 occurrenceCounter ≡ "which patterns occur in the text", overlaps
 *     included, with weights (random cross-check);
 *  P7 bodyStats ≡ the three expressions it replaced, quirks included;
 *  P8 nextErrorStreak: active → improving → stable → resolved, and a wrong
 *     answer restarts at active.
 *
 * Run: npx tsx scripts/verify-engine-policy.ts   */

import {
  rankByNeed, chooseFocus, difficultyFor, pickIeltsTask,
  type SkillProfile, type SkillStanding, type TaskCandidate,
} from "../src/lib/focus-policy";
import { nextErrorStreak, type ErrorStreak } from "../src/lib/error-lifecycle";
import { occurrenceCounter } from "../src/lib/multi-match";
import { bodyStats } from "../src/lib/body-stats";

let pass = 0;
let fail = 0;
const findings: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    findings.push(`${name}${detail ? ` — ${detail}` : ""}`);
  }
  console.log(`${ok ? "✓ PASS" : "✗ FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

/* deterministic randomness: the same suite run yields the same cases every time */
let seed = 0x1e4627;
const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;

const SKILLS = ["listening", "reading", "speaking", "writing"] as const;
const dim = () => ({
  label: `d${int(6)}`,
  // 0 and tiny scores must be ignored like null (never verified)
  score: pick([null, 0, 0.5, 1, 2, 12, 40, 55, 70, 88, 100] as const),
});
const randomProfile = (): SkillProfile => ({
  listening: Array.from({ length: int(5) }, dim),
  reading: Array.from({ length: int(5) }, dim),
  speaking: Array.from({ length: int(5) }, dim),
  writing: Array.from({ length: int(5) }, dim),
});

/* ── P1 ─────────────────────────────────────────────────────────────────── */
{
  const p: SkillProfile = {
    listening: [{ label: "detail", score: 70 }],
    reading: [{ label: "vocab", score: null }, { label: "detail", score: 30 }],
    speaking: [{ label: "fluency", score: 45 }],
    writing: [{ label: "grammar", score: 0 }], // 0 = never verified
  };
  const s = rankByNeed(p);
  check("P1: weakest verified dimension first, unmeasured last in profile order",
    s.map((x) => x.skill).join() === "reading,speaking,listening,writing"
    && s[0]!.score === 30 && s[0]!.subSkill === "detail"
    && s[3]!.score === null && s[3]!.subSkill === "Building first evidence",
    s.map((x) => `${x.skill}:${x.score}`).join(" "));

  // the rule computeFullProfile used for weakestLink before the module existed
  const oldWeakest = (prof: SkillProfile) => {
    const all = SKILLS.flatMap((skill) => prof[skill].map((d) => ({ skill, ...d })));
    const sorted = all.filter((d) => typeof d.score === "number" && d.score > 0).sort((a, b) => (a.score as number) - (b.score as number));
    return sorted[0]?.skill ?? "listening";
  };
  let mismatch = 0;
  let measuredLead = 0;
  for (let i = 0; i < 2000; i++) {
    const prof = randomProfile();
    const s2 = rankByNeed(prof);
    if (s2[0]!.skill !== oldWeakest(prof)) mismatch++;
    if (s2[0]!.score != null) measuredLead++;
    // need order holds: measured ascending, ties/unmeasured keep profile order
    for (let a = 1; a < s2.length; a++) {
      const x = s2[a - 1]!;
      const y = s2[a]!;
      if (x.score == null && y.score != null) mismatch++;
      if (x.score != null && y.score != null && y.score < x.score) mismatch++;
    }
  }
  check("P1: first entry is the profile's weakest link — 2,000 random profiles vs the previous rule", mismatch === 0, `${mismatch} mismatches, ${measuredLead} with a measured lead`);
}

/* ── P2 ─────────────────────────────────────────────────────────────────── */
{
  const standings: SkillStanding[] = [
    { skill: "writing", score: 30, subSkill: "grammar" },
    { skill: "speaking", score: 45, subSkill: "fluency" },
    { skill: "reading", score: 60, subSkill: "detail" },
    { skill: "listening", score: 70, subSkill: "connected speech" },
  ];
  const none: ReadonlySet<string> = new Set();
  const last = (skill: string) => ({ skill, date: "2026-01-01" });

  const fresh = chooseFocus({ standings, last: null, plateau: none, accelerating: none });
  check("P2: nothing practised yet → the neediest skill leads with its OWN sub-skill",
    fresh.skill === "writing" && fresh.subSkill === "grammar" && fresh.note === undefined);

  const rotated = chooseFocus({ standings, last: last("writing"), plateau: none, accelerating: none });
  check("P2: the leader led last time → the NEXT skill in need (not a fixed rotation)",
    rotated.skill === "speaking" && rotated.subSkill === "fluency"
    && /rotating to speaking/.test(rotated.note ?? ""), rotated.note);

  const stayed = chooseFocus({ standings, last: last("reading"), plateau: none, accelerating: none });
  check("P2: a different skill led last time → the neediest still leads", stayed.skill === "writing" && stayed.note === undefined);

  const skipped = chooseFocus({ standings, last: null, plateau: none, accelerating: new Set(["writing"]) });
  check("P2: an accelerating leader steps aside — and says so",
    skipped.skill === "speaking" && /accelerating/.test(skipped.note ?? ""), skipped.note);

  const both = chooseFocus({ standings, last: last("writing"), plateau: none, accelerating: new Set(["speaking"]) });
  check("P2: repeating AND the next one accelerating → the one after", both.skill === "reading", both.skill);

  const allFast = chooseFocus({ standings, last: null, plateau: none, accelerating: new Set(SKILLS) });
  check("P2: every skill accelerating → the neediest leads after all", allFast.skill === "writing" && allFast.note === undefined);

  const flat = chooseFocus({ standings, last: null, plateau: new Set(["writing"]), accelerating: none });
  check("P2: a plateaued focus is flagged (and only the focus)", flat.plateaued
    && !chooseFocus({ standings, last: null, plateau: new Set(["reading"]), accelerating: none }).plateaued);

  const unmeasured = chooseFocus({ standings: [{ skill: "listening", score: null, subSkill: "Building first evidence" }], last: null, plateau: none, accelerating: none });
  check("P2: an unmeasured focus scores neutral 50", unmeasured.score === 50 && unmeasured.skill === "listening");
}

/* ── P3 ─────────────────────────────────────────────────────────────────── */
{
  const d = difficultyFor([{ label: "a", score: null }, { label: "b", score: null }]);
  check("P3: nothing verified → mid difficulty with no evidence behind it", d.level === 3 && d.avg === null);
  check("P3: unverified dimensions neither inflate nor deflate",
    difficultyFor([{ label: "a", score: 80 }, { label: "b", score: null }]).avg === 80);
  check("P3: > 70 → 4, > 50 → 3, else 2 (boundaries: 70 stays 3, 50 drops to 2)",
    difficultyFor([{ label: "a", score: 71 }]).level === 4
    && difficultyFor([{ label: "a", score: 70 }]).level === 3
    && difficultyFor([{ label: "a", score: 51 }]).level === 3
    && difficultyFor([{ label: "a", score: 50 }]).level === 2);
}

/* ── P4 · P5 ────────────────────────────────────────────────────────────── */
{
  const bank: TaskCandidate[] = [
    { id: 1, difficulty: 2 }, { id: 2, difficulty: 3 }, { id: 3, difficulty: 3 }, { id: 4, difficulty: 4 }, { id: 5, difficulty: 5 },
  ];
  const never = new Map<number, number>();
  const first = (c: TaskCandidate | undefined) => c?.id;

  check("P4: hardest within tolerance, ties keep bank order", first(pickIeltsTask(bank, 3, 1, never)) === 4);
  check("P4: tolerance 0 serves exactly the level", first(pickIeltsTask(bank, 3, 0, never)) === 2);
  check("P4: the practised task waits behind one never attempted at the same difficulty; both tried → the older attempt first",
    first(pickIeltsTask(bank, 3, 0, new Map([[2, 500]]))) === 3
    && first(pickIeltsTask(bank, 3, 0, new Map([[2, 500], [3, 200]]))) === 3);
  check("P4: recency only breaks ties INSIDE the top difficulty — an untouched difficulty-2 task never beats a tried 4",
    first(pickIeltsTask(bank, 3, 1, new Map([[4, 900]]))) === 4);
  check("P4: nothing within tolerance → the whole bank, the task NEAREST the level; equally far → the easier one",
    first(pickIeltsTask([{ id: 9, difficulty: 5 }, { id: 10, difficulty: 1 }, { id: 11, difficulty: 2 }], 4, 0, never)) === 9
    && first(pickIeltsTask([{ id: 9, difficulty: 5 }, { id: 10, difficulty: 1 }], 3, 0, never)) === 10
    && first(pickIeltsTask([{ id: 9, difficulty: 5 }, { id: 10, difficulty: 1 }], 2, 0, never)) === 10,
  );
  check("P4: an empty bank yields no task", pickIeltsTask([], 3, 1, never) === undefined);

  // the rule selectAdaptiveTask used before (≤ level + 1, hardest first, bank order).
  // It differs only when NOTHING was within reach: it then took the bank's first row.
  const oldPick = (cands: TaskCandidate[], level: number) =>
    cands.filter((t) => t.difficulty <= level + 1).sort((a, b) => b.difficulty - a.difficulty)[0] ?? cands[0];
  let mismatch = 0;
  let comparable = 0;
  for (let i = 0; i < 2000; i++) {
    const cands: TaskCandidate[] = Array.from({ length: int(8) }, (_, k) => ({ id: k + 1, difficulty: 1 + int(5) }));
    const level = 2 + int(3);
    if (!cands.length || !cands.some((t) => t.difficulty <= level + 1)) continue; // the documented divergence
    comparable++;
    if (oldPick(cands, level)?.id !== pickIeltsTask(cands, level, 1, never)?.id) mismatch++;
  }
  check("P4: nothing ever attempted ≡ the previous bank-order rule — random banks with a reachable task", mismatch === 0, `${mismatch} mismatches over ${comparable} banks`);

  // P5 · the two defects, as the old rule behaves on them
  const levelBank: TaskCandidate[] = [{ id: 1, difficulty: 3 }, { id: 2, difficulty: 3 }, { id: 3, difficulty: 4 }];
  const served = pickIeltsTask(levelBank, 3, 0, never);
  const afterPractising = pickIeltsTask(levelBank, 3, 0, new Map([[served!.id, 1000]]));
  check("P5: a skill × level is no longer ONE task forever — the bank is visited in turn",
    served?.id === 1 && afterPractising?.id === 2, `first ${served?.id}, after practising it ${afterPractising?.id}`);
  check("P5: a no-evidence learner (level 3, tolerance 0) is served mid, not the top band",
    first(pickIeltsTask(levelBank, 3, 0, never)) === 1 && oldPick(levelBank, 3).id === 3,
    `new serves ${first(pickIeltsTask(levelBank, 3, 0, never))}, the old rule served ${oldPick(levelBank, 3).id}`);
}

/* ── P6 ─────────────────────────────────────────────────────────────────── */
{
  const reference = (patterns: string[], text: string, weights?: number[]) =>
    patterns.reduce((n, p, i) => (text.includes(p) ? n + (weights?.[i] ?? 1) : n), 0);
  check("P6: overlapping patterns are each counted once (an alternation regex would report one of \"ab\"/\"bc\" in \"abc\")",
    occurrenceCounter(["ab", "bc"])("abc") === 2 && occurrenceCounter(["aa"])("aaa") === 1);
  check("P6: weights are added once per occurring pattern",
    occurrenceCounter(["a", "b", "c"], { weights: [3, 5, 7] })("aXcYa") === 10);
  check("P6: an empty pattern occurs in every text, an empty text in none",
    occurrenceCounter(["", "x"])("y") === 1 && occurrenceCounter(["x"])("") === 0);

  const alphabet = ["a", "b", "c", " ", ".", "é", "中", "\n"];
  let mismatch = 0;
  let withWeights = 0;
  for (let i = 0; i < 8000; i++) {
    const text = Array.from({ length: int(14) }, () => pick(alphabet)).join("");
    const patterns = Array.from({ length: int(6) }, () => Array.from({ length: int(4) }, () => pick(alphabet.slice(0, 4))).join(""));
    const weighted = rnd() < 0.5;
    const weights = patterns.map(() => 1 + int(5));
    if (weighted) withWeights++;
    const got = occurrenceCounter(patterns, weighted ? { weights } : {})(text);
    const want = reference(patterns, text, weighted ? weights : undefined);
    if (got !== want) mismatch++;
  }
  check("P6: ≡ text.includes per pattern — 8,000 random cases", mismatch === 0, `${mismatch} mismatches, ${withWeights} weighted`);
  check("P6: matching is by code unit and case-sensitive (lowercase both sides for case-insensitivity)",
    occurrenceCounter(["Ab"])("ab") === 0 && occurrenceCounter(["Ab"])("xAb") === 1);
}

/* ── P7 ─────────────────────────────────────────────────────────────────── */
{
  const refWords = (b: string) => b.split(/\s+/).length;
  const refSentences = (b: string) => (b.match(/[.!?]\s/g)?.length ?? b.match(/[.!?]$/g)?.length ?? 0);
  const quirk = bodyStats(" a b ");
  check("P7: split()'s empty slots for leading AND trailing whitespace are reproduced (\" a b \" = 4, \"a b \" = 3)",
    quirk.words === 4 && bodyStats("a b ").words === 3 && bodyStats("a b").words === 2 && bodyStats("").words === 1, `words=${quirk.words}`);
  check("P7: sentences = enders followed by whitespace, else (none of those) a body that merely ends on one",
    bodyStats("One. Two! Three?").sentences === 2 && bodyStats("One. Two.").sentences === 1
    && bodyStats("Why?").sentences === 1 && bodyStats("No ender").sentences === 0,
    `sentences=${bodyStats("One. Two! Three?").sentences}`);
  check("P7: Latin share counts ASCII letters over code units", bodyStats("ab中中").latinShare === 0.5);

  const alphabet = ["a", "Z", "é", "中", " ", ".", "!", "?", "\n", "\t", "\u00a0", "\u2003", "\ufeff", "3"];
  let mismatch = 0;
  let nonEmpty = 0;
  for (let i = 0; i < 8000; i++) {
    const body = Array.from({ length: int(30) }, () => pick(alphabet)).join("");
    const s = bodyStats(body);
    if (!body.length) continue;
    nonEmpty++;
    const latin = (body.match(/[A-Za-z]/g)?.length ?? 0) / body.length;
    if (s.latinShare !== latin || s.words !== refWords(body) || s.sentences !== refSentences(body)) mismatch++;
  }
  check("P7: ≡ the three replaced expressions — 8,000 random texts incl. JS \\s outside ASCII", mismatch === 0, `${mismatch} mismatches over ${nonEmpty} texts`);
}

/* ── P8 ─────────────────────────────────────────────────────────────────── */
{
  const start: ErrorStreak = { status: "active", correctedCount: 0 };
  const one = nextErrorStreak(start, 5);
  const two = nextErrorStreak(one, 5);
  const three = nextErrorStreak(two, 5);
  check("P8: active → improving → stable → resolved on three right answers in a row",
    one.status === "improving" && two.status === "stable" && three.status === "resolved"
    && one.correctedCount === 1 && two.correctedCount === 2 && three.correctedCount === 3);
  const relapse = nextErrorStreak(three, 0);
  check("P8: a wrong answer sends a RESOLVED mistake back to active and restarts the streak",
    relapse.status === "active" && relapse.correctedCount === 0);
  const lucky = nextErrorStreak(relapse, 5);
  check("P8: one lucky correction after a relapse is only improving — resolved is earned again", lucky.status === "improving");
  const held = nextErrorStreak(two, 3);
  check("P8: an in-between grade leaves the streak untouched", held.status === "stable" && held.correctedCount === 2);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("\nFAILURES:");
  for (const f of findings) console.log(`  ✗ ${f}`);
  process.exit(1);
}
process.exit(0);
