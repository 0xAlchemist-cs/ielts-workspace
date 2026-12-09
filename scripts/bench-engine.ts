/** Engine benchmark — queries + SQL time + wall time per engine entry point.
 *
 * Measures the REAL decision path on a synthetic active learner inside an
 * isolated gate database (refuses to run anywhere else — the same contract as
 * every verify-* suite). Three numbers per entry point, median over BENCH_REPS
 * runs after one warm-up:
 *   queries  — SQL statements executed (every better-sqlite3 prepare)
 *   sql ms   — time spent inside SQLite
 *   total ms — wall time of the whole call (JS + SQL)
 * plus a per-table query breakdown for the composite page loads, so a
 * regression shows WHERE the extra reads come from.
 *
 * With `--budget` the same run becomes the gate's regression suite
 * (test:engine-budget): statement counts are deterministic, so each entry
 * point gets a ceiling and a breach fails the run — an N+1 that reintroduces
 * a query per item can no longer slip in unnoticed. Times are reported, never
 * asserted: they depend on the machine and the page cache.
 *
 * Run:  node scripts/with-test-db.mjs npx tsx scripts/bench-engine.ts [--budget]
 * Env:  BENCH_REPS  runs per entry point (default 5)
 *       BENCH_SCALE learner-size multiplier (default 1) — 4 shows scaling */
import { performance } from "node:perf_hooks";

if (process.env.IELTS_ENFORCE_TEST_ISOLATION !== "1" || !process.env.IELTS_DB_PATH) {
  console.error(
    "[bench-engine] refusing to run: not inside an isolated gate database.\n" +
    "  use: node scripts/with-test-db.mjs npx tsx scripts/bench-engine.ts",
  );
  process.exit(1);
}

const BUDGET = process.argv.includes("--budget");
const REPS = Math.max(1, Number(process.env.BENCH_REPS ?? 5));
const SCALE = Math.max(1, Number(process.env.BENCH_SCALE ?? 1));
const DAY = 86_400_000;

/** Statement ceilings per entry point (scale 1), calibrated so that the code
 *  before the Learner pass breaches them: its counts were 65 (mission), 33
 *  (decision), 12 (queue), 25 (story), 20 (dashboard), 102 / 37 (home). The
 *  headroom left covers optional reads only (a vocab card's audio probe, a
 *  fallback path) — an N+1 adds at least one statement per item. */
const QUERY_BUDGETS: Record<string, number> = {
  "generateTodayMission (fresh day)": 62,
  "computeMissionDecision": 26,
  "selectNextContent · reading": 10,
  "selectNextContent · listening": 10,
  "generateReviewQueue(10)": 8,
  "readMemoryPressure": 6,
  "buildReadiness": 8,
  "computeFullProfile": 11,
  "detectErrorPatterns": 2,
  "getTrajectory(30)": 3,
  "buildLearningMemory": 7,
  "buildLearningStory": 22,
  "buildGoalPlan": 9,
  "getReviewBalance": 2,
  "getStudyDayCount": 1,
  "buildProgressCharts · IELTS": 13,
  "buildProgressCharts · CET": 12,
  "Progress · page services (IELTS)": 32,
  "Profile · page services (IELTS)": 28,
  "selectAdaptiveTask": 18,
  "home · fresh day": 95,
  "home · mission exists": 34,
};

type Measure = { n: number; sqlMs: number; tables: Map<string, number> };
type Row = { name: string; queries: number; sqlMs: number; totalMs: number; tables?: Map<string, number> };

