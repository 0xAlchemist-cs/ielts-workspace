import { btn } from "@/components/ui";
import Link from "next/link";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { ArrowRight, Check } from "lucide-react";
import { db } from "@/db";
import { chunkEvents as chunkEventsT, reviewHistory as reviewHistoryT, vocabularies as vocabT } from "@/db/schema";
import { requireUser } from "@/server/current-user";
import { generateTodayMission, type MissionStep } from "@/server/services/mission";
import { getStudyDayCount, getTodayEvidence, getReturningToday } from "@/server/services/progress";
import { projectTomorrow, readMemoryPressure } from "@/server/services/planner";
import { buildSessionPlan } from "@/server/services/session-plan";
import { getTodaysExpression } from "@/server/services/todays-expression";
import { buildReadiness } from "@/server/services/readiness";
import { learner } from "@/server/services/learner";
import { T } from "@/components/i18n";
import { ExpressionAudio } from "@/components/expression-audio";
import { examConfig } from "@/lib/exam-profiles";
import { LiteToggle } from "./lite-toggle";
import { plural } from "@/lib/plural";
import type { MissionPlan } from "@/lib/types";


function greeting() {
  const h = new Date().getHours();
  // 0–4h is late night, NOT morning — midnight must never greet "Good morning"
  if (h >= 5 && h < 12) return { en: "Good morning.", zh: "早上好。" };
  if (h >= 12 && h < 18) return { en: "Good afternoon.", zh: "下午好。" };
  return { en: "Good evening.", zh: "晚上好。" };
}

