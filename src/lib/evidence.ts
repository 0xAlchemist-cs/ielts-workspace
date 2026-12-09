export type EvidenceSource =
  | "ai_band_live"
  | "ai_band_mock"
  | "deterministic_grade"
  | "behavioral_event"
  | "self_report";

export type EvidenceUse = "ability_scoring" | "readiness_state" | "engagement" | "display";

export const USABLE_FOR: Record<EvidenceSource, EvidenceUse[]> = {
  ai_band_live: ["ability_scoring", "readiness_state", "engagement", "display"],
  ai_band_mock: ["display"],
  deterministic_grade: ["ability_scoring", "readiness_state", "engagement", "display"],
  behavioral_event: ["engagement", "display"],
  self_report: ["engagement", "display"],
};

export function isUsableFor(source: EvidenceSource, use: EvidenceUse): boolean {
  return USABLE_FOR[source].includes(use);
}

export function evidenceMean(values: readonly number[]): number | null {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function retrievalAccuracy(rows: readonly { correct: number }[]): number | null {
  return rows.length ? Math.round(rows.filter((r) => r.correct === 1).length * 100 / rows.length) : null;
}

function field(row: unknown, key: string): unknown {
  return typeof row === "object" && row !== null && Object.hasOwn(row, key) ? Reflect.get(row, key) : undefined;
}

function ieltsBand(value: unknown): number | undefined {
  return typeof value === "number" && value >= 1 && value <= 9 && Number.isInteger(value * 2) ? value : undefined;
}

export function isMockFeedback(feedback: unknown): boolean {
  return field(feedback, "isMock") === true;
}

export function attemptBandEvidence(
  row: { feedback: unknown; scores: unknown },
  dimension?: string,
): number | undefined {
  if (isMockFeedback(row.feedback)) return undefined;
  return dimension
    ? ieltsBand(field(row.scores, dimension))
    : ieltsBand(field(row.feedback, "overallEstimate")) ?? ieltsBand(field(row.scores, "overallEstimate"));
}

export function practiceEvidence(row: { responses: unknown; band: number | null; score: number | null }): {
  skill: "reading" | "listening";
  accuracy: number | null;
  band: number | undefined;
} | null {
  const skill = field(row.responses, "taskSkill");
  if (skill !== "reading" && skill !== "listening") return null;
  const source = field(row.responses, "source");
  if (source === "mock_practice") return null;
  const { score } = row;
  const basis = field(field(row.responses, "external"), "bandBasis");
  const referenceOnly = source === "objective_practice" || (typeof basis === "string" && basis.startsWith("passage practice reference"));
  return {
    skill,
    accuracy: score !== null && score >= 0 && score <= 100 ? score : null,
    band: referenceOnly ? undefined : ieltsBand(row.band),
  };
}
