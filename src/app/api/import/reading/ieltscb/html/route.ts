import { NextResponse } from "next/server";
import { getUserIdOrNull } from "@/server/current-user";
import { badRequest, readJsonBody } from "@/lib/request";
import { confirmIeltscbHtmlImport } from "@/server/services/ieltscb-import";


const MAX_HTML_CHARS = 8_000_000;

export async function POST(req: Request) {
  const userId = await getUserIdOrNull();
  if (!userId) return NextResponse.json({ error: "no user" }, { status: 401 });

  const body = await readJsonBody<{ html?: unknown }>(req);
  const html = typeof body?.html === "string" ? body.html : "";
  if (!html.trim()) return badRequest("html required");
  if (html.length > MAX_HTML_CHARS) return badRequest("html too large");

  const result = await confirmIeltscbHtmlImport(userId, html);
  if (!result.ok) {
    return NextResponse.json({ error: result.code, message: result.message }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    action: result.action,
    taskId: result.taskId,
    attemptId: result.attemptId,
    reportUrl: result.reportUrl,
  });
}
