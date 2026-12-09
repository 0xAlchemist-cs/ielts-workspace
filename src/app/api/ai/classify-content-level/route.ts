import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { contents as contentsT } from "@/db/schema";
import { getUserIdOrNull, getActiveExam } from "@/server/current-user";
import { getProvider } from "@/lib/ai";
import { isLiveConfigured } from "@/lib/ai";
import { examConfig } from "@/lib/exam-profiles";
import { badRequest, readJsonBody } from "@/lib/request";


export async function POST(req: Request) {
  const userId = await getUserIdOrNull();
  if (!userId) return NextResponse.json({ error: "no user" }, { status: 401 });
  const exam = await getActiveExam();
  if (!examConfig(exam).hasContentClassifier) {
    return badRequest("Difficulty analysis is part of the IELTS learning layer.");
  }
  if (!isLiveConfigured()) {
    return badRequest("No AI provider configured — add one in Settings to analyze difficulty.");
  }

  const body = await readJsonBody<{ contentId?: unknown }>(req);
  const contentId = body?.contentId;
  if (typeof contentId !== "number" || !Number.isInteger(contentId) || contentId <= 0) {
    return badRequest("contentId required (positive integer)");
  }

  const [content] = await db.select().from(contentsT).where(eq(contentsT.id, contentId)).limit(1);
  if (!content) return NextResponse.json({ error: "not found" }, { status: 404 });

  const provider = getProvider();

  try {
    const result = await provider.classifyContentLevel({
      title: content.title,
      content: content.body,
      resourceType: content.type,
    });
    // fallback (FallbackProvider after a live error carries isMock) must never
    if (result.isMock || result.confidence < 0.4) {
      return NextResponse.json({
        ok: true,
        level: "unknown",
        confidence: result.confidence,
        summary: result.summary,
        notPersisted: true,
      });
    }
    await db
      .update(contentsT)
      .set({
        cefr: result.level,
        cefrMeta: { confidence: result.confidence, summary: result.summary },
      })
      .where(eq(contentsT.id, contentId));
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json({ error: `Classification failed: ${(e as Error).message.slice(0, 160)}` }, { status: 502 });
  }
}