async function main() {
/* ── instrumentation ────────────────────────────────────────────────────── */
const { sqlite } = await import("../src/db");
const origPrepare = sqlite.prepare.bind(sqlite);
let live: Measure | null = null;
const TABLE_IN_STATEMENT = /\b(?:from|into|update)\s+"?([a-z_]+)"?/i;

function timedStatement(sqlText: string): Record<string, unknown> {
  const stmt = origPrepare(sqlText) as unknown as Record<string, unknown>;
  const s = live;
  if (!s) return stmt;
  s.n++;
  const table = sqlText.match(TABLE_IN_STATEMENT)?.[1];
  if (table) s.tables.set(table, (s.tables.get(table) ?? 0) + 1);
  for (const m of ["all", "get", "run"]) {
    const fn = (stmt[m] as (...a: unknown[]) => unknown).bind(stmt);
    stmt[m] = (...args: unknown[]) => {
      const t = performance.now();
      try {
        return fn(...args);
      } finally {
        s.sqlMs += performance.now() - t;
      }
    };
  }
  return stmt;
}
(sqlite as unknown as { prepare: typeof timedStatement }).prepare = timedStatement;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

async function measure(
  name: string,
  fn: () => Promise<unknown>,
  reset?: () => Promise<unknown>,
  withTables = false,
): Promise<Row> {
  const runs: Measure[] = [];
  const walls: number[] = [];
  for (let i = 0; i <= REPS; i++) {
    if (reset) await reset();
    const s: Measure = { n: 0, sqlMs: 0, tables: new Map() };
    live = s;
    const t0 = performance.now();
    await fn();
    const wall = performance.now() - t0;
    live = null;
    if (i === 0) continue; // warm-up
    runs.push(s);
    walls.push(wall);
  }
  return {
    name,
    queries: median(runs.map((r) => r.n)),
    sqlMs: median(runs.map((r) => r.sqlMs)),
    totalMs: median(walls),
    ...(withTables ? { tables: runs[runs.length - 1].tables } : {}),
  };
}

const fmt = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(1));
function print(rows: Row[]) {
  const w = Math.max(...rows.map((r) => r.name.length));
  console.log(`  ${"entry point".padEnd(w)}  ${"queries".padStart(7)}  ${"sql ms".padStart(8)}  ${"total ms".padStart(9)}`);
  for (const r of rows) {
    console.log(`  ${r.name.padEnd(w)}  ${String(r.queries).padStart(7)}  ${fmt(r.sqlMs).padStart(8)}  ${fmt(r.totalMs).padStart(9)}`);
    if (r.tables?.size) {
      const top = [...r.tables.entries()].sort((a, b) => b[1] - a[1]).slice(0, 9);
      console.log(`  ${"".padEnd(w)}  └ ${top.map(([t, n]) => `${t}×${n}`).join("  ")}`);
    }
  }
}

/* ── fixture: one synthetic active learner on top of the real corpus ────── */
const { db } = await import("../src/db");
const schema = await import("../src/db/schema");
const { eq, isNull } = await import("drizzle-orm");
const { todayKey } = await import("../src/lib/text");
const { dailyMissions } = schema;

const ownedTables = [
  schema.chunkEvents, schema.reviewHistory, schema.retrievalItems, schema.contentHistory, schema.learningSnapshots,
  schema.writingAttempts, schema.errors, schema.vocabularies, schema.chunks, schema.dailyMissions, schema.userProgress,
  schema.learningProfiles,
] as unknown as { userId: unknown }[];

const itemIds: number[] = [];
const chunkIds: number[] = [];
const vocabIds: number[] = [];
const errorIds: number[] = [];

async function insertBatches<T extends Record<string, unknown>>(
  table: Parameters<typeof db.insert>[0],
  rows: T[],
  idColumn: unknown,
): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const inserted = await db.insert(table).values(rows.slice(i, i + 200)).returning({ id: idColumn as never });
    out.push(...inserted.map((r) => r.id as number));
  }
  return out;
}

