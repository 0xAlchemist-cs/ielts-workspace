"use client";

import Link from "next/link";
import { ArrowRight, ChevronRight, Target } from "lucide-react";
import { T, useBilingual } from "@/components/i18n";
import type {
  ActivityHeatmap,
  BandPoint,
  BandTrend,
  GoalPlan,
  MemoryStage,
  SkillGoal,
} from "@/lib/goal-plan-types";
import { bandShare } from "@/lib/goal-plan-math";
import { readinessStateText } from "@/lib/readiness-types";

/* ── Progress visuals — the target plan and four charts for /progress.
 *
 * Every mark is a number the server derived from graded evidence or from the
 * learner's own event rows (goal-plan.ts / progress-charts.ts). An unmeasured
 * skill says so; an empty range says so. No chart library, no JS animation —
 * plain SVG and CSS so the page stays server-renderable and calm. */

// both band charts draw the whole 0–9 scale: a learner at 3.0 is on the picture
const pct = (b: number) => bandShare(b) * 100;
const band = (b: number | null) => (b == null ? "—" : b.toFixed(1));

const SAMPLE_NOUN: Record<string, { en: string; zh: string }> = {
  reading: { en: "reading set", zh: "组阅读" },
  listening: { en: "listening set", zh: "组听力" },
  writing: { en: "essay", zh: "篇作文" },
  speaking: { en: "speaking round", zh: "轮口语" },
};

function whyLine(s: SkillGoal, bilingual: boolean): string {
  const n = s.evidenceCount;
  const noun = SAMPLE_NOUN[s.skill];
  if (s.currentBand == null) {
    if (n === 0) {
      return bilingual
        ? "还没有评分记录——先完成 3 次，拿到这一科的基线。"
        : "No graded samples yet — the first 3 set this skill's baseline.";
    }
    return bilingual
      ? `目前只有 ${n} 次评分——再 ${s.samplesNeeded} 次读数就可靠了。`
      : `Only ${n} graded sample${n > 1 ? "s" : ""} so far — ${s.samplesNeeded} more makes the reading reliable.`;
  }
  const cur = band(s.currentBand);
  const tgt = band(s.targetBand);
  const count = noun ? `${n} ${noun.en}${n > 1 ? "s" : ""}` : `${n} samples`;
  const countZh = noun ? `${n} ${noun.zh}` : `${n} 次`;
  if (s.gap != null && s.gap > 0) {
    return bilingual
      ? `近 ${countZh}平均 ${cur}，距目标 ${tgt} 还差 ${s.gap.toFixed(1)}。`
      : `Mean ${cur} over ${count} — ${s.gap.toFixed(1)} below target ${tgt}.`;
  }
  return bilingual
    ? `近 ${countZh}平均 ${cur}，已达到目标 ${tgt}。`
    : `Mean ${cur} over ${count} — at or past target ${tgt}.`;
}

/* ── Target gap — one track per skill on the 4–9 band scale ──────────────── */

