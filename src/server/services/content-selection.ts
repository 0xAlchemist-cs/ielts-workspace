import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { getActiveExam, type ExamProfile } from "@/server/current-user";
import { contents, contentHistory, importedResources } from "@/db/schema";
import type { Content, RetrievalItem } from "@/db/schema";
import { asLearner, type LearnerRef } from "@/server/services/learner";
import { occurrenceCounter } from "@/lib/multi-match";
import { bodyStats, type BodyStats } from "@/lib/body-stats";


export type SelectionSkill = "reading" | "listening";
export type CompletionStatus = "new" | "in_progress" | "completed" | "reviewable";

export interface SelectedContent {
  content: Content;
  status: CompletionStatus;
  score: number;
  fallbackLevel: number;
  reason: string;
  reasonHuman: { en: string; zh: string };
  /** V13.2: strength relative to the learner's level (Good fit / Stretching) */
  strength: { en: string | null; zh: string | null };
}

export interface SelectionInput {
  userId: LearnerRef;
  skill: SelectionSkill;
  cefr?: string;
  excludeContentIds?: number[];
  topics?: string[];
  restrictToIds?: number[];
}

const CEFR_LEVEL: Record<string, number> = { A1: 1, A2: 2, B1: 3, B2: 4, C1: 5, C2: 6 };

export function isReadableContent(c: Content): boolean {
  return c.body.length >= 800 && bodyStats(c.body).latinShare >= 0.6;
}

function normalizeMaterialText(body: string): string {
  return body.trim().toLowerCase().replace(/\s+/g, " ");
}

function hashMaterialText(normalized: string): string {
  return createHash("sha256").update(normalized).digest("hex");
}

export function contentFingerprint(body: string): string {
  return hashMaterialText(normalizeMaterialText(body));
}

export function findTextMaterial(tx: Pick<typeof db, "select">, exam: ExamProfile, body: string) {
  const normalized = normalizeMaterialText(body);
  const fingerprint = hashMaterialText(normalized);
  const prefix = normalized.length > 2000 ? hashMaterialText(normalized.slice(0, 2000)) : fingerprint;
  const candidates = tx.select({ id: contents.id, type: contents.type, fingerprint: contents.fingerprint, body: contents.body })
    .from(contents)
    .where(and(eq(contents.examProfile, exam), isNull(contents.audioUrl), or(
      inArray(contents.fingerprint, [fingerprint, prefix]), isNull(contents.fingerprint),
    )))
    .orderBy(contents.id)
    .all();
  const sameBody = (row: { body: string }) => normalizeMaterialText(row.body) === normalized;
  const match = candidates.find((row) => row.fingerprint === fingerprint && sameBody(row))
    ?? candidates.find((row) => row.fingerprint !== fingerprint && sameBody(row));
  return { fingerprint, existing: match && { id: match.id, type: match.type } };
}

export function saveTextMaterial(
  tx: Pick<typeof db, "select" | "insert" | "update">,
  material: Omit<typeof contents.$inferInsert, "fingerprint"> & { examProfile: ExamProfile },
  origin: "library" | "upload",
) {
  const { fingerprint, existing } = findTextMaterial(tx, material.examProfile, material.body);
  if (existing) {
    if (origin === "library") {
      tx.update(importedResources).set({ ownsContent: false })
        .where(and(eq(importedResources.contentId, existing.id),
          or(eq(importedResources.ownsContent, true), isNull(importedResources.ownsContent))))
        .run();
    }
    return { ...existing, created: false };
  }
  const [row] = tx.insert(contents).values({ ...material, fingerprint })
    .returning({ id: contents.id, type: contents.type }).all();
  return { ...row, created: true };
}

export async function markContentUsed(userId: number, contentId: number): Promise<void> {
  const [c] = await db
    .select({ type: contents.type })
    .from(contents)
    .where(eq(contents.id, contentId))
    .limit(1);
  if (!c) return;
  const [h] = await db
    .select()
    .from(contentHistory)
    .where(and(eq(contentHistory.userId, userId), eq(contentHistory.contentId, contentId)))
    .limit(1);
  const now = Date.now();
  if (h) {
    await db
      .update(contentHistory)
      .set({ lastUsedAt: now, timesUsed: h.timesUsed + 1, skill: c.type })
      .where(eq(contentHistory.id, h.id));
  } else {
    await db.insert(contentHistory).values({
      userId,
      contentId,
      skill: c.type,
      startedAt: now,
      lastUsedAt: now,
      timesUsed: 1,
      completionStatus: "in_progress",
    });
  }
}

