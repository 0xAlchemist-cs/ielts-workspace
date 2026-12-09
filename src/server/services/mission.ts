import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { chunks, contents, dailyMissions, users, type DailyMission } from "@/db/schema";
import { selectNextContent } from "@/server/services/content-selection";
import { CHUNK_DETECT } from "@/lib/chunk-detect";
import { cueCards, genericSpeakingPrompts, speakingPromptByChunk } from "@/lib/banks";
import { todayKey } from "@/lib/text";
import { generateReviewQueue } from "@/server/services/retention";
import { allocateBudget, readMemoryPressure } from "@/server/services/planner";
import { computeFullProfile } from "@/server/services/learning-profile";
import { computeMissionDecision } from "@/server/services/priority-engine";
import { takeDailySnapshot } from "@/server/services/trajectory";
import { buildReadiness } from "@/server/services/readiness";
import { learner, type Learner } from "@/server/services/learner";
import type { MissionPlan, StepStatus } from "@/lib/types";

export async function getTodayMission(userId: number): Promise<DailyMission | null> {
  const date = todayKey();
  const rows = await db
    .select()
    .from(dailyMissions)
    .where(and(eq(dailyMissions.userId, userId), eq(dailyMissions.date, date)))
    .limit(1);
  return rows[0] ?? null;
}

async function pickContent(type: "reading" | "listening", L: Learner, notId?: number) {
  return selectNextContent({ userId: L, skill: type, excludeContentIds: notId ? [notId] : undefined });
}

async function noticeChunksFor(contentId: number, body: string) {
  const rows = await db
    .select()
    .from(chunks)
    .where(and(isNull(chunks.userId), or(eq(chunks.sourceContentId, contentId), isNull(chunks.sourceContentId))));
  const hits = rows.filter(
    (c) => c.sourceContentId === contentId || (CHUNK_DETECT[c.text] && CHUNK_DETECT[c.text].test(body)),
  );
  return hits.sort((a, b) => (b.sourceContentId === contentId ? 1 : 0) - (a.sourceContentId === contentId ? 1 : 0)).slice(0, 8);
}

export function pickPrimaryContentType(
  primarySkill: "listening" | "reading" | "speaking" | "writing" | "retrieval",
  readingSessions: number,
  listeningSessions: number,
): "reading" | "listening" {
  if (primarySkill === "reading") return "reading";
  if (primarySkill === "listening") return "listening";
  return readingSessions <= listeningSessions ? "reading" : "listening";
}

export function pickDeepChunkIds(
  notice: { id: number; text: string }[],
  engineTargetTexts: ReadonlySet<string>,
  lite: boolean,
): number[] {
  if (lite) return [];
  const anchored = notice.filter((c) => engineTargetTexts.has(c.text)).slice(0, 2).map((c) => c.id);
  return anchored.length ? anchored : notice.slice(0, 2).map((c) => c.id);
}

