export type MissCategory =
  | "unknown"
  | "known_not_recognized"
  | "connected_speech"
  | "weak_form"
  | "reduction"
  | "speed"
  | "attention"
  | "meaning_integration";

export const MISS_LABELS: Record<MissCategory, { en: string; zh: string }> = {
  unknown: { en: "Don't know the word", zh: "根本不认识这个词" },
  known_not_recognized: { en: "Know it, but couldn't hear it", zh: "认识，但没听出来" },
  connected_speech: { en: "Words ran together", zh: "连读粘在一起了" },
  weak_form: { en: "Weak form hid it", zh: "弱读吞掉了" },
  reduction: { en: "Reduced (gonna/wanna)", zh: "缩读变形了" },
  speed: { en: "Too fast overall", zh: "整体语速太快" },
  attention: { en: "Attention drifted", zh: "走神了" },
  meaning_integration: { en: "Heard the words, missed the meaning", zh: "词都听到了，句意没接住" },
};
