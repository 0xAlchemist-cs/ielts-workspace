import { eq } from "drizzle-orm";
import { db } from "@/db";
import { chunks as chunksT } from "@/db/schema";
import type { MissionPlan } from "@/lib/types";
import type { MissionStep } from "./mission";

export interface SessionActivity {
  key: MissionStep;
  title: { en: string; zh?: string };
  desc: { en: string; zh: string };
  href: string;
  minutes: number;
  strength?: { en: string | null; zh: string | null };
  why?: { en: string; zh: string };
  requiresItem?: boolean;
}

export interface SessionPlanSummary {
  activities: SessionActivity[];
  /** position (1-based) of the current activity within ALL of today's
   *  non-skipped steps — stable denominator; done steps don't shrink it */
  position: number;
  totalCount: number;
  totalMinutes: number;
  pendingMinutes: number;
  pendingCount: number;
  hasItems: boolean;
}

const DISCOVER_HREF = "/chunks?tab=discover";

function buildActs(plan: MissionPlan, examProfile: string, hasItems: boolean): SessionActivity[] {
  const acts: SessionActivity[] = [];
  const lite = !!plan.lite;
  const cold = !hasItems;

  if (plan.reading.contentId && plan.reading.status !== "skipped") {
    acts.push({
      key: "reading",
      title: plan.reading.title ? { en: plan.reading.title } : { en: "Read this article", zh: "读这篇文章" },
      desc: { en: "Read naturally — no test yet.", zh: "自然地读——现在还不考你。" },
      href: `/read/${plan.reading.contentId}`,
      minutes: plan.reading.minutes || 8,
      strength: plan.reading.strength ?? undefined,
      why: plan.reading.why,
    });
  }
  if (!lite && plan.listening.contentId && plan.listening.status !== "skipped") {
    acts.push({
      key: "listening",
      title: plan.listening.title ? { en: plan.listening.title } : { en: "Listen to this", zh: "听这段材料" },
      desc: { en: "Listen for the overall meaning.", zh: "听大意——谁在说什么、为什么。" },
      href: `/listen/${plan.listening.contentId}`,
      minutes: plan.listening.minutes || 6,
      strength: plan.listening.strength ?? undefined,
      why: plan.listening.why,
    });
  }
  if (!lite && plan.notice.status !== "skipped") {
    acts.push(
      cold
        ? {
            key: "notice",
            title: { en: "Notice useful expressions", zh: "注意有用的表达" },
            desc: {
              en: "Your bank is empty — find one expression first, then we'll continue. Pick a useful expression in Discover and save it.",
              zh: "你的语言库还是空的——先找一个表达，我们再继续。在“发现”里挑一个有用的表达存入。",
            },
            href: DISCOVER_HREF,
            minutes: 3,
            requiresItem: true,
          }
        : {
            key: "notice",
            title: { en: "Notice useful expressions", zh: "注意有用的表达" },
            desc: { en: "While reading, tap the underlined expressions to save 2-3 to your bank.", zh: "阅读时点击划线的表达，存 2–3 个到你的语言库。" },
            href: plan.notice.contentId ? `/read/${plan.notice.contentId}` : plan.reading.contentId ? `/read/${plan.reading.contentId}` : "/library",
            minutes: 3,
          },
    );
  }
  if (!lite && plan.deep.status !== "skipped") {
    acts.push(
      cold
        ? {
            key: "deep",
            title: { en: "Use one expression yourself", zh: "自己用一次" },
            desc: {
              en: "Pick one from the expressions you just found in Discover and write your own sentence with it.",
              zh: "从你刚在“发现”里遇到的表达里选一个，用一句话说说你自己的生活。",
            },
            href: "/chunks",
            minutes: 4,
            requiresItem: true,
          }
        : {
            key: "deep",
            title: { en: "Use one expression yourself", zh: "自己用一次" },
            desc: { en: "Pick one expression and write your own sentence with it.", zh: "选一个表达，用一句话说说你自己的生活。" },
            href: "/chunks",
            minutes: 4,
          },
    );
  }
  if (plan.retrieval.status !== "skipped") {
    acts.push({
      key: "retrieval",
      title: { en: "Recall from memory", zh: "凭记忆回忆" },
      desc: { en: "Answer from memory — that's what makes it stick.", zh: "凭记忆作答——这样才真正记得住。" },
      href: "/review",
      minutes: 7,
    });
  }
  if (!lite && plan.speaking.status !== "skipped") {
    acts.push({
      key: "speaking",
      title: { en: "Speaking practice", zh: "口语练习" },
      desc:
        examProfile === "ielts"
          ? { en: "Copy your personalized prompt, practice with the external coach.", zh: "复制你的个性化提示词，用外部教练练习。" }
          : { en: "Practice speaking with the external coach.", zh: "用外部教练练口语。" },
      href: "/external",
      minutes: 5,
    });
  }
  if (plan.transfer.status !== "skipped") {
    acts.push({
      key: "transfer",
      title: { en: "Use it in a new situation", zh: "在新情境中用一次" },
      desc:
        examProfile === "ielts"
          ? { en: "Apply today's language to an IELTS task.", zh: "把今天学的语言用到一个雅思任务里。" }
          : { en: "Apply today's language to a CET task.", zh: "把今天学的语言用到一个四六级任务里。" },
      href: examProfile === "ielts" ? "/ielts" : "/cet",
      minutes: 5,
    });
  }
  return acts;
}

export async function buildSessionPlan(
  plan: MissionPlan,
  examProfile: string,
  userId: number,
): Promise<SessionPlanSummary> {
  const itemRows = await db
    .select({ id: chunksT.id })
    .from(chunksT)
    .where(eq(chunksT.userId, userId))
    .limit(1);
  const hasItems = itemRows.length > 0;

  const all = buildActs(plan, examProfile, hasItems);
  const pending = all.filter((a) => plan[a.key].status === "pending");
  const currentKey = pending[0]?.key;
  const position = currentKey ? all.findIndex((a) => a.key === currentKey) + 1 : all.length;

  return {
    activities: pending,
    position,
    totalCount: all.length,
    totalMinutes: all.reduce((a, b) => a + b.minutes, 0),
    pendingMinutes: pending.reduce((a, b) => a + b.minutes, 0),
    pendingCount: pending.length,
    hasItems,
  };
}
