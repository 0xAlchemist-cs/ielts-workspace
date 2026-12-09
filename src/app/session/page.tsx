import { requireUser } from "@/server/current-user";
import { generateTodayMission, isMissionStep, markStepDone } from "@/server/services/mission";
import { buildSessionPlan } from "@/server/services/session-plan";
import { SessionView } from "./view";
import type { MissionPlan } from "@/lib/types";

export const dynamic = "force-dynamic";


export default async function SessionPage() {
  const cu = await requireUser();
  const userId = cu.user.id;
  const mission = await generateTodayMission(userId);
  const plan = mission.plan as MissionPlan;

  const summary = await buildSessionPlan(plan, cu.user.examProfile, userId);
  const allDone = mission.status === "completed";
  const current = summary.activities[0];
  const elapsedMinutes = current
    ? summary.totalMinutes - summary.pendingMinutes
    : summary.totalMinutes;

  return (
    <SessionView
      activities={summary.activities}
      position={allDone ? summary.totalCount : summary.position}
      totalCount={summary.totalCount}
      elapsedMinutes={elapsedMinutes}
      totalMinutes={summary.totalMinutes}
      blocked={!summary.hasItems && (current?.requiresItem ?? false)}
      onComplete={async (step: string) => {
        "use server";
        if (isMissionStep(step)) await markStepDone(userId, step);
      }}
    />
  );
}
