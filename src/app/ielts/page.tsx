import { requireUser } from "@/server/current-user";
import { IeltsEngineView } from "./engine";
import { ExternalPractice } from "./external-practice";
import { ExternalReportsCard } from "./reports-list";

export default async function IeltsPage() {
  await requireUser();
  return (
    <div>
      {/* V14.2: real exams happen outside; the workspace imports reports and
       * settles ability. The internal full mock is retired. */}
      <ExternalPractice />
      <div className="mt-5">
        <IeltsEngineView />
      </div>
      <ExternalReportsCard />
    </div>
  );
}
