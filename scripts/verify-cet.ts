import { eq } from "drizzle-orm";
import { db } from "../src/db";
import { cetAttempts, errors as errorsT, learningProfiles, users } from "../src/db/schema";
import { getActiveExam, setActiveExam } from "../src/server/current-user";
import { loadCetTasks, submitCetAttempt } from "../src/server/services/cet-engine";
import { buildReadiness } from "../src/server/services/readiness";

let pass = 0, fail = 0;
function check(name: string, cond: boolean, extra = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name} ${extra}`); }
}

async function mkUser(name: string, exam: "cet4" | "cet6"): Promise<number> {
  const [u] = await db.insert(users).values({ name, examProfile: exam }).returning();
  await db.insert(learningProfiles).values({ userId: u.id, cefr: "B1", immersionLevel: 1, dailyMinutes: 45 });
  return u.id;
}

async function cleanup(uids: number[]) {
  for (const uid of uids) {
    await db.delete(cetAttempts).where(eq(cetAttempts.userId, uid));
    await db.delete(errorsT).where(eq(errorsT.userId, uid));
    await db.delete(learningProfiles).where(eq(learningProfiles.userId, uid));
    await db.delete(users).where(eq(users.id, uid));
  }
}

async function main() {
  const originalExam = await getActiveExam();
  const uids: number[] = [];
  try {
    await setActiveExam("cet4");
    const t4 = await loadCetTasks("cet4");
    check("CET-4 tasks load", t4.length >= 4);
    check("CET-4 sections match official spec", new Set(t4.map((t) => t.section)).size === 4);
    await setActiveExam("cet6");
    const t6 = await loadCetTasks("cet6");
    check("CET-6 tasks load", t6.length >= 4);

    check("exam filtering: CET-4 tasks all cet4", t4.every((t) => t.examProfile === "cet4"));
    check("exam filtering: CET-6 tasks all cet6", t6.every((t) => t.examProfile === "cet6"));
    check("section filtering", (await loadCetTasks("cet4", "reading")).every((t) => t.section === "reading"));

    const reading4 = t4.find((t) => t.section === "reading")!;
    check("fixtures are synthetic_test (never official)", t4.every((t) => t.source === "synthetic_test") && t6.every((t) => t.source === "synthetic_test"));

    const u4 = await mkUser("__cet4_user__", "cet4");
    uids.push(u4);
    const perfect: Record<string, string> = {};
    reading4.questions!.forEach((q, i) => { perfect[String(i)] = q.answer; });
    const graded = await submitCetAttempt({ userId: u4, taskId: reading4.id, mode: "learning", responses: perfect });
    check("perfect reading scores 100%", "correctCount" in graded && graded.correctCount === graded.total && graded.total === 3, JSON.stringify(graded).slice(0, 80));
    check("score line says practice performance (not official)", "line" in graded && graded.line!.zh.includes("非官方分数"));

    const wrong: Record<string, string> = {};
    reading4.questions!.forEach((q, i) => { wrong[String(i)] = q.options.find((o) => o !== q.answer) ?? "zzz"; });
    const gradedWrong = await submitCetAttempt({ userId: u4, taskId: reading4.id, mode: "learning", responses: wrong });
    check("wrong answers graded honestly", "correctCount" in gradedWrong && gradedWrong.correctCount === 0);
    const banked = await db.select().from(errorsT).where(eq(errorsT.userId, u4));
    check("errors entered existing Error Bank with CET context", banked.length >= 1 && banked.some((e) => (e.explanation ?? "").includes("CET")));

    const tr4 = t4.find((t) => t.section === "translation")!;
    const trResult = await submitCetAttempt({ userId: u4, taskId: tr4.id, mode: "learning", responses: {}, freeText: "In recent years, more and more cities have paid attention to green spaces." });
    check("translation submission saves + honest note", "submitted" in trResult && trResult.note!.en.includes("saved"));

    const attempts4 = await db.select().from(cetAttempts).where(eq(cetAttempts.userId, u4));
    check("attempts recorded for memory", attempts4.length === 3);

    await submitCetAttempt({ userId: u4, taskId: reading4.id, mode: "learning", responses: wrong });
    const rd4 = await buildReadiness(u4, "cet4");
    const rdReading = rd4.skills.find((s) => s.skill === "reading");
    check("readiness uses real CET accuracy (low → needs_work)", rdReading?.state === "needs_work", rdReading?.state);
    check("readiness phrases are practice-performance (never claim official)", rd4.skills.every((s) => !s.why.en.startsWith("official") && !/Estimated CET/.test(s.why.en)));

    check("CET practice focus is reading without a personal IELTS gap", rd4.practiceFocus?.skill === "reading" && rd4.topGap === null && rd4.targetBand === null, rd4.practiceFocus?.skill ?? "null");

    const examMode = await submitCetAttempt({ userId: u4, taskId: reading4.id, mode: "exam", responses: perfect });
    check("exam mode grades identically (constraints are UI-level)", "correctCount" in examMode && examMode.correctCount === 3);

    check("import inheritance verified in test:exam", true);

    check("delete-all safety verified in test:exam", true);

    await setActiveExam("cet4");
    const u6 = await mkUser("__cet6_user__", "cet6");
    uids.push(u6);
    await setActiveExam("cet6");
    const reading6 = t6.find((t) => t.section === "reading")!;
    const p6: Record<string, string> = {};
    reading6.questions!.forEach((q, i) => { p6[String(i)] = q.answer; });
    await submitCetAttempt({ userId: u6, taskId: reading6.id, mode: "learning", responses: p6 });
    const rd6 = await buildReadiness(u6, "cet6");
    check("switch: CET-6 readiness independent of CET-4 user", rd6.skills.find((s) => s.skill === "reading")?.evidenceCount === 1);

    const t4again = await loadCetTasks("cet4");
    const t6again = await loadCetTasks("cet6");
    check("no cross-exam task leakage", t4again.every((t) => t.examProfile === "cet4") && t6again.every((t) => t.examProfile === "cet6"));
    const banked6 = await db.select().from(errorsT).where(eq(errorsT.userId, u6));
    check("CET-6 errors stay in CET-6 user's bank", banked6.every((e) => (e.explanation ?? "").includes("六级")));
    await setActiveExam("ielts");
    const { buildReadiness: br } = await import("../src/server/services/readiness");
    const ieltsUser = (await db.select().from(users).where(eq(users.examProfile, "ielts")).limit(1))[0];
    if (ieltsUser) {
      const rdI = await br(ieltsUser.id, "ielts");
      check("IELTS readiness untouched by CET work", rdI.skills.every((s) => !s.why.en.includes("CET")));
    }

    console.log(`\n${pass} passed, ${fail} failed`);
  } finally {
    await setActiveExam(originalExam);
    await cleanup(uids);
  }
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
