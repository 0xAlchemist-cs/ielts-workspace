/* ── Goal plan + progress charts regression ──────────────────────────────────
 *
 * The Progress page used to be text-only, and the target band the learner
 * sets in Settings fed nothing but a per-skill state label. New contract —
 * the plan and every chart are derived from the SAME evidence the readiness
 * card already uses, under the evidence policy (src/lib/evidence.ts):
 *
 *  G1 the plan is anchored on the target band from Settings; with no target
 *     it says so and never invents a gap;
 *  G2 a skill's current band is the mean of LIVE graded samples only — a
 *     mock-graded attempt never draws a band (single evidence gate);
 *  G3 a skill without graded samples has NO band (null), is flagged as
 *     needing evidence and gets a concrete next action — never a 0 or a guess;
 *  G4 priority order = largest gap first, then unmeasured skills, then
 *     on-track / strong; changing the target re-aims the order and never
 *     touches a history row;
 *  G5 the daily minute split follows the priority and always sums to the
 *     learner's daily minutes;
 *  G6 trend series are time-sorted, exclude mock rows and keep each point's
 *     evidence source;
 *  G7 the activity heatmap buckets by LOCAL day (todayKey), covers the
 *     learner's real span, is week-aligned, and counts only real event rows;
 *  G8 the memory ladder counts every retrieval item exactly once;
 *  G9 CET has no score model → no bands, no gaps, no minute split;
 *  G10 building the plan and the charts writes nothing;
 *  G11 the chart scale covers the whole band range — a band below 4 (a real
 *     learner's reading practice grades at 3.0) is drawn, not clipped off.
 *
 * Runs on an ISOLATED database (data/test-fixtures/goal-plan-test.db): the
 * production app.db is only ever opened READ-ONLY (schema DDL copy). Every
 * src/ import is dynamic and happens AFTER process.env.IELTS_DB_PATH is set —
 * never add a static import of ../src here, it would eagerly open the
 * default DB.
 *
 * Run: npx tsx scripts/verify-goal-plan.ts   */

import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { GoalPlan } from "../src/lib/goal-plan-types"; // type-only: erased at runtime, never opens the default DB

const ROOT = path.resolve(import.meta.dirname, "..");
const ISO_DB = path.join(ROOT, "data", "test-fixtures", "goal-plan-test.db");
process.env.IELTS_DB_PATH = ISO_DB;

const DEFAULT_DB = path.join(ROOT, "data", "app.db");
if (!fs.existsSync(DEFAULT_DB)) {
  console.error("data/app.db not found — run `npm run db:push` first (CI does this before verify:all).");
  process.exit(1);
}
for (const p of [ISO_DB, `${ISO_DB}-wal`, `${ISO_DB}-shm`]) {
  if (fs.existsSync(p)) fs.rmSync(p);
}
const schemaSource = new Database(DEFAULT_DB, { readonly: true });
try {
  const ddl = schemaSource
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL " +
      "AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { sql: string }[];
  const iso = new Database(ISO_DB);
  try {
    iso.pragma("foreign_keys = OFF");
    for (const { sql } of ddl) iso.prepare(sql).run();
  } finally {
    iso.close();
  }
} finally {
  schemaSource.close();
}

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
const near = (a: number | null | undefined, b: number) => typeof a === "number" && Math.abs(a - b) < 1e-9;

