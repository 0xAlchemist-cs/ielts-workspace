import { requireUser } from "@/server/current-user";
import { buildLearningStory } from "@/server/services/learning-story";
import { buildGoalPlan } from "@/server/services/goal-plan";
import { buildProgressCharts } from "@/server/services/progress-charts";
import { ProgressView } from "./view";

export const dynamic = "force-dynamic";

/* ── V15.3 Progress = the learning story: what happened lately, what is
 * strengthening, what keeps going wrong, what happens next. Facts from
 * real evidence only — no scores, no mastery claims, no second queue.
 *
 * On top of the story: the target plan (the learner's Settings target band
 * turned into an order of attack) and the charts that show progress toward
 * it. All three are derived on demand from the same evidence — nothing is
 * stored, and an unmeasured skill is never given a number. */

export default async function ProgressPage() {
  const cu = await requireUser();
  const userId = cu.user.id;
  const exam = cu.user.examProfile;
  const [story, plan, charts] = await Promise.all([
    buildLearningStory(userId),
    buildGoalPlan(userId, exam),
    buildProgressCharts(userId, exam),
  ]);
  return <ProgressView story={story} plan={plan} charts={charts} />;
}