export async function generateTodayMission(userId: number, liteOverride?: boolean): Promise<DailyMission> {
  const existing = await getTodayMission(userId);
  if (existing) return existing;

  const L = learner(userId);

  let lite = liteOverride;
  if (lite === undefined) lite = ((await L.profile())?.dailyMinutes ?? 45) <= 20;

  const { pressure, dailyMinutes } = await readMemoryPressure(L);
  const budget = allocateBudget(dailyMinutes, pressure);
  let rescueSetAside: { en: string; zh: string } | null = null;
  if (budget.mode === "rescue") {
    if (liteOverride === undefined) {
      lite = true;
    } else {
      rescueSetAside = {
        en: "Full plan chosen manually — recovery pacing set aside for today.",
        zh: "已手动选择完整计划——今日不启用回归节奏。",
      };
    }
  }

  const queueLimit = Math.max(12, lite ? 6 : Math.max(6, budget.reviewCount));
  const canonicalBatch = await generateReviewQueue(L, queueLimit);

  const [user] = await db.select({ exam: users.examProfile }).from(users).where(eq(users.id, userId));
  const [readiness, fullProfile] = await Promise.all([buildReadiness(L, user.exam), computeFullProfile(L)]);
  const decision = await computeMissionDecision(L, canonicalBatch, (readiness.topGap ?? readiness.practiceFocus)?.skill, fullProfile);
  const primarySkill = decision.primarySkill;
  const readinessNote = readiness.practiceFocus ? {
    en: `Recent graded CET practice points to ${readiness.practiceFocus.label.en.toLowerCase()}.`,
    zh: `近期有评分的四六级练习表明可以优先练习${readiness.practiceFocus.label.zh}。`,
  } : null;

  const recommendedLength = decision.recommendedLength;

  const inputCounts: Record<string, number> = {};
  for (const h of await L.contentHistory()) inputCounts[h.skill] = (inputCounts[h.skill] ?? 0) + 1;
  const readingSessions = inputCounts.reading ?? 0;
  const listeningSessions = inputCounts.listening ?? 0;
  const primaryType = pickPrimaryContentType(primarySkill, readingSessions, listeningSessions);
  const secondaryType = primaryType === "listening" ? "reading" : "listening";
  const focusNote =
    primarySkill === "writing" || primarySkill === "speaking" || primarySkill === "retrieval"
      ? {
          en: `Today's focus is ${primarySkill === "retrieval" ? "retrieval review" : `${primarySkill} practice`} — the reading/listening slots are supporting input.`,
          zh: `今日主攻${primarySkill === "writing" ? "写作" : primarySkill === "speaking" ? "口语" : "检索复习"}——阅读/听力材料作为配套输入。`,
        }
      : null;

  const primarySel = await pickContent(primaryType, L);
  const secondarySel = lite
    ? null
    : await pickContent(secondaryType, L, primarySel?.content.id);

  const isPrimaryListening = primaryType === "listening";
  const readingSel = isPrimaryListening ? secondarySel : primarySel;
  const listeningSel = isPrimaryListening ? primarySel : secondarySel;
  const reading = readingSel?.content ?? null;
  const listening = listeningSel?.content ?? null;

  const noticeRows = reading ? await noticeChunksFor(reading.id, reading.body) : [];
  const noticeIds = noticeRows.map((c) => c.id);
  const engineTargetTexts = decision.targetChunkIds.length
    ? new Set(
        (await db.select({ text: chunks.text }).from(chunks).where(inArray(chunks.id, decision.targetChunkIds)))
          .map((r) => r.text),
      )
    : new Set<string>();
  const deepIds = pickDeepChunkIds(noticeRows, engineTargetTexts, lite);

  const retrievalItemIds = canonicalBatch.slice(0, lite ? 6 : Math.max(6, budget.reviewCount))
    .slice(0, budget.reviewCount).map((q) => q.retrievalItemId);

  const firstChunk = noticeRows[0];
  const speakingPrompt = firstChunk
    ? (speakingPromptByChunk[firstChunk.text] ?? genericSpeakingPrompts[0])
    : genericSpeakingPrompts[0];

  const primaryTopic = (isPrimaryListening ? listening?.topic : reading?.topic) ?? "";
  const card = cueCards.find((c) => c.topic === primaryTopic) ??
    cueCards.find((c) => c.topic === (reading?.topic ?? "")) ??
    cueCards[0];

  const plan: MissionPlan = {
    lite,
    length: recommendedLength,
    rationale: {
      ...decision.rationale,
      planWhy: {
        evidenceBased: true,
        mode: budget.mode,
        en: [budget.whyEn, readinessNote?.en, focusNote?.en, rescueSetAside?.en].filter(Boolean).join(" "),
        zh: [budget.whyZh, readinessNote?.zh, focusNote?.zh, rescueSetAside?.zh].filter(Boolean).join(" "),
      },
    },
    reading: reading
      ? {
          contentId: reading.id,
          title: reading.title,
          minutes: lite ? Math.max(3, Math.round(reading.minutes * 0.5)) : Math.max(5, Math.round(reading.minutes * 0.7)),
          status: "pending",
          strength: readingSel?.strength,
          why: readingSel?.reasonHuman,
        }
      : { contentId: 0, title: "No reading content available", minutes: 0, status: "done" },
    listening: listening
      ? {
          contentId: listening.id,
          title: listening.title,
          minutes: Math.max(3, Math.round(listening.minutes * 0.7)),
          status: "pending",
          strength: listeningSel?.strength,
          why: listeningSel?.reasonHuman,
        }
      : { contentId: 0, title: "Skipped — lite mode", minutes: 0, status: "skipped" },
    notice: { contentId: reading?.id ?? 0, chunkIds: noticeIds.slice(0, lite ? 5 : 8), savedCount: 0, status: "pending" },
    deep: { chunkIds: deepIds, status: lite ? "skipped" : "pending" },
    retrieval: {
      itemIds: [...new Set(retrievalItemIds)].slice(0, lite ? 6 : 12),
      doneCount: 0,
      status: "pending",
    },
    speaking: { prompt: speakingPrompt, requiredChunkIds: noticeIds.slice(0, 2), rounds: 0, status: "pending" },
    transfer: {
      cueCard: card.cueCard,
      part3: card.part3,
      status: lite ? "skipped" : "pending",
    },
  };

  const [mission] = await db
    .insert(dailyMissions)
    .values({ userId, date: todayKey(), plan, status: "pending" })
    .onConflictDoNothing()
    .returning();
  if (!mission) return (await getTodayMission(userId))!;

  try {
    await takeDailySnapshot(L, fullProfile);
  } catch (error) {
    console.error("Could not record the trajectory after creating the daily mission", error);
  }
  return mission;
}

