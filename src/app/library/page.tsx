import { db } from "@/db";
import { contents } from "@/db/schema";
import { requireUser } from "@/server/current-user";
import { isReadableContent } from "@/server/services/content-selection";
import { importSummary, listImports } from "@/server/services/import-resource";
import { examConfig } from "@/lib/exam-profiles";
import { LibraryView } from "./view";

export default async function LibraryPage() {
  const cu = await requireUser();
  const exam = cu.user.examProfile;
  const all = (await db.select().from(contents))
    .sort((a, b) => a.id - b.id)
    // exam-profile corpus: only this goal's material is visible (V8);
    // "archive" = unreadable residue; imported audio/video has no transcript
    // by design — it's real listening material with a playable file
    .filter(
      (c) =>
        c.examProfile === exam &&
        c.topic !== "archive" &&
        (isReadableContent(c) || (c.type === "listening" && !!c.audioUrl && c.audioUrl.startsWith("/api/uploads/"))),
    );
  const [imports, summary] = await Promise.all([listImports(cu.user.id), importSummary(cu.user.id)]);
  const importedContentIds = new Set(imports.flatMap((r) => r.contentId === null ? [] : [r.contentId]));
  return (
    <LibraryView
      contents={all.map((c) => ({
        id: c.id,
        type: c.type,
        title: c.title,
        topic: c.topic,
        cefr: c.cefr,
        showLevel: !c.cefrMeta.estimated && (!importedContentIds.has(c.id) || c.cefrMeta.confidence !== undefined),
        difficulty: c.difficulty,
        vocabDensity: c.vocabDensity,
        ieltsRelevance: c.ieltsRelevance,
        summaryEn: c.summaryEn,
        minutes: c.minutes,
      }))}
      imports={imports}
      importSummary={summary}
      userLevel={examConfig(cu.user.examProfile).hasCefrLayer ? cu.profile.cefr : undefined}
      isIelts={exam === "ielts"}
      examSuffix={cu.user.examProfile === "ielts" ? undefined : examConfig(cu.user.examProfile).label}
      examSuffixZh={cu.user.examProfile === "ielts" ? undefined : examConfig(cu.user.examProfile).zh}
    />
  );
}
