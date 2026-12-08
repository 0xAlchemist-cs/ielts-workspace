import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/db";
import { extractPlainText } from "../src/lib/import/extract";
import { saveTextMaterial } from "../src/server/services/content-selection";

interface ManifestEntry {
  file: string;
  title: string;
  topic: string;
  words: number;
  englishRatio: number;
  importable: boolean;
}

async function main() {
  const root = path.join(process.cwd(), "data", "md-corpus");
  const manifest: ManifestEntry[] = JSON.parse(readFileSync(path.join(root, "manifest.json"), "utf-8"));
  const importable = manifest.filter((m) => m.importable);
  console.log(`Manifest: ${manifest.length} entries, ${importable.length} importable`);

  let inserted = 0;
  for (const m of importable) {
    const raw = readFileSync(path.join(root, m.file), "utf-8");
    const { body } = extractPlainText(raw, true);
    const summaryEn = body.replace(/\s+/g, " ").slice(0, 160);
    const minutes = Math.max(3, Math.round(m.words / 180));
    const material = db.transaction((tx) => saveTextMaterial(tx, {
      type: "reading",
      title: m.title,
      topic: m.topic,
      cefr: "B2",
      difficulty: 3,
      vocabDensity: 0.4,
      grammarComplexity: 3,
      ieltsRelevance: 4,
      summaryEn,
      body,
      examProfile: "ielts",
      minutes,
    }, "library"), { behavior: "immediate" });
    if (!material.created) continue;
    inserted++;
    console.log(`  imported: ${m.title} (${m.words} words, ${minutes} min)`);
  }
  console.log(`Done: ${inserted} contents inserted.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
