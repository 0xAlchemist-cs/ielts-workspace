import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { errors as errorsT } from "@/db/schema";
import { requireUser } from "@/server/current-user";
import { WrongPracticeView } from "./view";

export const dynamic = "force-dynamic";


export default async function PracticePage({ params }: { params: Promise<{ errorId: string }> }) {
  const cu = await requireUser();
  const { errorId } = await params;
  const id = Number(errorId);
  if (!Number.isInteger(id) || id <= 0) notFound();

  const [err] = await db
    .select()
    .from(errorsT)
    .where(and(eq(errorsT.id, id), eq(errorsT.userId, cu.user.id)))
    .limit(1);
  if (!err) notFound();

  return <WrongPracticeView errorId={err.id} wrongForm={err.wrongForm} />;
}
