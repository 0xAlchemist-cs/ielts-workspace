import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const ROOT = path.resolve(import.meta.dirname, "..");
const ISO_DB = path.join(ROOT, "data", "test-fixtures", "evidence-policy-test.db");
process.env.IELTS_DB_PATH = ISO_DB;

const DEFAULT_DB = path.join(ROOT, "data", "app.db");
if (!fs.existsSync(DEFAULT_DB)) {
  console.error("data/app.db not found — run `npm run db:push` first.");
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

async function main() {
  const { db } = await import("../src/db");
  const { users, learningProfiles, speakingAttempts, writingAttempts, ieltsTasks } = await import("../src/db/schema");

  const [u] = await db.insert(users).values({ name: "__evidence__" }).returning({ id: users.id });
  const uid = u.id;
  await db.insert(learningProfiles).values({ userId: uid });

  // one real graded attempt + one offline-fallback attempt (isMock at the
  // TOP LEVEL of feedback, pseudo-band in ieltsScores) — the exact shapes
  // the routes persist
  await db.insert(speakingAttempts).values({
    userId: uid, prompt: "p", transcript: "t",
    feedback: { overallEstimate: 7.0, isMock: false, summary: "live" },
    ieltsScores: { fluency: 7, grammar: 7, lexical: 7 }, usedChunkIds: [], round: 1,
  });
  await db.insert(speakingAttempts).values({
    userId: uid, prompt: "p", transcript: "t",
    feedback: { overallEstimate: 5.5, isMock: true, summary: "offline fallback" },
    ieltsScores: { fluency: 5.5, grammar: 5.5, lexical: 5.5 }, usedChunkIds: [], round: 1,
  });

  /* ── E2 · every band consumer agrees (conflict-of-sources red test) ── */
  const { getDashboardStats } = await import("../src/server/services/progress");
  const stats = await getDashboardStats(uid);
  check("E2: dashboard speakingBands show the REAL band (7.0)",
    Array.isArray(stats.speakingBands) && stats.speakingBands.includes(7),
    `bands=${JSON.stringify(stats.speakingBands)}`);
  check("E2: dashboard speakingBands never include the mock pseudo-band (5.5)",
    Array.isArray(stats.speakingBands) && !stats.speakingBands.includes(5.5),
    `bands=${JSON.stringify(stats.speakingBands)}`);

  const { computeFullProfile } = await import("../src/server/services/learning-profile");
  const profile = await computeFullProfile(uid);
  const fluency = profile.speaking.find((d) => d.key === "fluency");
  check("E2: full profile counts only the real attempt (fluency from band 7 → 78)",
    fluency?.score === 78, `score=${fluency?.score}`);

  const { buildReadiness } = await import("../src/server/services/readiness");
  const snapshot = await buildReadiness(uid, "ielts");
  const speak = snapshot.skills.find((s) => s.skill === "speaking");
  check("E2: readiness evidence counts the real band row once (not the mock)",
    (speak?.devExplanation.evidence ?? []).some((e) => e.includes("1")), JSON.stringify(speak?.devExplanation.evidence));

  const { attemptBandEvidence, practiceEvidence } = await import("../src/lib/evidence");
  const { buildGoalPlan } = await import("../src/server/services/goal-plan");
  const { buildProgressCharts } = await import("../src/server/services/progress-charts");
  const { learner } = await import("../src/server/services/learner");
  const { setTargetBand } = await import("../src/server/services/readiness");
  const { computeMissionDecision } = await import("../src/server/services/priority-engine");
  check("legacy overall grade is accepted", attemptBandEvidence({ feedback: null, scores: { overallEstimate: 6 } }) === 6);
  check("out-of-range, fractional, zero and non-number bands are not usable", [10, 6.2, 0, 0.5, "7"].every((v) =>
    attemptBandEvidence({ feedback: { overallEstimate: v }, scores: {} }) === undefined));
  check("a usable feedback band takes precedence over the legacy field",
    attemptBandEvidence({ feedback: { overallEstimate: 7 }, scores: { overallEstimate: 6 } }) === 7);

  check("imported full-test practice retains its band; passage projection still retains raw accuracy",
    practiceEvidence({ responses: { taskSkill: "reading", source: "ieltscb", external: { bandBasis: "Practice Reading Estimate — full 40-question test" } }, score: 70, band: 6.5 })?.band === 6.5 &&
    practiceEvidence({ responses: { taskSkill: "reading", source: "ieltscb", external: { bandBasis: "passage practice reference" } }, score: 0, band: 2 })?.accuracy === 0 &&
    practiceEvidence({ responses: { taskSkill: "reading", source: "ieltscb", external: { bandBasis: "passage practice reference" } }, score: 0, band: 2 })?.band === undefined);

  const [fresh] = await db.insert(users).values({ name: "__evidence_fresh__" }).returning({ id: users.id });
  await db.insert(learningProfiles).values({ userId: fresh.id, ieltsOverall: 8 });
  const empty = await computeFullProfile(fresh.id);
  check("no samples do not produce retrieval accuracy or a weakest skill", empty.overall.every((d) => d.score === null) && empty.weakestLink === null);
  for (let i = 0; i < 3; i++) {
    await db.insert(writingAttempts).values({
      userId: fresh.id, taskType: "task2", prompt: "p", text: "sample",
      feedback: { overallEstimate: 5, isMock: false }, ieltsScores: { coherence: 6, lexical: 10 },
    });
  }
  const { evaluateAttempt } = await import("../src/server/services/ielts-engine");
  const questions = Array.from({ length: 5 }, () => ({ question: "Synthetic item", answer: "yes", subSkill: "detail" }));
  const [reading, listening] = await db.insert(ieltsTasks).values([
    { taskType: "reading_passage", skill: "reading", prompt: "p", topic: "synthetic", questions },
    { taskType: "listening_section", skill: "listening", prompt: "p", topic: "synthetic", questions },
  ]).returning({ id: ieltsTasks.id });
  const attempt = { userId: fresh.id, mode: "learning" as const, durationMinutes: 5 };
  const notGraded = await evaluateAttempt({ ...attempt, taskId: reading.id, responses: {} });
  const allWrong = await evaluateAttempt({ ...attempt, taskId: reading.id, responses: { "0": "no" } });
  await evaluateAttempt({ ...attempt, taskId: listening.id, responses: { "0": "yes", "1": "yes" } });
  check("blank practice is recorded but not measured; a wrong answer can produce a valid zero",
    notGraded.attemptId !== allWrong.attemptId && notGraded.score === null && allWrong.score === 0 && allWrong.band === null);
  const partial = await computeFullProfile(fresh.id);
  check("coherence has its own 3 grades; invalid or absent writing subscores remain unknown",
    partial.writing.find((d) => d.key === "coherence")?.score === 67 && partial.writing.filter((d) => d.score !== null).length === 1);
  check("a real 0 is ranked before 40 and is not confused with no reading evidence",
    partial.reading[0].score === 0 && partial.listening[0].score === 40 && partial.weakestLink?.skill === "reading" && empty.reading[0].score === null);
  const withoutTarget = await buildReadiness(fresh.id, "ielts");
  check("self-reported band is not a personal target; measured writing still has a band",
    withoutTarget.targetBand === null && withoutTarget.topGap === null && withoutTarget.skills.some((s) => s.skill === "writing" && s.state === "measured" && s.meanBand === 5));
  check("raw objective accuracy is not converted to a readiness/chart band",
    withoutTarget.skills.find((s) => s.skill === "reading")?.meanBand === null &&
    (await buildProgressCharts(fresh.id, "ielts")).trend?.find((s) => s.skill === "reading")?.points.length === 0);
  check("goal plan with no personal target has no gap, ranking or prescribed minutes",
    (await buildGoalPlan(fresh.id, "ielts")).skills.every((s) => s.gap === null && s.rank === null && s.minutes === null));
  for (const target of [7, 5, null]) {
    await setTargetBand(fresh.id, target);
    const [readiness, plan, charts] = await Promise.all([buildReadiness(fresh.id, "ielts"), buildGoalPlan(fresh.id, "ielts"), buildProgressCharts(fresh.id, "ielts")]);
    check(`target ${target} is consistent across readiness, plan and charts`,
      readiness.targetBand === target && plan.targetBand === target && charts.trend?.every((s) => s.targetBand === target) === true &&
      readiness.topGap?.skill === (target === 7 ? "writing" : undefined) &&
      plan.skills.find((s) => s.skill === "writing")?.gap === (target === null ? null : target - 5));
  }
  await setTargetBand(fresh.id, 7);
  const cet = await buildReadiness(fresh.id, "cet4");
  check("CET neither reads the IELTS target nor creates an IELTS gap", cet.targetBand === null && cet.topGap === null);
  const decision = await computeMissionDecision(fresh.id);
  check("priority consumes the same real zero", decision.rationale.primaryFocus.score === 0 && decision.rationale.primaryFocus.skill === "reading");

  const fault = new Error("injected evidence query failure");
  const broken = { ...learner(fresh.id), latestPractice: async () => { throw fault; } };
  const failed = await Promise.allSettled([getDashboardStats(broken), buildReadiness(broken, "ielts"), computeMissionDecision(broken)]);
  check("query failure propagates, rather than producing unknown or no gap",
    failed.every((r) => r.status === "rejected" && r.reason === fault));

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
