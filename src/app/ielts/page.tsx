import { requireUser } from "@/server/current-user";
import { IeltsEngineView } from "./engine";
import { ExternalPractice } from "./external-practice";
import { ExternalReportsCard } from "./reports-list";

export default async function IeltsPage() {
  await requireUser();
  return (
    <div>
      <ExternalPractice />
      <div className="mt-5">
        <IeltsEngineView />
      </div>
      <ExternalReportsCard />
    </div>
  );
}