export function applyLiteToggle(
  plan: MissionPlan,
  toLite: boolean,
  ctx: {
    readingMinutes?: number | null;
    listeningPick?: { id: number; title: string; minutes: number } | null;
    readingPick?: { id: number; title: string; minutes: number; noticeChunkIds: number[] } | null;
    extraRetrievalIds?: number[];
  } = {},
): MissionPlan {
  const next: MissionPlan = structuredClone(plan);
  const fullReadingMin = ctx.readingMinutes != null ? Math.max(5, Math.round(ctx.readingMinutes * 0.7)) : null;
  const liteReadingMin = ctx.readingMinutes != null ? Math.max(3, Math.round(ctx.readingMinutes * 0.5)) : null;

  const reOpen = (step: { status: StepStatus }) => {
    if (step.status === "skipped") step.status = "pending";
  };
  const skipIfPending = (step: { status: StepStatus }) => {
    if (step.status === "pending") step.status = "skipped";
  };

  if (toLite) {
    if (liteReadingMin != null && next.reading.status !== "skipped") next.reading.minutes = liteReadingMin;
    skipIfPending(next.listening);
    skipIfPending(next.deep);
    skipIfPending(next.transfer);
    next.lite = true;
    return next;
  }

  if (next.reading.contentId === 0 && ctx.readingPick) {
    next.reading.contentId = ctx.readingPick.id;
    next.reading.title = ctx.readingPick.title;
    next.reading.minutes = Math.max(5, Math.round(ctx.readingPick.minutes * 0.7));
    next.reading.status = "pending";
    next.notice.contentId = ctx.readingPick.id;
    if (next.notice.chunkIds.length === 0) {
      next.notice.chunkIds = ctx.readingPick.noticeChunkIds.slice(0, 8);
    }
  } else if (fullReadingMin != null && next.reading.status !== "skipped") {
    next.reading.minutes = fullReadingMin;
  }
  reOpen(next.listening);
  if (next.listening.contentId === 0 && ctx.listeningPick) {
    next.listening.contentId = ctx.listeningPick.id;
    next.listening.title = ctx.listeningPick.title;
    next.listening.minutes = Math.max(3, Math.round(ctx.listeningPick.minutes * 0.7));
    next.listening.status = "pending";
  }
  reOpen(next.deep);
  if (next.deep.chunkIds.length === 0) {
    next.deep.chunkIds = next.notice.chunkIds.slice(0, 2);
  }
  reOpen(next.transfer);
  if (next.retrieval.status !== "done" && ctx.extraRetrievalIds?.length) {
    const seen = new Set(next.retrieval.itemIds);
    for (const id of ctx.extraRetrievalIds) {
      if (next.retrieval.itemIds.length >= 12) break;
      if (!seen.has(id)) {
        next.retrieval.itemIds.push(id);
        seen.add(id);
      }
    }
  }
  next.lite = false;
  return next;
}

