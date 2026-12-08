import type { ErrorCategory, ErrorStatus } from "@/lib/types";
import { plural } from "@/lib/plural";
import { attemptBandEvidence, evidenceMean, practiceEvidence, retrievalAccuracy } from "@/lib/evidence";
import { rankByNeed } from "@/lib/focus-policy";
import { asLearner, type AttemptRow, type LearnerRef } from "@/server/services/learner";

/* ── Error Pattern Detection ────────────────────────────────────────────────
 * Groups isolated errors into recurring patterns. "interested on" ×3 isn't
 * three separate mistakes — it's one pattern: "interested + wrong preposition".
 * Patterns drive Retrieval Engine scheduling and Weakest Link computation. */

export interface ErrorPattern {
  key: string;
  label: string;
  category: ErrorCategory;
  occurrences: number;
  severity: "low" | "medium" | "high";
  examples: { wrong: string; correct: string; module: string }[];
  status: ErrorStatus;
}

/** Detect recurring error patterns from the user's error bank. */
export async function detectErrorPatterns(ref: LearnerRef): Promise<ErrorPattern[]> {
  const rows = await asLearner(ref).errors();

  if (!rows.length) return [];

  const grouped = new Map<string, ErrorPattern>();

  for (const e of rows) {
    // ── Pattern 1: same wrong form repeatedly ────────────────────────────
    const repeatKey = `repeat:${e.wrongForm}`;
    const existing = grouped.get(repeatKey);
    if (existing) {
      existing.occurrences += e.occurrenceCount;
      existing.examples.push({ wrong: e.wrongForm, correct: e.correctForm, module: e.sourceModule });
      existing.severity = existing.occurrences >= 4 ? "high" : existing.occurrences >= 2 ? "medium" : "low";
    } else if (e.occurrenceCount >= 2) {
      grouped.set(repeatKey, {
        key: repeatKey,
        label: `"${e.wrongForm}" — recurring ${e.category.replace("_", " ")}`,
        category: e.category,
        occurrences: e.occurrenceCount,
        severity: e.occurrenceCount >= 4 ? "high" : "medium",
        examples: [{ wrong: e.wrongForm, correct: e.correctForm, module: e.sourceModule }],
        status: e.status,
      });
    }

    // ── Pattern 2: preposition errors with the same headword ─────────────
    if (e.category === "preposition") {
      const headword = e.wrongForm.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (headword.length > 2) {
        const prepKey = `prep:${headword}`;
        const prepExisting = grouped.get(prepKey);
        if (prepExisting) {
          prepExisting.occurrences++;
          prepExisting.examples.push({ wrong: e.wrongForm, correct: e.correctForm, module: e.sourceModule });
          prepExisting.label = `"${headword}" + wrong preposition (recurring)`;
          prepExisting.severity = "high";
        } else {
          const sameWord = rows.filter((r) => r.category === "preposition" && r.wrongForm.toLowerCase().startsWith(headword));
          if (sameWord.length >= 1) {
            grouped.set(prepKey, {
              key: prepKey,
              label: `"${headword}" + wrong preposition`,
              category: "preposition",
              occurrences: sameWord.reduce((a, r) => a + r.occurrenceCount, 0),
              severity: sameWord.length >= 2 ? "high" : "medium",
              examples: sameWord.map((r) => ({ wrong: r.wrongForm, correct: r.correctForm, module: r.sourceModule })),
              status: "active",
            });
          }
        }
      }
    }

    // ── Pattern 3: category clustering (3+ errors in same category) ──────
    const catCount = rows.filter((r) => r.category === e.category && r.status !== "resolved").length;
    if (catCount >= 3) {
      const catKey = `cat:${e.category}`;
      if (!grouped.has(catKey)) {
        grouped.set(catKey, {
          key: catKey,
          label: `Systematic ${e.category.replace("_", " ")} weakness (${catCount} active errors)`,
          category: e.category,
          occurrences: catCount,
          severity: catCount >= 5 ? "high" : "medium",
          examples: rows.filter((r) => r.category === e.category).slice(0, 3).map((r) => ({
            wrong: r.wrongForm, correct: r.correctForm, module: r.sourceModule,
          })),
          status: "active",
        });
      }
    }
  }

  return [...grouped.values()].sort((a, b) => b.occurrences - a.occurrences).slice(0, 8);
}

/* ── Dynamic Learning Profile ──────────────────────────────────────────────
 * Every dimension computed from real learning events. No mock data. */

export interface DimensionScore {
  key: string;
  label: string;
  score: number | null;
  evidence: string;
}