async function seedLearner(scale: number): Promise<number> {
  const now = Date.now();
  const [u] = await db.insert(schema.users).values({ name: "__bench_engine__" }).returning();
  const uid = u.id;
  await db.insert(schema.learningProfiles).values({ userId: uid, cefr: "B2", immersionLevel: 1, dailyMinutes: 45 });

  const corpus = await db
    .select({ text: schema.chunks.text })
    .from(schema.chunks)
    .where(isNull(schema.chunks.userId));
  chunkIds.push(
    ...(await insertBatches(
      schema.chunks,
      Array.from({ length: 40 * scale }, (_, i) => ({
        userId: uid,
        text: i < corpus.length ? corpus[i].text : `bench expression ${i} plays a crucial role in task ${i}`,
        pattern: "bench",
        meaningEn: `meaning ${i}`,
        meaningZh: `含义 ${i}`,
        examples: [`Bench sentence ${i} plays a crucial role in task ${i}.`],
      })),
      schema.chunks.id,
    )),
  );
  vocabIds.push(
    ...(await insertBatches(
      schema.vocabularies,
      Array.from({ length: 20 * scale }, (_, i) => ({
        userId: uid, headword: `benchword${i}`, meaningEn: `bench meaning ${i}`, meaningZh: `基准词 ${i}`,
      })),
      schema.vocabularies.id,
    )),
  );
  errorIds.push(
    ...(await insertBatches(
      schema.errors,
      Array.from({ length: 6 }, (_, i) => ({
        userId: uid, category: "preposition", wrongForm: `bench wrong ${i} on`, correctForm: `bench right ${i} in`,
        explanation: "bench", sourceModule: "writing", occurrenceCount: 2 + (i % 3),
      })),
      schema.errors.id,
    )),
  );

  const entities: { itemType: "chunk" | "vocab" | "error"; itemId: number }[] = [
    ...chunkIds.map((itemId) => ({ itemType: "chunk" as const, itemId })),
    ...vocabIds.map((itemId) => ({ itemType: "vocab" as const, itemId })),
    ...errorIds.map((itemId) => ({ itemType: "error" as const, itemId })),
  ];
  itemIds.push(
    ...(await insertBatches(
      schema.retrievalItems,
      entities.map((e, i) => {
        const phase = i % 10;
        const successCount = i % 3 === 0 ? 0 : 2 + (i % 5);
        const failCount = i % 4 === 0 ? 2 : 0;
        const state = successCount === 0 ? "exposure" : i % 5 === 0 ? "usage" : i % 3 === 0 ? "retention" : "retrieval";
        return {
          ...e, userId: uid,
          // 40% overdue · 30% due within 24h · 30% future
          dueAt: phase < 4 ? now - (1 + phase * 2) * DAY : phase < 7 ? now + 6 * 60_000 : now + (3 + phase) * DAY,
          successCount, failCount, easeFactor: 2.3, intervalDays: 3,
          learningState: {
            state, achievedAt: {}, contexts: i % 2 ? ["reading", "review"] : ["review"],
            productionHits: successCount, productionMisses: failCount, contextualHits: 1, contextualMisses: 0,
          },
          retentionScore: 40 + (i % 50), forgettingDetected: i % 9 === 0 ? 1 : 0,
          lastRetentionCheckAt: state === "retention" ? now - 8 * DAY : null, retentionCheckInterval: 7,
        };
      }),
      schema.retrievalItems.id,
    )),
  );

  const bulk = async (table: Parameters<typeof db.insert>[0], rows: Record<string, unknown>[]) => {
    for (let i = 0; i < rows.length; i += 200) await db.insert(table).values(rows.slice(i, i + 200) as never);
  };
  await bulk(schema.reviewHistory, Array.from({ length: 300 * scale }, (_, i) => ({
    retrievalItemId: itemIds[i % itemIds.length], userId: uid, mode: i % 3 === 0 ? "cued_recall" : "production",
    prompt: "chunk", expected: "x", userResponse: "y", correct: i % 3 === 0 ? 1 : 0, quality: i % 3 === 0 ? 5 : 0,
    createdAt: now - ((i * 7) % (30 * DAY)),
  })));
  await bulk(schema.chunkEvents, Array.from({ length: 200 * scale }, (_, i) => ({
    userId: uid, chunkId: chunkIds[i % chunkIds.length],
    type: i % 4 === 0 ? "ielts_use" : i % 4 === 1 ? "retrieval_success" : "analysis",
    createdAt: now - ((i * 11) % (30 * DAY)),
  })));
  for (const skill of ["reading", "listening"] as const) {
    const pool = await db.select({ id: schema.contents.id }).from(schema.contents)
      .where(eq(schema.contents.type, skill)).limit(40 * scale);
    await bulk(schema.contentHistory, pool.map((c, i) => ({
      userId: uid, contentId: c.id, skill, startedAt: now - (i + 1) * DAY, lastUsedAt: now - (i + 1) * 3 * 60_000,
      timesUsed: i % 3 === 0 ? 2 : 1, completionStatus: i % 2 ? "completed" : "in_progress",
    })));
  }
  // 30 daily snapshots: speaking accelerates, writing plateaus — trajectory has real shapes to detect
  await bulk(schema.learningSnapshots, Array.from({ length: 30 }, (_, d) => ({
    userId: uid, date: todayKey(new Date(now - (29 - d) * DAY)),
    snapshot: {
      date: "", overall: 50 + d, reading: 55 + Math.floor(d / 3), listening: 48 + d, speaking: 40 + d * 3,
      writing: 45, retrievalAccuracy: 60, transferRate: 5, activeChunks: 10, activeVocab: 5,
      recurringErrors: 6, studyMinutes: 30, meaningfulEvents: 40, estimatedIelts: null, bottleneck: "Writing",
    },
  })));
  await bulk(schema.writingAttempts, Array.from({ length: 3 }, (_, i) => ({
    userId: uid, taskType: "task2", prompt: "bench", text: "bench essay text",
    feedback: { overallEstimate: 6 + i * 0.5 },
    ieltsScores: { taskResponse: 6, coherence: 6, lexical: 5.5, grammar: 6 }, createdAt: now - i * DAY,
  })));
  return uid;
}

