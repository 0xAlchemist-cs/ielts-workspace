import { LEARNING_STATES, type ItemLearningState, type LearningState, type ModuleContext, type RetrievalItemType, type ReviewMode } from "@/lib/types";


export interface RetrievalFormat {
  mode: ReviewMode;
  rationale: string;
  stateAfterSuccess: LearningState;
  stateAfterFailure: LearningState;
}

const STATE_INDEX: Record<LearningState, number> = Object.fromEntries(
  LEARNING_STATES.map((s, i) => [s, i]),
) as Record<LearningState, number>;

function prevState(state: LearningState): LearningState {
  const idx = STATE_INDEX[state];
  return LEARNING_STATES[Math.max(idx - 1, 0)] as LearningState;
}

export function decideFormat(
  itemType: RetrievalItemType,
  learningState: ItemLearningState,
): RetrievalFormat {
  const state = learningState.state;

  if (itemType === "error") {
    return {
      mode: "production",
      rationale: "Error Bank items require production — you must produce the correct form, not recognize it.",
      stateAfterSuccess: "retrieval",
      stateAfterFailure: "exposure",
    };
  }

  switch (state) {
    case "exposure":
      return {
        mode: "recognition",
        rationale: "First encounter — scaffold with choices. You've seen it but not produced it yet.",
        stateAfterSuccess: "recognition",
        stateAfterFailure: "exposure",
      };

    case "understanding":
      return {
        mode: "recognition",
        rationale: "You understand the meaning but haven't recalled it yet — recognition builds the bridge.",
        stateAfterSuccess: "recognition",
        stateAfterFailure: "understanding",
      };

    case "recognition":
      return {
        mode: "cued_recall",
        rationale: "You can recognize it — now produce it with a scaffold (definition + first letter).",
        stateAfterSuccess: "retrieval",
        stateAfterFailure: "recognition",
      };

    case "retrieval": {
      const useCloze = learningState.contextualHits + learningState.contextualMisses <
        learningState.productionHits + learningState.productionMisses;
      return {
        mode: useCloze ? "cloze" : "production",
        rationale: useCloze
          ? "Fill the blank in context — situational retrieval."
          : "See the Chinese, produce the English from memory.",
        stateAfterSuccess: "usage",
        stateAfterFailure: "retrieval",
      };
    }

    case "usage":
      return {
        mode: "context_transfer",
        rationale: "You've used it in your own sentence — now transfer it to a completely different scenario.",
        stateAfterSuccess: "transfer",
        stateAfterFailure: "usage",
      };

    case "transfer": {
      const crossModule = learningState.contexts.length >= 2;
      if (crossModule) {
        return {
          mode: "audio_retrieval",
          rationale: "You've used it across modules — now retrieve it by hearing a situation.",
          stateAfterSuccess: "retention",
          stateAfterFailure: "transfer",
        };
      }
      return {
        mode: "context_transfer",
        rationale: "Still single-context — one more transfer before retention.",
        stateAfterSuccess: "transfer",
        stateAfterFailure: "usage",
      };
    }

    case "retention":
      const total = learningState.productionHits + learningState.contextualHits;
      const formats: ReviewMode[] = ["production", "cloze", "audio_retrieval"];
      const pick = formats[total % formats.length];
      return {
        mode: pick,
        rationale: "Retention maintenance — rotating retrieval formats to prevent pattern matching.",
        stateAfterSuccess: "retention",
        stateAfterFailure: "retrieval",
      };

    default:
      return {
        mode: "production",
        rationale: "Default to production — the highest-value retrieval format.",
        stateAfterSuccess: "usage",
        stateAfterFailure: state,
      };
  }
}

const MODE_SUCCESS: Record<ReviewMode, LearningState> = {
  recognition: "recognition",
  cued_recall: "retrieval",
  production: "usage",
  cloze: "usage",
  context_transfer: "transfer",
  audio_retrieval: "retention",
  retention_check: "retention",
};

export function formatForServedMode(itemType: RetrievalItemType, mode: ReviewMode): RetrievalFormat {
  const stateAfterSuccess: LearningState =
    itemType === "error" && mode === "production" ? "retrieval" : MODE_SUCCESS[mode];
  return {
    mode,
    rationale: `Graded from the format actually served: ${mode}.`,
    stateAfterSuccess,
    stateAfterFailure: "exposure",
  };
}

export function advanceState(
  current: ItemLearningState,
  format: RetrievalFormat,
  quality: 0 | 3 | 5,
  context: ModuleContext,
): ItemLearningState {
  const next = { ...current, achievedAt: { ...current.achievedAt } };
  const now = Date.now();

  if (!next.contexts.includes(context)) {
    next.contexts = [...next.contexts, context];
  }

  if (format.mode === "production" || format.mode === "context_transfer") {
    if (quality >= 3) {
      next.productionHits++;
      next.lastProductionAt = now;
    } else {
      next.productionMisses++;
    }
  } else if (format.mode === "cloze" || format.mode === "audio_retrieval") {
    if (quality >= 3) {
      next.contextualHits++;
      next.lastContextualAt = now;
    } else {
      next.contextualMisses++;
    }
  }

  if (quality === 5) {
    next.state = format.stateAfterSuccess;
    if (!next.achievedAt[next.state]) {
      next.achievedAt[next.state] = now;
    }
  } else if (quality === 0) {
    next.state = prevState(next.state);
  }

  return next;
}

export function stateLabel(state: LearningState): { en: string; zh: string } {
  const labels: Record<LearningState, { en: string; zh: string }> = {
    exposure: { en: "Exposed", zh: "接触" },
    understanding: { en: "Understood", zh: "理解" },
    recognition: { en: "Recognized", zh: "辨认" },
    retrieval: { en: "Retrieved", zh: "提取" },
    usage: { en: "Used", zh: "使用" },
    transfer: { en: "Transferred", zh: "迁移" },
    retention: { en: "Retained", zh: "留存" },
  };
  return labels[state];
}

export function holisticStrength(state: ItemLearningState): number {
  const stateIdx = STATE_INDEX[state.state];
  const base = (stateIdx / (LEARNING_STATES.length - 1)) * 60;
  const production = Math.min(25, state.productionHits * 5);
  const contextual = Math.min(15, state.contextualHits * 5);
  return Math.round(Math.min(100, base + production + contextual));
}