export async function markContentCompleted(userId: number, contentId: number): Promise<void> {
  await db
    .update(contentHistory)
    .set({ completionStatus: "completed", completedAt: Date.now() })
    .where(and(eq(contentHistory.userId, userId), eq(contentHistory.contentId, contentId)));
}

export async function selectNextContent(input: SelectionInput): Promise<SelectedContent | null> {
  const { skill } = input;
  const L = asLearner(input.userId);

  const exam = await getActiveExam();
  const loaded = await db.select().from(contents).where(and(eq(contents.type, skill), eq(contents.examProfile, exam)));
  const shapeOf = new Map<number, BodyStats>();
  const readable: Content[] = [];
  for (const c of loaded) {
    const s = bodyStats(c.body);
    shapeOf.set(c.id, s);
    if (c.body.length >= 800 && s.latinShare >= 0.6) readable.push(c);
  }
  const pool = readable
    .filter((c) => (input.restrictToIds ? input.restrictToIds.includes(c.id) : true))
    .filter((c) => !input.excludeContentIds?.includes(c.id));
  if (pool.length === 0) return null;

  const myLevel = CEFR_LEVEL[input.cefr || (await L.profile())?.cefr || "B2"] ?? 4;

  const poolIds = new Set(pool.map((c) => c.id));
  const historyRows = (await L.contentHistory()).filter((h) => poolIds.has(h.contentId));
  const history = new Map(historyRows.map((h) => [h.contentId, h]));
  const recent = [...historyRows].sort((a, b) => b.lastUsedAt - a.lastUsedAt).map((h) => h.contentId);

  const [allChunks, allItems, allErrors] = await Promise.all([L.chunks(), L.items(), L.errors()]);
  const stateByChunk = new Map<number, RetrievalItem["learningState"]>();
  for (const it of allItems) {
    if (it.itemType === "chunk") stateByChunk.set(it.itemId, it.learningState);
  }
  const weakByContent = new Map<number, number>();
  const weakNeedTexts: string[] = [];
  for (const ch of allChunks) {
    const st = stateByChunk.get(ch.id)?.state;
    const midLadder = st && st !== "exposure" && st !== "understanding" && st !== "retention";
    if (!midLadder) continue;
    if (ch.sourceContentId != null) {
      weakByContent.set(ch.sourceContentId, (weakByContent.get(ch.sourceContentId) ?? 0) + 1);
    }
    if (ch.text.length >= 4) weakNeedTexts.push(ch.text);
  }
  for (const e of allErrors) {
    if (e.status === "resolved") continue;
    const form = e.correctForm.trim();
    if (form.length >= 4) weakNeedTexts.push(form);
  }
  const needWeight = new Map<string, number>();
  for (const t of weakNeedTexts) {
    const key = t.toLowerCase();
    needWeight.set(key, (needWeight.get(key) ?? 0) + 1);
  }
  const countNeeds = occurrenceCounter([...needWeight.keys()], { weights: [...needWeight.values()] });
  const needHits = (body: string): number => (needWeight.size ? countNeeds(body.toLowerCase()) : 0);

  let candidates = pool;
  let fallbackLevel = 3;
  for (let n = Math.min(3, recent.length); n >= 0; n--) {
    const blocked = new Set(recent.slice(0, n));
    const cands = pool.filter((c) => !blocked.has(c.id));
    if (cands.length > 0) {
      candidates = cands;
      fallbackLevel = 3 - n;
      break;
    }
  }

  const lastUsed = (id: number) => history.get(id)?.lastUsedAt ?? -1;
  const now = Date.now();

  // per-candidate lookup rescanned the history for every candidate (H × C²).
  const topicById = new Map(candidates.map((c) => [c.id, c.topic]));
  const recentTopicUses = new Map<string, number>();
  for (const r of historyRows) {
    if (now - r.lastUsedAt >= 7 * 86_400_000) continue;
    const topic = topicById.get(r.contentId);
    if (topic !== undefined) recentTopicUses.set(topic, (recentTopicUses.get(topic) ?? 0) + 1);
  }

  const scoreOf = (c: Content, hits: number): number => {
    const skillMatch = 1;
    const d = Math.abs((CEFR_LEVEL[c.cefr] ?? 4) - myLevel);
    const cefrMatch = d === 0 ? 1 : d === 1 ? 0.6 : d === 2 ? 0.25 : 0.1;
    const ielts = c.ieltsRelevance / 5;
    const times = history.get(c.id)?.timesUsed ?? 0;
    const novelty = times === 0 ? 1 : times === 1 ? 0.5 : 0.15;
    const itemValue = Math.min(1, Math.max((weakByContent.get(c.id) ?? 0) / 5, hits / 3));
    const missionRel = input.topics?.includes(c.topic) ? 1 : 0.3;
    let score =
      0.3 * skillMatch + 0.2 * cefrMatch + 0.15 * ielts + 0.15 * novelty + 0.1 * itemValue + 0.1 * missionRel;
    const h = history.get(c.id);
    if (h) {
      if (now - h.lastUsedAt < 86_400_000) score -= 0.25;
      if (h.timesUsed >= 3 && now - h.lastUsedAt < 3 * 86_400_000) score -= 0.15;
    }
    if ((recentTopicUses.get(c.topic) ?? 0) >= 2 && itemValue < 0.9) score -= 0.1;
    const shape = shapeOf.get(c.id)!;
    if (shape.words < 120 || shape.sentences < 5) score -= 0.15;
    return score;
  };

  const ranked = candidates
    .map((c) => {
      const hits = needHits(c.body);
      return { c, hits, score: scoreOf(c, hits) };
    })
    .sort((a, b) => b.score - a.score || lastUsed(a.c.id) - lastUsed(b.c.id) || a.c.id - b.c.id);
  const pick = ranked[0];

  const h = history.get(pick.c.id);
  const weak = weakByContent.get(pick.c.id) ?? 0;
  const status: CompletionStatus = !h
    ? "new"
    : h.completionStatus === "completed"
      ? weak > 0
        ? "reviewable"
        : "completed"
      : "in_progress";
  const pickHits = pick.hits;
  const reason = !h
    ? pickHits > 0
      ? `need overlap — ${pickHits} weak expression${pickHits > 1 ? "s" : ""}/error form${pickHits > 1 ? "s" : ""} occur in this text`
      : "fresh content"
    : weak > 0
      ? `resurfaced context — ${weak} active item${weak > 1 ? "s" : ""} benefit from it`
      : h.completionStatus === "completed"
        ? "completed, re-queued by rotation"
        : "in progress, continuing rotation";

  const d = Math.abs((CEFR_LEVEL[pick.c.cefr] ?? 4) - myLevel);
  const strength = d === 0
    ? { en: "Good fit", zh: "正合适" }
    : d === 1 && (CEFR_LEVEL[pick.c.cefr] ?? 4) > myLevel
      ? { en: "Stretching you a little", zh: "稍有挑战" }
      : d === 1
        ? { en: "Comfortable", zh: "轻松复习" }
        : { en: null as string | null, zh: null as string | null };
  const reasonHuman: { en: string; zh: string } = weak > 0
    ? {
        en: `At your level, and it naturally re-uses ${weak} expression${weak > 1 ? "s" : ""} you're still learning.`,
        zh: `符合你的水平，还能让正在学的 ${weak} 个表达自然地再出现。`,
      }
    : pickHits > 0
      ? {
          en: `At your level${d === 0 ? "" : d === 1 ? " (a gentle step)" : ""}, and it contains ${pickHits} expression${pickHits > 1 ? "s" : ""} you're currently weak on.`,
          zh: `符合你的水平${d === 1 ? "（难度差一步）" : ""}，还包含你正在巩固的 ${pickHits} 个表达。`,
        }
      : !h
        ? {
            en: `New to you${d === 0 ? " and right at your level" : d === 1 ? ", one gentle step from your level" : ""}.`,
            zh: `你还没读过${d === 0 ? "，而且正合你的水平" : d === 1 ? "，难度只差一步" : ""}。`,
          }
        : h.completionStatus === "completed"
          ? { en: "You finished it before — a second pass cements it.", zh: "你之前读完过——再过一遍会更牢。" }
          : { en: "You started it — a natural place to continue.", zh: "你读到一半——正好接着读。" };

  return { content: pick.c, status, score: Math.round(pick.score * 1000) / 1000, fallbackLevel, reason, reasonHuman, strength };
}
