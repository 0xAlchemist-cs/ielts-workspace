/* ── Error lifecycle — one pure transition ──────────────────────────────────
 * active → improving (1 correct answer) → stable (2) → resolved (3). A wrong
 * answer — or a fresh occurrence logged by addError — sends the mistake back
 * to active AND restarts the streak: "resolved" has to be earned again; it
 * cannot be reached by one lucky correction after a relapse. Pure: no DB, no
 * server imports — the regression suite exercises every transition. */

import type { ErrorStatus } from "./types";

export interface ErrorStreak {
  status: ErrorStatus;
  correctedCount: number;
}

/** The streak after one graded encounter: 5 = produced correctly, 0 = the
 *  mistake recurred, 3 = anything in between (the streak is untouched). */
export function nextErrorStreak(prev: ErrorStreak, quality: 0 | 3 | 5): ErrorStreak {
  if (quality === 5) {
    const correctedCount = prev.correctedCount + 1;
    return {
      status: correctedCount >= 3 ? "resolved" : correctedCount >= 2 ? "stable" : "improving",
      correctedCount,
    };
  }
  if (quality === 0) return { status: "active", correctedCount: 0 };
  return { status: prev.status, correctedCount: prev.correctedCount };
}