export default async function HomePage() {
  const cu = await requireUser();
  const userId = cu.user.id;
  const mission = await generateTodayMission(userId);
  const plan = mission.plan as MissionPlan;
  const L = learner(userId, cu.profile);
  const tourDone = (await cookies()).get("tour_done")?.value === "1";
  const hasHistory = tourDone || (await Promise.all([
    db.select({ id: chunkEventsT.id }).from(chunkEventsT).where(eq(chunkEventsT.userId, userId)).limit(1),
    db.select({ id: reviewHistoryT.id }).from(reviewHistoryT).where(eq(reviewHistoryT.userId, userId)).limit(1),
    db.select({ id: vocabT.id }).from(vocabT).where(eq(vocabT.userId, userId)).limit(1),
  ])).some((rows) => rows.length > 0);
  const bilingual = (cu.profile.immersionLevel ?? 1) <= 2;
  const g = greeting();

  if (!hasHistory) {
    return (
      <div className="mx-auto flex min-h-[70vh] w-full max-w-[560px] flex-col justify-center">
        <header>
          <p className="t-caption">
            {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
          </p>
          <h1 className="t-display mt-2">
            <T en={g.en} zh={g.zh} />
          </h1>
        </header>
        <section className="mt-10 rounded-card bg-surface p-6 sm:p-8">
          <h2 className="text-[24px] font-semibold leading-snug tracking-[-0.02em] text-ink text-pretty">
            <T en="Let's build your English ability." zh="来建立你真正的英语能力。" />
          </h2>
          <p className="mt-3 text-[14px] leading-relaxed text-ink-2">
            <T
              en="A quick tour first — see what each part of this workspace is for. Thirty seconds, no test."
              zh="先快速逛一圈——看看这个工作台的每个部分是干嘛的。三十秒，不做题。"
            />
          </p>
          <Link
            href="/welcome"
            className={`${btn.primary} mt-6`}
          >
            <T en="Start the tour" zh="开始导览" />
            <ArrowRight size={15} strokeWidth={2} />
          </Link>
        </section>
      </div>
    );
  }

  const [daysStudied, items, evidence, returning, expr] = await Promise.all([
    getStudyDayCount(userId), L.items(), getTodayEvidence(userId), getReturningToday(userId), getTodaysExpression(L),
  ]);
  const now = new Date().getTime();

  const allDone = mission.status === "completed";
  const startHref = allDone ? "/profile#trajectory" : "/session";
  const trackedSteps: MissionStep[] = ["reading", "listening", "notice", "retrieval", "speaking", "transfer"];
  const doneCount = trackedSteps.filter((key) => plan[key].status === "done").length;

  const sessionSummary = await buildSessionPlan(plan, cu.user.examProfile, userId);

  // is about steadying memory — the title must not pretend it's new learning)
  const dueNow = items.filter((i) => i.dueAt <= now).length;
  const isRescue = plan.rationale?.planWhy?.mode === "rescue";
  const practiceTitle = isRescue
    ? { en: `Steady your memory first — ${plural(dueNow, "item")}`, zh: `先把记忆稳住 — ${dueNow} 项` }
    : dueNow > 0
      ? { en: `Learn & use ${plural(dueNow, "expression")}`, zh: `学习并使用 ${dueNow} 个表达` }
      : { en: "Read something new", zh: "读点新东西" };

  const gap = cu.user.examProfile === "ielts" && cu.profile.targetBand !== null
    ? (await buildReadiness(L, "ielts")).topGap
    : null;
  const planWhy = plan.rationale?.planWhy;
  const whyLine = gap
    ? { en: `Largest measured gap to your current target: ${gap.label.en}.`, zh: `当前个人目标下，最大已测差距：${gap.label.zh}。` }
    : planWhy?.evidenceBased ? planWhy
    : returning.length > 0 ? {
      en: "These need more practice based on your recent activity.",
      zh: "根据你最近的学习情况，这些表达需要再练。",
    } : null;

  const progressBits: { en: string; zh: string }[] = [];
  if (evidence.reviewAnswers > 0)
    progressBits.push({
      en: `${evidence.reviewCorrect}/${evidence.reviewAnswers} recalled`,
      zh: `${evidence.reviewCorrect}/${evidence.reviewAnswers} 已回忆`,
    });
  if (evidence.activated > 0 || evidence.usedInOutput > 0)
    progressBits.push({
      en: plural(evidence.activated + evidence.usedInOutput, "used"),
      zh: `用出 ${evidence.activated + evidence.usedInOutput} 个`,
    });

  let tomorrowLine: { en: string; zh: string } | null = null;
  if (allDone) {
    const t0 = new Date();
    t0.setHours(0, 0, 0, 0);
    const from = t0.getTime() + 2 * 86_400_000;
    const to = from + 86_400_000;
    const dueTomorrowCount = items.filter((i) => i.dueAt >= from && i.dueAt <= to).length;
    const { pressure } = await readMemoryPressure(L);
    const tomorrow = projectTomorrow({
      dueTomorrowCount,
      todayRiskCount: Math.min(pressure.atRiskCount + pressure.recentFailures, 12),
    });
    tomorrowLine = tomorrow.successLine;
  }

  return (
    <div className="space-y-14">
      <header>
        <p className="t-caption">
          {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
          {daysStudied > 0 && ` · Day ${daysStudied}`}
        </p>
        <h1 className="t-display mt-2">
          <T en={g.en} zh={g.zh} />
        </h1>
      </header>

      <section className="card-specular rounded-card bg-surface p-6 sm:p-8">
        <div className="flex items-center justify-between gap-3">
          <span className="t-section">
            {cu.user.examProfile === "ielts" ? (
              <T en="Today's practice" zh="今日练习" />
            ) : (
              <T
                en={`Today's ${examConfig(cu.user.examProfile).label} practice`}
                zh={`今日 ${examConfig(cu.user.examProfile).zh}练习`}
              />
            )}
          </span>
          <LiteToggle lite={!!plan.lite} />
        </div>

        <h2 className="mt-3 text-[24px] font-semibold leading-snug tracking-[-0.02em] text-ink text-pretty">
          <T en={practiceTitle.en} zh={practiceTitle.zh} />
        </h2>
        {!allDone && (
          <p className="mt-1.5 text-[12.5px] tabular-nums text-ink-3">
            <T
              en={`${sessionSummary.pendingCount} activities · ~${sessionSummary.pendingMinutes} min`}
              zh={`${sessionSummary.pendingCount} 项活动 · 约 ${sessionSummary.pendingMinutes} 分钟`}
            />
          </p>
        )}
        {whyLine && (
          <p className="mt-2 text-[13px] leading-relaxed text-ink-3">
            <T en={whyLine.en} zh={whyLine.zh} />
          </p>
        )}

        <div className="mt-7">
          <Link
            href={startHref}
            className={btn.primary}
          >
            {allDone ? (
              <T en="All done — see your progress" zh="都完成了 — 看看你的进步" />
            ) : doneCount > 0 ? (
              <T en="Continue today's learning" zh="继续今天的学习" />
            ) : (
              <T en="Start today's learning" zh="开始今天的学习" />
            )}
            <ArrowRight size={15} strokeWidth={2} />
          </Link>
          <p className="mt-3 text-[12px] text-ink-3">
            ~{sessionSummary.pendingMinutes} min
            {dueNow > 0 && (
              <>
                {" · "}
                <T en={`${plural(dueNow, "item")} from memory`} zh={`凭记忆练 ${dueNow} 项`} />
              </>
            )}
          </p>
          {allDone && tomorrowLine && (
            <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-3">
              <T en="Tomorrow: " zh="明天：" />
              <T en={tomorrowLine.en} zh={tomorrowLine.zh} />
            </p>
          )}
        </div>
      </section>

      {expr && (
        <section className="rounded-card bg-surface p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <span className="t-caption">
              <T en="Today's expression" zh="今日表达" />
            </span>
            {(() => {
              const whyHere: Record<string, { en: string; zh: string }> = {
                overdue: { en: "Time to review", zh: "该复习了" },
                at_risk: { en: "Starting to slip", zh: "开始生疏" },
                retention_check: { en: "Long-term memory check", zh: "长期保持检查" },
                weak_retrieval: { en: "Often forgotten", zh: "经常想不起来" },
                new_item: { en: "New to your memory", zh: "刚进入记忆库" },
                recurring_error: { en: "Recurring mistake", zh: "惯犯错误" },
              };
              const tag = whyHere[expr.category];
              if (!tag) return null;
              return (
                <span className="text-[11px] text-ink-3">
                  <T en={tag.en} zh={tag.zh} />
                </span>
              );
            })()}
          </div>
          <div className="mt-3 flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[20px] font-semibold leading-snug tracking-[-0.015em] text-ink text-pretty">
                {expr.title}
              </p>
              {(expr.meaningEn || expr.meaningZh) && (
                <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
                  {expr.meaningEn || expr.meaningZh}
                  {bilingual && expr.meaningZh && expr.meaningZh !== expr.meaningEn && (
                    <span className="ml-2 text-[12px] opacity-[0.72]">{expr.meaningZh}</span>
                  )}
                </p>
              )}
              {expr.example && (
                <p className="mt-2.5 border-l-2 border-line pl-3 text-[13px] leading-relaxed text-ink-3 text-pretty">
                  {expr.example}
                </p>
              )}
            </div>
            <ExpressionAudio text={expr.title} audioUrl={expr.audioUrl} />
          </div>
          <Link
            href="/review"
            className="press mt-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-accent-text"
          >
            <T en="Retrieve it from memory" zh="闭卷回忆它" />
            <ArrowRight size={13} strokeWidth={2} />
          </Link>
        </section>
      )}

      {progressBits.length > 0 && (
        <p className="text-[12px] text-ink-3">
          <T en="Today · " zh="今天 · " />
          {progressBits.map((b, i) => (
            <span key={i} className="ml-1 inline-flex items-center gap-1">
              {i > 0 && " · "}
              <Check size={11} strokeWidth={2.4} className="text-accent-text" />
              <T en={b.en} zh={b.zh} />
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