async function cleanup(uid: number) {
  for (const t of ownedTables) await db.delete(t as never).where(eq(t.userId as never, uid));
  await db.delete(schema.users).where(eq(schema.users.id, uid));
}

/* ── the measured surface ───────────────────────────────────────────────── */
const missionSvc = await import("../src/server/services/mission");
const contentSel = await import("../src/server/services/content-selection");
const retention = await import("../src/server/services/retention");
const profileSvc = await import("../src/server/services/learning-profile");
const priority = await import("../src/server/services/priority-engine");
const planner = await import("../src/server/services/planner");
const readinessSvc = await import("../src/server/services/readiness");
const trajectory = await import("../src/server/services/trajectory");
const memory = await import("../src/server/services/learning-memory");
const story = await import("../src/server/services/learning-story");
const goal = await import("../src/server/services/goal-plan");
const progress = await import("../src/server/services/progress");
const charts = await import("../src/server/services/progress-charts");
const expression = await import("../src/server/services/todays-expression");
const sessionPlan = await import("../src/server/services/session-plan");
const ieltsEngine = await import("../src/server/services/ielts-engine");
const learnerSvc = await import("../src/server/services/learner");

const uid = await seedLearner(SCALE);
const clearMission = async () => {
  await db.delete(dailyMissions).where(eq(dailyMissions.userId, uid));
};
// the home page's reads: one Learner shared by every service after the mission exists
const homeCalls = async () => {
  const m = await missionSvc.generateTodayMission(uid);
  const L = learnerSvc.learner(uid);
  await Promise.all([
    progress.getStudyDayCount(uid),
    L.items(),
    progress.getTodayEvidence(uid),
    progress.getReturningToday(uid),
    expression.getTodaysExpression(L),
  ]);
  await sessionPlan.buildSessionPlan(m.plan, "ielts", uid);
};

const rows: Row[] = [];
const measured: Row[] = [];
const flush = () => {
  const batch = rows.splice(0);
  measured.push(...batch);
  print(batch);
};

