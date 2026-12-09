
import type { ErrorStatus } from "./types";

export interface ErrorStreak {
  status: ErrorStatus;
  correctedCount: number;
}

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