export interface FullLearningProfile {
  overall: DimensionScore[];
  reading: DimensionScore[];
  listening: DimensionScore[];
  speaking: DimensionScore[];
  writing: DimensionScore[];
  standings: ReturnType<typeof rankByNeed<DimensionScore>>;
  weakestLink: { skill: string; subSkill: string; score: number; evidence: string } | null;
  errorPatterns: ErrorPattern[];
  totalEvents: number;
  lastUpdated: number;
}

function gradedDimension(rows: AttemptRow[], key: string, label: string, field = key): DimensionScore {
  const bands = rows.flatMap((r) => attemptBandEvidence(r, field) ?? []).slice(0, 5);
  const mean = evidenceMean(bands);
  return {
    key, label, score: mean === null ? null : Math.round(mean / 9 * 100),
    evidence: mean === null ? "No usable grade for this dimension" : `Practice band ${mean.toFixed(1)} · ${plural(bands.length, "graded sample")}`,
  };
}

export async function computeFullProfile(ref: LearnerRef): Promise<FullLearningProfile> {
  const L = asLearner(ref);
  const [reviews, chunks, speaks, writes, misses, events, practice, retained, errorPatterns] = await Promise.all([
    L.reviews(Date.now() - 30 * 86_400_000 + 1), L.chunks(), L.latestAttempts("speaking"),
    L.latestAttempts("writing"), L.listeningMisses(), L.events(), L.latestPractice(),
    L.retainedChunkIds(), detectErrorPatterns(L),
  ]);
  const transfers = new Set(events.filter((e) => e.type === "speaking_use" || e.type === "ielts_use").map((e) => e.chunkId));
  const transferred = chunks.filter((c) => transfers.has(c.id)).length;
  const retainedCount = chunks.filter((c) => retained.has(c.id)).length;
  const overall: DimensionScore[] = [
    {
      key: "retrieval_accuracy", label: "Retrieval Accuracy", score: retrievalAccuracy(reviews),
      evidence: reviews.length ? `${plural(reviews.length, "graded review")} in the last 30 days` : "No graded reviews in the last 30 days",
    },
    {
      key: "transfer_rate", label: "Verified Transfer Coverage",
      score: transferred ? Math.round(transferred * 100 / chunks.length) : null,
      evidence: `${transferred}/${plural(chunks.length, "chunk")} verified by real cross-context production (speaking/writing use events)`,
    },
    {
      key: "retention", label: "Verified Retention Coverage",
      score: retainedCount ? Math.round(retainedCount * 100 / chunks.length) : null,
      evidence: `${retainedCount}/${plural(chunks.length, "chunk")} verified by successful retention checks across real intervals`,
    },
  ];

  const objective = practice.flatMap((row) => practiceEvidence(row) ?? []);
  const comprehension = (skill: "reading" | "listening"): DimensionScore => {
    const samples = objective.flatMap((r) => r.skill === skill ? r.accuracy ?? [] : []);
    const mean = evidenceMean(samples);
    return { key: "comprehension", label: "Comprehension", score: mean === null ? null : Math.round(mean),
      evidence: mean === null ? "No graded comprehension practice" : `${plural(samples.length, "graded practice set")}` };
  };
  const connected = misses.filter((m) => m.category === "connected_speech").length;
  const skills = {
    reading: [comprehension("reading")],
    listening: [comprehension("listening"), {
      key: "connected", label: "Connected Speech", score: null,
      evidence: connected ? `${plural(connected, "diagnosed miss")} · no accuracy measurement` : "No accuracy measurement",
    }],
    speaking: [
      gradedDimension(speaks, "fluency", "Fluency"),
      gradedDimension(speaks, "grammar", "Grammar"),
      gradedDimension(speaks, "vocabulary", "Vocabulary", "lexical"),
    ],
    writing: [
      gradedDimension(writes, "task_response", "Task Response", "taskResponse"),
      gradedDimension(writes, "coherence", "Coherence"),
      gradedDimension(writes, "lexical", "Lexical Resource"),
      gradedDimension(writes, "grammar", "Grammar"),
    ],
  };
  const standings = rankByNeed(skills);
  const first = standings[0];
  return {
    ...skills, overall, standings,
    weakestLink: first?.weakest ? {
      skill: first.skill, subSkill: first.weakest.label, score: first.weakest.score, evidence: first.weakest.evidence,
    } : null,
    errorPatterns,
    totalEvents: reviews.length + events.length + misses.length,
    lastUpdated: Date.now(),
  };
}
