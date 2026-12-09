import { getActiveExam } from "@/server/current-user";
import { examConfig } from "@/lib/exam-profiles";
import { WelcomeChooser } from "./chooser";

export const dynamic = "force-dynamic";

export default async function WelcomePage() {
  const exam = await getActiveExam();
  return <WelcomeChooser needsLevel={examConfig(exam).hasCefrLayer} />;
}