/** Toggle today's mission between lite and full IN PLACE: same row, same
 *  date, all recorded evidence (done statuses, rounds, doneCount, counters)
 *  preserved. The old delete-and-regenerate erased an afternoon's history
 *  with the morning's work (step-04 fix). */
export async function toggleTodayLite(userId: number): Promise<boolean> {
  const mission = await getTodayMission(userId);
  if (!mission) return false;
  const plan = mission.plan as MissionPlan;
  const toLite = !plan.lite;

  const L = learner(userId);
  let readingMinutes: number | null = null;
  if (plan.reading.contentId > 0) {
    const [c] = await db.select({ minutes: contents.minutes }).from(contents)
      .where(eq(contents.id, plan.reading.contentId)).limit(1);
    readingMinutes = c?.minutes ?? null;
  }
  let listeningPick: { id: number; title: string; minutes: number } | null = null;
  if (!toLite && plan.listening.contentId === 0 && plan.listening.status === "skipped") {
    const sel = await pickContent("listening", L, plan.reading.contentId || undefined);
    listeningPick = sel ? { id: sel.content.id, title: sel.content.title, minutes: sel.content.minutes } : null;
  }
  let readingPick: { id: number; title: string; minutes: number; noticeChunkIds: number[] } | null = null;
  if (!toLite && plan.reading.contentId === 0) {
    const sel = await pickContent("reading", L, plan.listening.contentId || undefined);
    if (sel) {
      const noticeRows = await noticeChunksFor(sel.content.id, sel.content.body);
      readingPick = {
        id: sel.content.id, title: sel.content.title, minutes: sel.content.minutes,
        noticeChunkIds: noticeRows.map((c) => c.id),
      };
    }
  }
  let extraRetrievalIds: number[] = [];
  if (!toLite && plan.retrieval.status !== "done") {
    const existing = new Set(plan.retrieval.itemIds);
    extraRetrievalIds = (await generateReviewQueue(L, 12))
      .map((q) => q.retrievalItemId)
      .filter((id) => !existing.has(id));
  }

  const nextPlan = applyLiteToggle(plan, toLite, { readingMinutes, listeningPick, readingPick, extraRetrievalIds });

  await db
    .update(dailyMissions)
    .set({ plan: nextPlan, status: isPlanSettled(nextPlan) ? "completed" : "pending" })
    .where(eq(dailyMissions.id, mission.id));
  return toLite;
}

const MISSION_STEPS = ["reading", "listening", "notice", "deep", "retrieval", "speaking", "transfer"] as const;
export type MissionStep = (typeof MISSION_STEPS)[number];

export function isMissionStep(value: unknown): value is MissionStep {
  return MISSION_STEPS.some((step) => step === value);
}

export const isPlanSettled = (plan: MissionPlan): boolean =>
  MISSION_STEPS.every((k) => plan[k].status === "done" || plan[k].status === "skipped");

export async function markStepDone(userId: number, step: MissionStep): Promise<void> {
  const mission = await getTodayMission(userId);
  if (!mission) return;
  const plan = mission.plan as MissionPlan;
  plan[step].status = "done";
  const settled = isPlanSettled(plan);
  await db
    .update(dailyMissions)
    .set({ plan, status: settled ? "completed" : "pending" })
    .where(eq(dailyMissions.id, mission.id));
  if (!settled) return;
  try {
    await takeDailySnapshot(learner(userId));
  } catch (error) {
    console.error("Could not record the trajectory after completing the daily mission", error);
  }
}

export async function bumpMissionSpeakingRounds(userId: number): Promise<void> {
  const mission = await getTodayMission(userId);
  if (!mission) return;
  const plan = mission.plan as MissionPlan;
  plan.speaking.rounds += 1;
  await db.update(dailyMissions).set({ plan }).where(eq(dailyMissions.id, mission.id));
}
