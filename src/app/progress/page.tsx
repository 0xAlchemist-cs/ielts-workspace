import { requireUser } from "@/server/current-user";
import { buildLearningStory } from "@/server/services/learning-story";
import { buildGoalPlan } from "@/server/services/goal-plan";
import { buildProgressCharts } from "@/server/services/progress-charts";
import { learner } from "@/server/services/learner";
import { ProgressView } from "./view";

export const dynamic = "force-dynamic";

export default async function ProgressPage() {
  const cu = await requireUser();
  const L = learner(cu.user.id, cu.profile);
  const exam = cu.user.examProfile;
  const [story, plan, charts] = await Promise.all([
    buildLearningStory(L),
    exam === "ielts" ? buildGoalPlan(L, exam) : null,
    buildProgressCharts(L, exam),
  ]);
  return <ProgressView story={story} plan={plan} charts={charts} />;
}