function TargetGapChart({ skills }: { skills: SkillGoal[] }) {
  const bilingual = useBilingual();
  return (
    <div>
      <div className="space-y-3">
        {skills.map((s) => {
          const measured = s.currentBand != null;
          const short = s.gap != null && s.gap > 0;
          return (
            <div key={s.skill} className="flex items-center gap-3">
              <span className="w-[96px] shrink-0 text-[13px] font-medium text-ink">
                <T en={s.label.en} zh={s.label.zh} />
              </span>
              <div className="relative h-3 flex-1 overflow-hidden rounded-full bg-surface-2">
                {measured && (
                  <div
                    className={`absolute inset-y-0 left-0 rounded-full ${short ? "bg-accent" : "bg-ok"}`}
                    style={{ width: `${pct(s.currentBand as number)}%` }}
                  />
                )}
                {measured && short && (
                  <div
                    className="absolute inset-y-[2px] border-y border-dashed border-warn-text bg-warn/15"
                    style={{
                      left: `${pct(s.currentBand as number)}%`,
                      width: `${pct(s.targetBand as number) - pct(s.currentBand as number)}%`,
                    }}
                  />
                )}
                {s.targetBand != null && (
                  <div
                    className="absolute inset-y-0 w-[2px] bg-ink"
                    style={{ left: `calc(${pct(s.targetBand)}% - 1px)` }}
                    aria-hidden
                  />
                )}
              </div>
              <span className="w-[108px] shrink-0 text-right text-[12px] tabular-nums text-ink-2">
                {measured
                  ? `${band(s.currentBand)} → ${band(s.targetBand)}${!short ? " ✓" : ""}`
                  : bilingual ? "还没有评分证据" : "not measured yet"}
              </span>
            </div>
          );
        })}
      </div>
      <p className="mt-3 text-[12px] text-ink-3">
        <span className="mr-3 inline-flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-accent" />
          {bilingual ? "当前证据" : "evidence"}
        </span>
        <span className="mr-3 inline-flex items-center gap-1.5">
          <span className="inline-block h-2 w-3 border border-dashed border-warn-text bg-warn/15" />
          {bilingual ? "距目标的差距" : "gap"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-[2px] bg-ink" />
          {bilingual ? "目标" : "target"}
        </span>
      </p>
    </div>
  );
}

/* ── The plan — target header, gap chart, ladder, ordered priorities ─────── */

export function GoalPlanSection({ plan }: { plan: GoalPlan }) {
  const bilingual = useBilingual();
  const measured = plan.skills.filter((s) => s.currentBand != null);
  const climb = plan.skills.find((s) => s.skill === plan.ladderSkill);
  const totalMinutes = plan.skills.reduce((a, s) => a + (s.minutes ?? 0), 0);
  const splitTone = ["bg-accent", "bg-ok", "bg-warn", "bg-[#af52de]"];

  return (
    <section>
      <span className="t-section">
        <T en="Target plan" zh="目标规划" />
      </span>

      <div className="card-specular enter mt-3 rounded-2xl bg-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="t-caption flex items-center gap-1.5">
              <Target size={13} strokeWidth={1.8} />
              <T en="Your target" zh="你的目标" />
            </p>
            <p className="mt-1 text-[28px] font-semibold leading-none tracking-[-0.02em] text-ink">
              {plan.targetBand != null ? (
                <T en={`IELTS ${plan.targetBand.toFixed(1)}`} zh={`雅思 ${plan.targetBand.toFixed(1)} 分`} />
              ) : (
                <T en="No target yet" zh="还没设置目标分" />
              )}
            </p>
          </div>
          <p className="text-[13px] leading-relaxed text-ink-2">
            {plan.targetBand == null ? (
              <T
                en="Set a target band in Settings — the plan then aims every skill at it. Your history is never touched."
                zh="在设置里选一个目标分，规划就会让每一科都对准它。不会动你的历史记录。"
              />
            ) : measured.length === 0 ? (
              <T
                en="No skill is measured yet. The plan starts by getting a graded baseline."
                zh="还没有任何一科有评分证据。规划从拿到评分基线开始。"
              />
            ) : (
              <T
                en={`Evidence so far · ${band(plan.overallBand)} across the ${measured.length} measured skill${measured.length > 1 ? "s" : ""} (${plan.skills.length - measured.length} still need${plan.skills.length - measured.length === 1 ? "s" : ""} a baseline)`}
                zh={`当前证据 ${band(plan.overallBand)}——${plan.skills.length} 科里已测 ${measured.length} 科，${plan.skills.length - measured.length} 科还没有基线`}
              />
            )}
          </p>
        </div>
        {plan.targetBand != null && (
          <div className="mt-5">
            <TargetGapChart skills={plan.skills} />
          </div>
        )}
        {plan.targetBand != null && plan.ladder.length > 1 && climb && (
          <div className="mt-5 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[12px] text-ink-3">
              <T en={`${climb.label.en}, one band at a time:`} zh={`${climb.label.zh}，一档一档往上走：`} />
            </span>
            {plan.ladder.map((l, i) => (
              <span key={l.band} className="inline-flex items-center gap-1.5">
                {i > 0 && <ChevronRight size={12} strokeWidth={2} className="text-ink-3" />}
                <span
                  className={`rounded-md px-2 py-0.5 text-[12px] font-semibold tabular-nums ${
                    l.reached ? "bg-accent/[0.1] text-accent-text" : "bg-surface-2 text-ink-3"
                  }`}
                >
                  {l.band.toFixed(1)}
                  {i === 0 && (
                    <span className="ml-1 font-normal opacity-80">
                      <T en="now" zh="现在" />
                    </span>
                  )}
                </span>
              </span>
            ))}
          </div>
        )}
        {plan.targetBand != null && plan.ladder.length === 0 && measured.length > 0 && (
          <p className="mt-4 text-[13px] text-ok-text">
            <T
              en="Every measured skill is at or past the target. Keep the unmeasured ones coming — a plan is only as good as its evidence."
              zh="已测的每一科都达到或超过了目标。继续补上还没测的——规划的可靠程度取决于证据。"
            />
          </p>
        )}
        {plan.targetBand == null && (
          <Link
            href="/settings"
            className="press btn-apple mt-5 inline-flex h-10 items-center gap-2 rounded-lg px-4 text-[13.5px] font-medium text-white"
          >
            <T en="Set a target band" zh="设置目标分数" />
            <ArrowRight size={14} strokeWidth={2} />
          </Link>
        )}
      </div>

      {plan.targetBand != null && (
        <>
          {/* how the learner's own daily minutes split across the skills */}
          {totalMinutes > 0 && (
            <div className="mt-4">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2">
                {plan.priority.map((s, i) => (
                  <div
                    key={s.skill}
                    className={`${splitTone[i % splitTone.length]}`}
                    style={{ width: `${((s.minutes ?? 0) / totalMinutes) * 100}%` }}
                    title={`${bilingual ? s.label.zh : s.label.en} ${s.minutes} min`}
                  />
                ))}
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
                <T
                  en={`Your ${totalMinutes} daily minutes, by priority: `}
                  zh={`每天 ${totalMinutes} 分钟，按优先级分配：`}
                />
                {plan.priority.map((s, i) => (
                  <span key={s.skill} className="inline-flex items-center gap-1">
                    {i > 0 && <span className="mx-1">·</span>}
                    <span className={`inline-block h-1.5 w-1.5 rounded-full ${splitTone[i % splitTone.length]}`} />
                    <span className="text-ink-2">
                      <T en={s.label.en} zh={s.label.zh} /> {s.minutes}
                    </span>
                  </span>
                ))}
              </p>
            </div>
          )}

          <ol className="stagger mt-4 space-y-2.5">
            {plan.priority.map((s) => {
              const stateText = readinessStateText(s.state);
              const tone =
                s.state === "needs_work"
                  ? "bg-warn/[0.10] text-warn-text"
                  : s.state === "on_track" || s.state === "strong"
                    ? "bg-ok/[0.10] text-ok-text"
                    : "bg-surface-2 text-ink-3";
              return (
                <li key={s.skill} className="rounded-2xl bg-surface px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/[0.1] text-[12px] font-semibold tabular-nums text-accent-text">
                      {s.rank}
                    </span>
                    <span className="text-[14px] font-semibold text-ink">
                      <T en={s.label.en} zh={s.label.zh} />
                    </span>
                    <span className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium ${tone}`}>
                      <T en={stateText.en} zh={stateText.zh} />
                    </span>
                    <span className="ml-auto shrink-0 text-[12px] tabular-nums text-ink-3">
                      <T en={`${s.minutes} min / day`} zh={`每天 ${s.minutes} 分钟`} />
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">{whyLine(s, bilingual)}</p>
                  <Link
                    href={s.action.href}
                    className="press mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-accent-text"
                  >
                    <T en={s.action.en} zh={s.action.zh} />
                    <ArrowRight size={13} strokeWidth={2} />
                  </Link>
                </li>
              );
            })}
          </ol>
          <p className="mt-3 text-[12px] leading-relaxed text-ink-3">
            <T
              en="The plan sets priority and practice volume — it does not predict when you will reach the target."
              zh="规划给出的是优先级和练习量，不预测你什么时候达到目标。"
            />
          </p>
        </>
      )}
    </section>
  );
}

/* ── Band trend — one small chart per skill, shared 4–9 scale ────────────── */

const TREND_W = 300;
const TREND_H = 136;
const PAD = { top: 10, right: 10, bottom: 20, left: 24 };

function monthDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function TrendTile({ trend }: { trend: BandTrend }) {
  const bilingual = useBilingual();
  const pts = trend.points;
  const innerW = TREND_W - PAD.left - PAD.right;
  const innerH = TREND_H - PAD.top - PAD.bottom;
  const y = (b: number) => PAD.top + (1 - bandShare(b)) * innerH;
  const x = (p: BandPoint) => {
    if (pts.length < 2) return PAD.left + innerW / 2;
    const t0 = pts[0].at;
    const t1 = pts[pts.length - 1].at;
    return PAD.left + (t1 === t0 ? innerW / 2 : ((p.at - t0) / (t1 - t0)) * innerW);
  };
  const last = pts[pts.length - 1];
  return (
    <div className="rounded-xl bg-surface-2 px-3 pb-2 pt-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-ink">
          <T en={trend.label.en} zh={trend.label.zh} />
        </span>
        <span className={`text-[15px] font-semibold tabular-nums ${last ? "text-ink" : "text-ink-3"}`}>
          {last ? band(last.band) : "—"}
        </span>
      </div>
      {pts.length === 0 ? (
        <p className="mt-2 text-[12px] leading-relaxed text-ink-3">
          <T en={trend.how.en} zh={trend.how.zh} />
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${TREND_W} ${TREND_H}`}
          className="mt-1 h-auto w-full"
          role="img"
          aria-label={`${trend.label.en} band over time`}
        >
          {[2, 4, 6, 8].map((b) => (
            <g key={b}>
              <line x1={PAD.left} x2={TREND_W - PAD.right} y1={y(b)} y2={y(b)} className="stroke-line" strokeWidth={1} />
              <text x={PAD.left - 6} y={y(b) + 3} textAnchor="end" fontSize={9} className="fill-ink-3">
                {b}
              </text>
            </g>
          ))}
          {trend.targetBand != null && (
            <g>
              <line
                x1={PAD.left}
                x2={TREND_W - PAD.right}
                y1={y(trend.targetBand)}
                y2={y(trend.targetBand)}
                className="stroke-warn-text"
                strokeWidth={1.2}
                strokeDasharray="4 3"
              />
              <text x={TREND_W - PAD.right} y={Math.max(9, y(trend.targetBand) - 4)} textAnchor="end" fontSize={9} className="fill-warn-text">
                {bilingual ? "目标" : "target"} {trend.targetBand.toFixed(1)}
              </text>
            </g>
          )}
          {pts.length > 1 && (
            <polyline
              points={pts.map((p) => `${x(p)},${y(p.band)}`).join(" ")}
              fill="none"
              className="stroke-accent"
              strokeWidth={1.6}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {pts.map((p, i) =>
            p.source === "ai_band_live" ? (
              <circle key={i} cx={x(p)} cy={y(p.band)} r={3.4} className="fill-accent">
                <title>{`${monthDay(p.at)} · ${p.band.toFixed(1)}`}</title>
              </circle>
            ) : (
              <circle key={i} cx={x(p)} cy={y(p.band)} r={3.4} className="fill-surface stroke-accent" strokeWidth={1.6}>
                <title>{`${monthDay(p.at)} · ${p.band.toFixed(1)}`}</title>
              </circle>
            ),
          )}
          {pts.length > 1 && (
            <g fontSize={9} className="fill-ink-3">
              <text x={PAD.left} y={TREND_H - 5}>{monthDay(pts[0].at)}</text>
              <text x={TREND_W - PAD.right} y={TREND_H - 5} textAnchor="end">{monthDay(last.at)}</text>
            </g>
          )}
        </svg>
      )}
      {pts.length > 0 && (
        <p className="text-[11.5px] text-ink-3">
          {bilingual
            ? `${pts.length} 次评分 · 实心 = AI 评分 · 空心 = 练习评分`
            : `${pts.length} graded · filled = AI-graded · hollow = practice-graded`}
        </p>
      )}
    </div>
  );
}

export function BandTrendGrid({ trend }: { trend: BandTrend[] }) {
  return (
    <section>
      <span className="t-section">
        <T en="Graded bands over time" zh="评分趋势" />
      </span>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <T
          en="Every point is one graded sample. Mock (offline) grades never appear as a band."
          zh="每个点是一次真实评分。离线 Mock 的分数永远不会画成点。"
        />
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {trend.map((t) => (
          <TrendTile key={t.skill} trend={t} />
        ))}
      </div>
    </section>
  );
}

/* ── Activity heatmap — one cell per local day, Monday-first weeks ────────── */

const CELL = 13;
const STEP = 16;
const HM_LEFT = 26;
const HM_TOP = 16;

function levelOf(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  const r = count / max;
  return r <= 0.25 ? 1 : r <= 0.5 ? 2 : r <= 0.75 ? 3 : 4;
}
// level 0 (a day without activity) is the faint track cell — the calendar
// grid stays readable; future days are left blank
const LEVEL_OPACITY = [1, 0.35, 0.6, 0.8, 1];

export function ActivityHeatmapChart({ activity }: { activity: ActivityHeatmap }) {
  const bilingual = useBilingual();
  const weeks = Math.ceil(activity.days.length / 7);
  const width = HM_LEFT + weeks * STEP - (STEP - CELL) + 2;
  const height = HM_TOP + 7 * STEP - (STEP - CELL) + 2;
  const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  // label the first column and every column whose Monday opens a new month
  const monthLabels: { col: number; text: string }[] = [];
  for (let col = 0; col < weeks; col++) {
    const first = activity.days[col * 7];
    if (!first) break;
    const m = Number(first.date.slice(5, 7)) - 1;
    const prev = col > 0 ? activity.days[(col - 1) * 7] : null;
    if (col === 0 || !prev || prev.date.slice(5, 7) !== first.date.slice(5, 7)) {
      monthLabels.push({ col, text: bilingual ? `${m + 1}月` : MONTH_EN[m] });
    }
  }
  const weekday = bilingual ? ["一", "三", "五"] : ["M", "W", "F"];

  return (
    <section>
      <span className="t-section">
        <T en="Learning activity" zh="学习活跃度" />
      </span>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <T
          en={`${activity.start} → ${activity.end} · reviews, reading and listening sessions, practice, your own sentences`}
          zh={`${activity.start} → ${activity.end} · 复习、阅读/听力、练习、你写的句子`}
        />
      </p>
      {activity.total === 0 ? (
        <div className="mt-3 rounded-2xl border border-dashed border-line px-5 py-6 text-center">
          <p className="text-[13px] text-ink-3">
            <T
              en="Nothing recorded in this range yet. Today's practice is the first square."
              zh="这段时间还没有学习记录。今天的练习就是第一格。"
            />
          </p>
        </div>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="mt-3 h-auto w-full"
            style={{ maxWidth: width * 1.6 }}
            role="img"
            aria-label="Learning activity per day"
          >
            {monthLabels.map((m, i) => (
              <text key={i} x={HM_LEFT + m.col * STEP} y={10} fontSize={10} className="fill-ink-3">
                {m.text}
              </text>
            ))}
            {[0, 2, 4].map((row) => (
              <text key={row} x={HM_LEFT - 6} y={HM_TOP + row * STEP + CELL - 3} textAnchor="end" fontSize={9} className="fill-ink-3">
                {weekday[row / 2]}
              </text>
            ))}
            {activity.days.map((d, i) => {
              const col = Math.floor(i / 7);
              const row = i % 7;
              const level = d.future ? -1 : levelOf(d.count, activity.max);
              return (
                <rect
                  key={d.date}
                  x={HM_LEFT + col * STEP}
                  y={HM_TOP + row * STEP}
                  width={CELL}
                  height={CELL}
                  rx={3}
                  className={level > 0 ? "fill-accent" : "fill-surface-2"}
                  opacity={level < 0 ? 0 : LEVEL_OPACITY[level]}
                >
                  {!d.future && <title>{`${d.date} · ${bilingual ? `${d.count} 项` : `${d.count}`}`}</title>}
                </rect>
              );
            })}
          </svg>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-ink-3">
            <span>
              <T
                en={`${activity.total} acts on ${activity.activeDays} days`}
                zh={`${activity.activeDays} 天有学习，共 ${activity.total} 项`}
              />
            </span>
            <span>
              <T en={`Current streak ${activity.currentStreak}d`} zh={`当前连续 ${activity.currentStreak} 天`} />
              {" · "}
              <T en={`longest ${activity.longestStreak}d`} zh={`最长 ${activity.longestStreak} 天`} />
            </span>
            <span className="inline-flex items-center gap-1">
              {bilingual ? "少" : "less"}
              {[1, 2, 3, 4].map((l) => (
                <span key={l} className="inline-block h-[11px] w-[11px] rounded-[3px] bg-accent" style={{ opacity: LEVEL_OPACITY[l] }} />
              ))}
              {bilingual ? "多" : "more"}
            </span>
          </div>
        </>
      )}
    </section>
  );
}

/* ── Memory ladder — where every expression in the bank sits ──────────────── */

export function MemoryLadderChart({ memory, total }: { memory: MemoryStage[]; total: number }) {
  return (
    <section>
      <span className="t-section">
        <T en="Memory ladder" zh="记忆库阶梯" />
      </span>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <T
          en={`${total} expression${total === 1 ? "" : "s"} in your memory bank — how far each one has climbed. A rung counts every expression that reached it or higher.`}
          zh={`记忆库里有 ${total} 个表达——每个走到了哪一步。每一档统计“到达过这一档或更高”的表达。`}
        />
      </p>
      {total === 0 ? (
        <div className="mt-3 rounded-2xl border border-dashed border-line px-5 py-6 text-center">
          <p className="text-[13px] text-ink-3">
            <T
              en="Your memory bank is empty — save an expression while reading and it starts here."
              zh="记忆库还是空的——阅读时存下一个表达，它就会从这里出发。"
            />
          </p>
        </div>
      ) : (
        <div className="mt-3 space-y-2.5">
          {memory.map((m, i) => {
            const share = total > 0 ? (m.reached / total) * 100 : 0;
            return (
              <div key={m.state} className="flex items-center gap-3">
                <span className="w-[108px] shrink-0 text-[12.5px] text-ink-2">
                  <T en={m.label.en} zh={m.label.zh} />
                </span>
                <div className="h-3.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                  <div
                    className="h-full rounded-full bg-accent"
                    style={{ width: `${share}%`, opacity: 0.35 + (i / Math.max(memory.length - 1, 1)) * 0.65 }}
                  />
                </div>
                <span className="w-[96px] shrink-0 text-right text-[12px] tabular-nums text-ink-2">
                  {m.reached}
                  <span className="text-ink-3"> / {total}</span>
                  {m.count > 0 && (
                    <span className="ml-1 text-ink-3">
                      <T en={`(${m.count} here)`} zh={`(${m.count} 个在此)`} />
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-3 text-[12px] text-ink-3">
        <T
          en="Exposed is not known — an expression only climbs when you retrieve it from memory, use it, and keep it."
          zh="见过 ≠ 学会——表达只有被你凭记忆提取、用出来、留得住，才会往上爬。"
        />
      </p>
    </section>
  );
}