console.log(`\n[bench-engine] scale=${SCALE} reps=${REPS} learner: ${itemIds.length} items, ${300 * SCALE} reviews\n`);
console.log("── mission generation ──");
rows.push(await measure("generateTodayMission (fresh day)", () => missionSvc.generateTodayMission(uid), clearMission));
rows.push(await measure("  computeMissionDecision", () => priority.computeMissionDecision(uid)));
rows.push(await measure("  selectNextContent · reading", () => contentSel.selectNextContent({ userId: uid, skill: "reading" })));
rows.push(await measure("  selectNextContent · listening", () => contentSel.selectNextContent({ userId: uid, skill: "listening" })));
rows.push(await measure("  generateReviewQueue(10)", () => retention.generateReviewQueue(uid, 10)));
rows.push(await measure("  readMemoryPressure", () => planner.readMemoryPressure(uid)));
rows.push(await measure("  buildReadiness", () => readinessSvc.buildReadiness(uid, "ielts")));
flush();

console.log("\n── profile & evidence ──");
rows.push(await measure("computeFullProfile", () => profileSvc.computeFullProfile(uid)));
rows.push(await measure("  detectErrorPatterns", () => profileSvc.detectErrorPatterns(uid)));
rows.push(await measure("getTrajectory(30)", () => trajectory.getTrajectory(uid, 30)));
rows.push(await measure("buildLearningMemory", () => memory.buildLearningMemory(uid)));
rows.push(await measure("buildLearningStory", () => story.buildLearningStory(uid)));
rows.push(await measure("buildGoalPlan", () => goal.buildGoalPlan(uid, "ielts")));
rows.push(await measure("getReviewBalance", () => retention.getReviewBalance(uid)));
rows.push(await measure("getStudyDayCount", () => progress.getStudyDayCount(uid)));
rows.push(await measure("selectAdaptiveTask", () => ieltsEngine.selectAdaptiveTask(uid)));
flush();

console.log("\n── pages (composite) ──");
rows.push(await measure("buildProgressCharts · IELTS", () => charts.buildProgressCharts(uid, "ielts"), undefined, true));
rows.push(await measure("buildProgressCharts · CET", () => charts.buildProgressCharts(uid, "cet4")));
rows.push(await measure("Progress · page services (IELTS)", () => {
  const L = learnerSvc.learner(uid);
  return Promise.all([
    story.buildLearningStory(L), goal.buildGoalPlan(L, "ielts"), charts.buildProgressCharts(L, "ielts"),
  ]);
}, undefined, true));
rows.push(await measure("Profile · page services (IELTS)", () => {
  const L = learnerSvc.learner(uid);
  return Promise.all([
    profileSvc.computeFullProfile(L), progress.getTrend14(uid), L.vocab(), L.chunks(), L.items(),
    L.listeningMisses(), L.errors(), trajectory.getTrajectory(uid, 30), progress.getTodayFunnel(uid),
    progress.getTodayEvidence(uid), readinessSvc.buildReadiness(L, "ielts"), memory.buildLearningMemory(L),
  ]);
}, undefined, true));
rows.push(await measure("home · fresh day", homeCalls, clearMission, true));
rows.push(await measure("home · mission exists", homeCalls, async () => {
  await clearMission();
  await missionSvc.generateTodayMission(uid);
}, true));
flush();

await cleanup(uid);
console.log("\n[bench-engine] learner removed — gate database left as found");

/* ── budget verdict (--budget): statement counts only ────────────────────── */
if (BUDGET) {
  console.log("\n── query budgets ──");
  let failed = 0;
  let checked = 0;
  for (const r of measured) {
    const limit = QUERY_BUDGETS[r.name.trim()];
    if (!limit) continue;
    checked++;
    const ok = r.queries <= limit;
    if (!ok) failed++;
    console.log(`${ok ? "✓ PASS" : "✗ FAIL"} ${r.name.trim()} — ${r.queries} queries ≤ ${limit}`);
  }
  const complete = measured.every((r) => QUERY_BUDGETS[r.name.trim()] !== undefined) && Object.keys(QUERY_BUDGETS).length === measured.length;
  console.log(`${checked ? "✓ PASS" : "✗ FAIL"} every measured entry point has a budget — ${checked}/${measured.length}`);
  if (!complete) failed++;
  console.log(`\n${checked + 1 - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
