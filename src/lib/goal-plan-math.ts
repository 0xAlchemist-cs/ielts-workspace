
import { todayKey } from "./text";
import type { ReadinessState } from "./readiness-types";

export const MIN_RELIABLE_SAMPLES = 3;

export function gapToTarget(current: number | null, target: number | null): number | null {
  if (current == null || target == null) return null;
  const gap = Math.round((target - current) * 10) / 10;
  return gap === 0 ? 0 : gap;
}

export function samplesNeeded(bandedSamples: number, minimum = MIN_RELIABLE_SAMPLES): number {
  return Math.max(0, minimum - bandedSamples);
}

const PRIORITY_GROUP: Record<ReadinessState, number> = {
  needs_work: 0,
  none: 1,
  building: 1,
  measured: 2,
  on_track: 2,
  strong: 3,
};

export function sortSkillsByPriority<T extends { state: ReadinessState; gap: number | null }>(
  skills: T[],
): T[] {
  return [...skills].sort(
    (a, b) => PRIORITY_GROUP[a.state] - PRIORITY_GROUP[b.state] || (b.gap ?? 0) - (a.gap ?? 0),
  );
}

export function ladderToTarget(
  current: number | null,
  target: number | null,
): { band: number; reached: boolean }[] {
  if (current == null || target == null) return [];
  const start = Math.floor((current + 1e-9) * 2) / 2;
  const steps = Math.round((Math.abs(target - start)) / 0.5) + 1;
  const dir = target >= start ? 1 : -1;
  const out: { band: number; reached: boolean }[] = [];
  for (let i = 0; i < steps; i++) {
    const band = Math.round((start + dir * i * 0.5) * 2) / 2;
    out.push({ band, reached: band <= current + 1e-9 });
  }
  return out;
}

function weightOf(state: ReadinessState, gap: number | null): number {
  if (state === "needs_work") return 2 + Math.max(0.5, gap ?? 0.5);
  if (state === "none" || state === "building") return 2;
  if (state === "on_track") return 1;
  return 0.5;
}

export function splitMinutesByGap(
  dailyMinutes: number,
  skills: { state: ReadinessState; gap: number | null }[],
): number[] {
  if (dailyMinutes <= 0 || skills.length === 0) return skills.map(() => 0);
  const weights = skills.map((s) => weightOf(s.state, s.gap));
  const total = weights.reduce((a, b) => a + b, 0);
  if (total <= 0) return skills.map(() => Math.floor(dailyMinutes / skills.length));
  const out = weights.map((w) => Math.floor((dailyMinutes * w) / total));
  let remainder = dailyMinutes - out.reduce((a, b) => a + b, 0);
  const byWeight = weights.map((w, i) => ({ w, i })).sort((a, b) => b.w - a.w || a.i - b.i);
  for (let k = 0; remainder > 0 && k < byWeight.length; k++, remainder--) out[byWeight[k].i] += 1;
  return out;
}


export const BAND_SCALE_MIN = 0;
export const BAND_SCALE_MAX = 9;

export function bandShare(band: number): number {
  return Math.min(1, Math.max(0, (band - BAND_SCALE_MIN) / (BAND_SCALE_MAX - BAND_SCALE_MIN)));
}


export const HEATMAP_MIN_DAYS = 28;
export const HEATMAP_MAX_DAYS = 182;

/** Local calendar day of a timestamp — the same key the app uses for daily
 *  missions and progress rows (never UTC: a 23:50 session belongs to the day
 *  the learner experienced it). */
export function localDayKey(ts: number): string {
  return todayKey(new Date(ts));
}

function midnightOf(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Calendar-safe day shift (constructs from date parts — DST cannot move it). */
export function shiftDays(midnightTs: number, days: number): number {
  const d = new Date(midnightTs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime();
}

export function heatmapRange(
  firstTs: number | null,
  now: number = Date.now(),
): { startTs: number; endTs: number } {
  const today = midnightOf(now);
  let startTs = shiftDays(today, -(HEATMAP_MIN_DAYS - 1));
  if (firstTs != null) {
    const first = midnightOf(firstTs);
    if (first < startTs) startTs = first;
  }
  const floor = shiftDays(today, -(HEATMAP_MAX_DAYS - 1));
  if (startTs < floor) startTs = floor;
  const weekday = new Date(startTs).getDay();
  startTs = shiftDays(startTs, -(weekday === 0 ? 6 : weekday - 1));
  let days = Math.round((today - startTs) / 86_400_000) + 1;
  if (days > HEATMAP_MAX_DAYS) {
    startTs = shiftDays(startTs, 7);
    days -= 7;
  }
  return { startTs, endTs: shiftDays(startTs, Math.ceil(days / 7) * 7 - 1) };
}

export function activityStreaks(days: { count: number }[]): { current: number; longest: number } {
  let longest = 0;
  let run = 0;
  for (const d of days) {
    run = d.count > 0 ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].count > 0) current++;
    else if (i === days.length - 1) continue;
    else break;
  }
  return { current, longest };
}