async function main() {
  const { db } = await import("../src/db");
  const {
    users, learningProfiles, writingAttempts, ieltsAttempts, retrievalItems, reviewHistory,
    chunkEvents, chunks: chunksT, contentHistory, userProgress, learningSnapshots,
  } = await import("../src/db/schema");
  const { eq, sql } = await import("drizzle-orm");
  const { todayKey } = await import("../src/lib/text");
  const { buildReadiness, setTargetBand } = await import("../src/server/services/readiness");
  const { learner } = await import("../src/server/services/learner");
  const { buildGoalPlan } = await import("../src/server/services/goal-plan");
  const { buildProgressCharts } = await import("../src/server/services/progress-charts");
  const { splitMinutesByGap, localDayKey, heatmapRange, bandShare } = await import("../src/lib/goal-plan-math");

  type Exam = "ielts" | "cet4" | "cet6";
  async function mkUser(name: string, exam: Exam, targetBand: number | null, dailyMinutes = 45) {
    const [u] = await db.insert(users).values({ name, examProfile: exam }).returning({ id: users.id });
    await db.insert(learningProfiles).values({ userId: u.id, cefr: "B1", immersionLevel: 1, dailyMinutes, targetBand });
    return u.id;
  }
  const skillOf = (plan: GoalPlan, skill: string) => plan.skills.find((s) => s.skill === skill)!;
  const liveEssay = (userId: number, band: number, at: number) =>
    db.insert(writingAttempts).values({
      userId, taskType: "task2", prompt: "p", text: "essay",
      feedback: { overallEstimate: band, isMock: false }, ieltsScores: { lexical: band }, createdAt: at,
    });

  // local-time helper: h:mm on a day relative to today (DST-safe construction)
  const now = new Date();
  const at = (dayOffset: number, h: number, mi: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
    d.setHours(h, mi, 0, 0);
    return d.getTime();
  };
  const dayKey = (dayOffset: number) => todayKey(new Date(at(dayOffset, 12, 0)));

  /* ── G7 (pure) · local-day bucketing ─────────────────────────────────── */
  check("G7: 00:05 local belongs to today, 23:55 to yesterday",
    localDayKey(at(0, 0, 5)) === todayKey() && localDayKey(at(-1, 23, 55)) === dayKey(-1),
    `${localDayKey(at(0, 0, 5))} / ${localDayKey(at(-1, 23, 55))} vs ${todayKey()} / ${dayKey(-1)}`);

  /* ── G1/G3 · no target, no evidence → no invented gap ─────────────────── */
  const fresh = await mkUser("__gp_fresh__", "ielts", null);
  const pFresh = await buildGoalPlan(fresh, "ielts");
  check("G1: target unset → plan.targetBand null, IELTS still supports a target",
    pFresh.targetBand === null && pFresh.supportsTarget === true);
  check("G3: no graded samples → every skill has null band and null gap",
    pFresh.skills.length === 4 && pFresh.skills.every((s) => s.currentBand === null && s.gap === null));
  check("G3: unmeasured skills are 'none' with 3 samples needed and an action",
    pFresh.skills.every((s) => s.state === "none" && s.samplesNeeded === 3 && s.action.href.length > 0 && s.action.en.length > 0 && s.action.zh.length > 0));
  check("G1: no evidence → no overall band and no ladder",
    pFresh.overallBand === null && pFresh.ladder.length === 0 && pFresh.ladderSkill === null);
  check("G4/G5: no target means no target ranking or time allocation",
    pFresh.skills.every((s) => s.rank === null && s.minutes === null));
  await setTargetBand(fresh, 7);
  const firstTarget = await buildGoalPlan(fresh, "ielts");
  check("G4: an explicit target ranks empty baselines to guide evidence gathering",
    firstTarget.priority.map((s) => s.rank).join(",") === "1,2,3,4");
  check("G5: with a target, allocated minutes sum to the learner's budget",
    firstTarget.skills.reduce((a, s) => a + (s.minutes ?? 0), 0) === firstTarget.dailyMinutes);


  /* ── G2 · mock-graded essays never draw a band ────────────────────────── */
  const mockUser = await mkUser("__gp_mock__", "ielts", 7);
  for (const band of [7.5, 8, 7]) {
    await db.insert(writingAttempts).values({
      userId: mockUser, taskType: "task2", prompt: "p", text: "essay",
      feedback: { overallEstimate: band, isMock: true }, ieltsScores: { lexical: band },
    });
  }
  const pMock = await buildGoalPlan(mockUser, "ielts");
  const wMock = skillOf(pMock, "writing");
  check("G2: three mock essays → writing has no band, no evidence count, no gap",
    wMock.currentBand === null && wMock.evidenceCount === 0 && wMock.gap === null,
    `band=${wMock.currentBand} n=${wMock.evidenceCount} gap=${wMock.gap}`);
  const cMock = await buildProgressCharts(mockUser, "ielts");
  const tMock = cMock.trend!.find((t) => t.skill === "writing")!;
  check("G6: trend series for a mock-only skill is empty (no pseudo-band points)",
    tMock.points.length === 0, `points=${tMock.points.length}`);

  /* ── G2–G6 · the real case: weak writing, on-track reading, two blanks ── */
  const gapUser = await mkUser("__gp_gap__", "ielts", 7);
  await liveEssay(gapUser, 5.5, at(-9, 10, 0));
  await liveEssay(gapUser, 6.0, at(-8, 10, 0));
  await liveEssay(gapUser, 6.5, at(-7, 10, 0));
  // one mock essay in between — it is activity, never a band
  await db.insert(writingAttempts).values({
    userId: gapUser, taskType: "task2", prompt: "p", text: "essay",
    feedback: { overallEstimate: 9, isMock: true }, ieltsScores: {}, createdAt: at(-6, 10, 0),
  });
  for (let i = 0; i < 4; i++) {
    await db.insert(ieltsAttempts).values({
      userId: gapUser, taskId: 700 + i, mode: "learning",
      responses: { taskSkill: "reading" }, band: 7, subSkillResults: [], createdAt: at(-5 + i, 15, 0),
    });
  }
  // unattributed attempt (no taskSkill) belongs to neither skill — readiness P2 rule
  await db.insert(ieltsAttempts).values({
    userId: gapUser, taskId: 799, mode: "learning", responses: {}, band: 8, subSkillResults: [], createdAt: at(-1, 9, 0),
  });

  const p1 = await buildGoalPlan(gapUser, "ielts");
  const w1 = skillOf(p1, "writing");
  const r1 = skillOf(p1, "reading");
  check("G2: writing band = mean of the 3 live essays (6.0), mock essay excluded",
    near(w1.currentBand, 6) && w1.evidenceCount === 3, `band=${w1.currentBand} n=${w1.evidenceCount}`);
  check("G2: band source is recorded (writing = live AI band)",
    w1.source === "ai_band_live", String(w1.source));
  check("G4: gap = target − current (7.0 − 6.0 = 1.0) and state needs_work",
    near(w1.gap, 1) && w1.state === "needs_work", `gap=${w1.gap} state=${w1.state}`);
  check("G3: samplesNeeded is 0 once the reading is reliable (≥3 samples)",
    w1.samplesNeeded === 0 && r1.samplesNeeded === 0 && skillOf(p1, "listening").samplesNeeded === 3);
  check("G2: reading band comes only from attributed attempts (4×7.0), unattributed excluded",
    near(r1.currentBand, 7) && r1.evidenceCount === 4 && r1.source === "deterministic_grade",
    `band=${r1.currentBand} n=${r1.evidenceCount} src=${r1.source}`);
  check("G4: on_track when within 0.5 of target, gap 0",
    r1.state === "on_track" && near(r1.gap, 0), `state=${r1.state} gap=${r1.gap}`);
  check("G4: priority = largest gap first, then unmeasured, then on-track",
    p1.priority.map((s) => s.skill).join(",") === "writing,listening,speaking,reading",
    p1.priority.map((s) => s.skill).join(","));
  check("G4: rank numbers follow the priority order",
    p1.priority.map((s) => s.rank).join(",") === "1,2,3,4", p1.priority.map((s) => s.rank).join(","));
  check("G2: overall band = mean of measured skills (6.0, 7.0 → 6.5)",
    near(p1.overallBand, 6.5), `overall=${p1.overallBand}`);
  check("G4: ladder climbs the first priority skill in half-band steps",
    p1.ladderSkill === "writing" && p1.ladder.map((l) => `${l.band}:${l.reached}`).join(",") === "6:true,6.5:false,7:false",
    `${p1.ladderSkill} ${p1.ladder.map((l) => `${l.band}:${l.reached}`).join(",")}`);

  const mins1 = p1.skills.map((s) => s.minutes ?? 0);
  const sum1 = mins1.reduce((a, b) => a + b, 0);
  check("G5: minute split sums to daily minutes (45)", sum1 === 45, `sum=${sum1} [${mins1.join(",")}]`);
  check("G5: the biggest gap gets the most minutes; on-track the least",
    (w1.minutes ?? 0) > (skillOf(p1, "listening").minutes ?? 0) && (skillOf(p1, "listening").minutes ?? 0) > (r1.minutes ?? 0),
    `writing=${w1.minutes} listening=${skillOf(p1, "listening").minutes} reading=${r1.minutes}`);
  const again = splitMinutesByGap(45, p1.skills.map((s) => ({ state: s.state, gap: s.gap })));
  check("G5: split is deterministic (same input → same minutes)",
    again.join(",") === mins1.join(","), `${again.join(",")} vs ${mins1.join(",")}`);

  const c1 = await buildProgressCharts(gapUser, "ielts");
  const trends = c1.trend!;
  check("G6: trend covers the four IELTS skills, each carrying the target band",
    trends.length === 4 && trends.every((t) => t.targetBand === 7));
  const wt = trends.find((t) => t.skill === "writing")!;
  check("G6: writing trend has the 3 live points, oldest first, all live-sourced",
    wt.points.length === 3 &&
    wt.points.every((p, i, arr) => i === 0 || p.at > arr[i - 1].at) &&
    wt.points.every((p) => p.source === "ai_band_live"),
    `points=${wt.points.map((p) => `${p.band}@${p.at}`).join(" ")}`);
  check("G6: no trend point carries a mock band (the 9.0 essay is absent)",
    trends.every((t) => t.points.every((p) => p.band !== 9)));
  const rt = trends.find((t) => t.skill === "reading")!;
  check("G6: reading trend = 4 practice-graded points, deterministic source",
    rt.points.length === 4 && rt.points.every((p) => p.source === "deterministic_grade" && p.band === 7));
  check("G6: listening/speaking have no points and say what creates evidence",
    trends.filter((t) => t.skill === "listening" || t.skill === "speaking").every((t) => t.points.length === 0 && t.how.en.length > 0 && t.how.zh.length > 0));

  /* ── G4 · changing the target re-aims, history untouched ──────────────── */
  const historyBefore = (
    await db.select({ n: sql<number>`count(*)` }).from(writingAttempts).where(eq(writingAttempts.userId, gapUser))
  )[0].n + (
    await db.select({ n: sql<number>`count(*)` }).from(ieltsAttempts).where(eq(ieltsAttempts.userId, gapUser))
  )[0].n;
  await setTargetBand(gapUser, 6);
  const p2 = await buildGoalPlan(gapUser, "ielts");
  const historyAfter = (
    await db.select({ n: sql<number>`count(*)` }).from(writingAttempts).where(eq(writingAttempts.userId, gapUser))
  )[0].n + (
    await db.select({ n: sql<number>`count(*)` }).from(ieltsAttempts).where(eq(ieltsAttempts.userId, gapUser))
  )[0].n;
  check("G4: target 7.0 → 6.0 re-reads the plan (writing on_track gap 0, reading strong)",
    p2.targetBand === 6 && skillOf(p2, "writing").state === "on_track" && near(skillOf(p2, "writing").gap, 0) && skillOf(p2, "reading").state === "strong",
    `writing=${skillOf(p2, "writing").state}/${skillOf(p2, "writing").gap} reading=${skillOf(p2, "reading").state}`);
  check("G4: unmeasured skills now lead, then on-track, then strong",
    p2.priority.map((s) => s.skill).join(",") === "listening,speaking,writing,reading",
    p2.priority.map((s) => s.skill).join(","));
  check("G4: no measured skill is below target → no ladder",
    p2.ladder.length === 0 && p2.ladderSkill === null);
  check("G5: re-aimed split still sums to 45", p2.skills.reduce((a, s) => a + (s.minutes ?? 0), 0) === 45);
  check("G4: history rows untouched by the target change", historyBefore === historyAfter, `${historyBefore} → ${historyAfter}`);

  // readiness itself now exposes the numeric mean (the plan reads it, never a dev string)
  const rd = await buildReadiness(gapUser, "ielts");
  check("readiness exposes meanBand: writing 6.0, listening null (no evidence)",
    near(rd.skills.find((s) => s.skill === "writing")?.meanBand, 6) && rd.skills.find((s) => s.skill === "listening")?.meanBand === null,
    JSON.stringify(rd.skills.map((s) => [s.skill, s.meanBand])));

  /* ── G7 · activity heatmap ────────────────────────────────────────────── */
  const heatUser = await mkUser("__gp_heat__", "ielts", 6.5);
  const [chunk] = await db.insert(chunksT).values({
    userId: heatUser, text: "heatmap chunk", meaningEn: "en", meaningZh: "zh", pattern: "p", examples: ["Example."],
  }).returning({ id: chunksT.id });
  const [item] = await db.insert(retrievalItems).values({
    userId: heatUser, itemType: "chunk", itemId: chunk.id, dueAt: at(-3, 9, 0),
  }).returning({ id: retrievalItems.id });
  await db.insert(reviewHistory).values({
    retrievalItemId: item.id, userId: heatUser, mode: "production", prompt: "p", expected: "e", userResponse: "u",
    correct: 1, quality: 4, createdAt: at(-2, 23, 50),
  });
  await db.insert(chunkEvents).values({ userId: heatUser, chunkId: chunk.id, type: "analysis", createdAt: at(-1, 0, 10) });
  await db.insert(writingAttempts).values({
    userId: heatUser, taskType: "task2", prompt: "p", text: "essay",
    feedback: { overallEstimate: 6, isMock: true }, ieltsScores: {}, createdAt: at(-1, 12, 0),
  });
  // the learner's first act, 40 days back — the range must reach it
  await db.insert(reviewHistory).values({
    retrievalItemId: item.id, userId: heatUser, mode: "cloze", prompt: "p", expected: "e", userResponse: "u",
    correct: 0, quality: 2, createdAt: at(-40, 9, 0),
  });
  // reading session opened on day −5 and revisited on day −4 → one act each day
  await db.insert(contentHistory).values({
    userId: heatUser, contentId: 424242, skill: "reading",
    startedAt: at(-5, 10, 0), lastUsedAt: at(-4, 10, 0), timesUsed: 2, completionStatus: "completed",
  });

  const cHeat = await buildProgressCharts(heatUser, "ielts");
  const hm = cHeat.activity;
  const countAt = (off: number) => hm.days.find((d) => d.date === dayKey(off))?.count;
  check("G7: an act at 23:50 lands on that local day, 00:10 on the next",
    countAt(-2) === 1 && countAt(-1) === 2, `day-2=${countAt(-2)} day-1=${countAt(-1)}`);
  check("G7: a mock-graded essay is still an act the learner performed (activity, not a band)",
    countAt(-1) === 2);
  check("G7: the range reaches the learner's first act (40 days back)",
    countAt(-40) === 1 && hm.days[0].date <= dayKey(-40), `first=${hm.days[0].date} need<=${dayKey(-40)}`);
  check("G7: a reading session counts once on the start day and once on a later revisit day",
    countAt(-5) === 1 && countAt(-4) === 1, `day-5=${countAt(-5)} day-4=${countAt(-4)}`);
  const past = hm.days.filter((d) => !d.future);
  check("G7: whole weeks Monday → Sunday, today is the last real day, the rest of the week is marked future",
    past.length >= 41 && hm.days.length % 7 === 0 && past[past.length - 1].date === todayKey() &&
      new Date(`${hm.days[0].date}T00:00:00`).getDay() === 1 &&
      hm.days.every((d) => d.future === (d.date > todayKey()) && (!d.future || d.count === 0)),
    `len=${hm.days.length} first=${hm.days[0].date} last=${past[past.length - 1].date}`);
  check("G7: totals match the inserted acts (6) on 5 distinct days",
    hm.total === 6 && hm.activeDays === 5 && hm.max === 2, `total=${hm.total} active=${hm.activeDays} max=${hm.max}`);
  check("G7: current streak counts back through yesterday (−2, −1 → 2), longest is also 2",
    hm.currentStreak === 2 && hm.longestStreak === 2, `cur=${hm.currentStreak} long=${hm.longestStreak}`);
  const far = heatmapRange(at(-400, 12, 0), now.getTime());
  const short = heatmapRange(null, now.getTime());
  check("G7: the range is never longer than half a year (182 days) and never shorter than 4 weeks",
    Math.round((far.endTs - far.startTs) / 86_400_000) + 1 === 182 &&
      Math.round((short.endTs - short.startTs) / 86_400_000) + 1 >= 28,
    `far=${Math.round((far.endTs - far.startTs) / 86_400_000) + 1} short=${Math.round((short.endTs - short.startTs) / 86_400_000) + 1}`);
  const cFresh = await buildProgressCharts(fresh, "ielts");
  check("G7: a fresh learner gets an empty but well-formed heatmap (whole weeks, no streaks)",
    cFresh.activity.total === 0 && cFresh.activity.activeDays === 0 && cFresh.activity.currentStreak === 0 &&
      cFresh.activity.days.length >= 28 && cFresh.activity.days.length % 7 === 0 &&
      cFresh.activity.days.every((d) => d.count === 0),
    `total=${cFresh.activity.total} len=${cFresh.activity.days.length}`);

  /* ── G8 · memory ladder ────────────────────────────────────────────────── */
  const memUser = await mkUser("__gp_mem__", "ielts", 6.5);
  const base = { achievedAt: {}, contexts: [], productionHits: 0, productionMisses: 0, contextualHits: 0, contextualMisses: 0 };
  const ladderStates = ["exposure", "understanding", "recognition", "retrieval", "usage", "transfer", "retention"] as const;
  const wanted = { exposure: 3, understanding: 1, recognition: 2, retrieval: 1, usage: 0, transfer: 0, retention: 1 };
  let n = 0;
  for (const state of ladderStates) {
    for (let i = 0; i < wanted[state]; i++, n++) {
      await db.insert(retrievalItems).values({
        userId: memUser, itemType: "vocab", itemId: 5000 + n, dueAt: at(-1, 8, 0),
        learningState: { ...base, state } as never,
      });
    }
  }
  // legacy row whose state key is missing → the bottom rung, never dropped
  await db.insert(retrievalItems).values({
    userId: memUser, itemType: "vocab", itemId: 5999, dueAt: at(-1, 8, 0), learningState: { ...base } as never,
  });
  const cMem = await buildProgressCharts(memUser, "ielts");
  check("G8: ladder lists the 7 states in learning order",
    cMem.memory.map((m) => m.state).join(",") === ladderStates.join(","), cMem.memory.map((m) => m.state).join(","));
  check("G8: every retrieval item is counted exactly once (8 + 1 legacy = 9)",
    cMem.memoryTotal === 9 && cMem.memory.reduce((a, m) => a + m.count, 0) === 9,
    `total=${cMem.memoryTotal} sum=${cMem.memory.reduce((a, m) => a + m.count, 0)}`);
  check("G8: a legacy row without a state falls to the bottom rung",
    cMem.memory[0].count === 4, `exposure=${cMem.memory[0].count}`);
  // 9 items: 4 sit at exposure (3 + the legacy row), 5 have climbed higher
  check("G8: 'reached' is cumulative — every item at a rung or above (9 → 5 → 4 → 2 → 1 → 1 → 1)",
    cMem.memory.map((m) => m.reached).join(",") === "9,5,4,2,1,1,1", cMem.memory.map((m) => m.reached).join(","));
  check("G8: another learner's items never leak into this ladder",
    (await buildProgressCharts(fresh, "ielts")).memoryTotal === 0);

  /* ── G9 · CET has no score model ──────────────────────────────────────── */
  const cetUser = await mkUser("__gp_cet__", "cet4", null);
  const pCet = await buildGoalPlan(cetUser, "cet4");
  check("G9: CET plan declares no target support and carries no bands/gaps/ranks/minutes",
    pCet.supportsTarget === false && pCet.targetBand === null && pCet.ladder.length === 0 &&
      pCet.skills.length > 0 && pCet.skills.every((s) => s.currentBand === null && s.gap === null && s.rank === null && s.minutes === null),
    JSON.stringify(pCet.skills.map((s) => [s.skill, s.currentBand, s.gap, s.rank, s.minutes])));
  const cCet = await buildProgressCharts(cetUser, "cet4");
  check("G9: CET gets activity + memory charts but no band trend",
    cCet.trend === null && cCet.activity.days.length > 0 && cCet.memory.length === 7);

  /* ── G10 · derived on demand — nothing is written ─────────────────────── */
  const derivedBefore = {
    progress: (await db.select({ n: sql<number>`count(*)` }).from(userProgress))[0].n,
    snapshots: (await db.select({ n: sql<number>`count(*)` }).from(learningSnapshots))[0].n,
  };
  for (const [uid, exam] of [[fresh, "ielts"], [gapUser, "ielts"], [heatUser, "ielts"], [memUser, "ielts"], [cetUser, "cet4"]] as const) {
    await buildGoalPlan(uid, exam);
    await buildProgressCharts(uid, exam);
  }
  const derivedAfter = {
    progress: (await db.select({ n: sql<number>`count(*)` }).from(userProgress))[0].n,
    snapshots: (await db.select({ n: sql<number>`count(*)` }).from(learningSnapshots))[0].n,
  };
  check("G10: building plan + charts writes no progress rows and no snapshots",
    derivedBefore.progress === derivedAfter.progress && derivedBefore.snapshots === derivedAfter.snapshots,
    JSON.stringify({ derivedBefore, derivedAfter }));

  /* ── G11 · the charts can draw every band the data hands them ───────────
   * The chart scale started at band 4, so a learner whose reading practice
   * grades at 3.0 fell off the picture: an invisible point, a bar with a
   * negative width. The real learner's database holds exactly that band. */
  const lowUser = await mkUser("__gp_low__", "ielts", 6.5);
  for (let i = 0; i < 3; i++) {
    await db.insert(ieltsAttempts).values({
      userId: lowUser, taskId: 810 + i, mode: "learning",
      responses: { taskSkill: "reading" }, band: 3, subSkillResults: [], createdAt: at(-4 + i, 15, 0),
    });
  }
  const pLow = await buildGoalPlan(lowUser, "ielts");
  const cLow = await buildProgressCharts(lowUser, "ielts");
  const drawn = [
    ...pLow.skills.flatMap((s) => [s.currentBand, s.targetBand]),
    ...(cLow.trend ?? []).flatMap((t) => [t.targetBand, ...t.points.map((p) => p.band)]),
  ].filter((b): b is number => typeof b === "number");
  const hasScale = typeof bandShare === "function";
  check("G11: the chart math exports bandShare", hasScale);
  if (hasScale) {
    check("G11: the fixture really holds a band below 4 (the case that used to vanish)",
      drawn.includes(3) && near(skillOf(pLow, "reading").currentBand, 3), `bands=${drawn.join(",")}`);
    check("G11: every band the plan and the trend draw lands inside the chart scale",
      drawn.length >= 6 && drawn.every((b) => bandShare(b) > 0 && bandShare(b) < 1), `bands=${drawn.join(",")}`);
    check("G11: band 3.0 sits at one third of the scale — below 5.0, far below the 6.5 target",
      near(bandShare(3), 1 / 3) && bandShare(3) < bandShare(5) && bandShare(5) < bandShare(6.5),
      `${bandShare(3)} / ${bandShare(5)} / ${bandShare(6.5)}`);
    check("G11: the scale is the whole band range 0–9 and clamps stray values",
      bandShare(0) === 0 && bandShare(9) === 1 && bandShare(-1) === 0 && bandShare(12) === 1);
    const halfBands = Array.from({ length: 19 }, (_, i) => i / 2);
    check("G11: the scale rises monotonically over every half band 0–9",
      halfBands.every((b, i) => i === 0 || bandShare(halfBands[i - 1]) < bandShare(b)));
  }

  const historyUser = await mkUser("__gp_long_history__", "ielts", 7);
  const old = at(-75, 11, 0);
  await liveEssay(historyUser, 9, old);
  for (let ago = 12; ago > 0; ago--) await liveEssay(historyUser, 5, at(-ago, 11, 0));
  const read = learner(historyUser);
  const [historyPlan, historyCharts] = await Promise.all([buildGoalPlan(read, "ielts"), buildProgressCharts(read, "ielts")]);
  const writing = historyCharts.trend?.find((t) => t.skill === "writing");
  check("G12: all 13 grades trend chronologically, but only the latest 10 drive the goal",
    writing?.points.length === 13 && writing.points[0].at === old && writing.points[0].band === 9 &&
    skillOf(historyPlan, "writing").currentBand === 5 && skillOf(historyPlan, "writing").gap === 2);
  check("G12: the oldest essay contributes exactly one act on its local date",
    historyCharts.activity.days.find((d) => d.date === localDayKey(old))?.count === 1 && historyCharts.activity.total === 13);
  await liveEssay(historyUser, 8, at(0, 12, 0));
  const freshRead = learner(historyUser);
  const [nextPlan, nextCharts] = await Promise.all([buildGoalPlan(freshRead, "ielts"), buildProgressCharts(freshRead, "ielts")]);
  check("G12: a new read after a grade sees it in the bounded sample, trend and activity",
    near(skillOf(nextPlan, "writing").currentBand, 5.3) && nextCharts.activity.total === 14 &&
    nextCharts.trend?.find((t) => t.skill === "writing")?.points.at(-1)?.band === 8);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) {
    console.log("\nFAILURES:");
    for (const f of findings) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
