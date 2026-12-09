
export type ExamProfile = "ielts" | "cet4" | "cet6";

export const EXAM_PROFILES: { value: ExamProfile; label: string; zh: string }[] = [
  { value: "ielts", label: "IELTS", zh: "雅思" },
  { value: "cet4", label: "CET-4", zh: "四级" },
  { value: "cet6", label: "CET-6", zh: "六级" },
];

export function isExamProfile(v: string | null | undefined): v is ExamProfile {
  return v === "ielts" || v === "cet4" || v === "cet6";
}

export interface ExamConfig {
  id: ExamProfile;
  label: string;
  zh: string;
  longLabel: string;
  hasCefrLayer: boolean;
  hasSpeakingCoach: boolean;
  hasContentClassifier: boolean;
  practiceRoute: string;
  examLockedRoutes: string[];
}

export const EXAM_CONFIG: Record<ExamProfile, ExamConfig> = {
  ielts: {
    id: "ielts",
    label: "IELTS",
    zh: "雅思",
    longLabel: "IELTS",
    hasCefrLayer: true,
    hasSpeakingCoach: true,
    hasContentClassifier: true,
    practiceRoute: "/ielts",
    examLockedRoutes: ["/writing", "/ielts"],
  },
  cet4: {
    id: "cet4",
    label: "CET-4",
    zh: "四级",
    longLabel: "CET-4 (College English Test Band 4)",
    hasCefrLayer: false,
    hasSpeakingCoach: false,
    hasContentClassifier: false,
    practiceRoute: "/cet",
    examLockedRoutes: [],
  },
  cet6: {
    id: "cet6",
    label: "CET-6",
    zh: "六级",
    longLabel: "CET-6 (College English Test Band 6)",
    hasCefrLayer: false,
    hasSpeakingCoach: false,
    hasContentClassifier: false,
    practiceRoute: "/cet",
    examLockedRoutes: [],
  },
};

export function examConfig(exam: ExamProfile): ExamConfig {
  return EXAM_CONFIG[exam] ?? EXAM_CONFIG.ielts;
}

export function lockedRouteOwner(path: string): ExamProfile | null {
  for (const cfg of Object.values(EXAM_CONFIG)) {
    if (cfg.examLockedRoutes.some((r) => path.startsWith(r))) return cfg.id;
  }
  return null;
}
