/* ── IELTS Atlas → IELTS Workspace importer ──────────────────────────────────
 * Extracts the 239 reading passages from the IELTS Atlas bank
 * (C:\Users\Lenovo\IELTS-practice\assets\generated\reading-exams) and imports
 * them through the workspace's own content pipeline (importContentAction):
 * full-text fingerprint dedup applies automatically — passages already in
 * the Cambridge corpus land as duplicates, not as copies.
 *
 * Parsing is NON-EXECUTING: each bank file's register("id", { … }) payload
 * is sliced out by brace balancing and JSON.parse'd — bank files are data,
 * never eval'd.
 *
 * Idempotent: re-running resolves every prior import to its duplicate.
 *
 * Modes:
 *   --dry-run   extract + report only (no database writes)
 *   (default)   import into the current IELTS_DB_PATH database
 *
 * Run: npx tsx scripts/import-ielts-atlas.ts [--dry-run]   */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "C:\\Users\\Lenovo\\IELTS-practice\\assets\\generated\\reading-exams";
const DRY = process.argv.includes("--dry-run");

/* ── extraction (no execution: brace-balanced JSON slice) ───────────────── */

/** Slice the { … } object literal that follows the first register( call and
 *  parse it as JSON. Throws when the payload is not clean JSON. */
function extractRegisteredJson(src: string): unknown {
  const marker = ".register(";
  const start = src.indexOf(marker);
  if (start < 0) throw new Error("register call not found");
  const open = src.indexOf("{", start);
  if (open < 0) throw new Error("object literal not found");
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return JSON.parse(src.slice(open, i + 1));
    }
  }
  throw new Error("unbalanced object literal");
}

interface AtlasExam {
  examId: string;
  title: string;
  category: string;
  text: string;
  words: number;
}

function htmlToText(html: string): string {
  let s = html;
  // interactive scaffolding: paragraph dropzones/labels are quiz UI, not prose
  s = s.replace(/<div class="paragraph-label"[^>]*>[\s\S]*?<\/div>/g, " ");
  s = s.replace(/<div class="[^"]*dropzone[^"]*"[^>]*>[\s\S]*?<\/div>/g, " ");
  // block-level boundaries become paragraph breaks
  s = s.replace(/<\/(p|h1|h2|h3|h4|li|div)>/gi, "\n\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  // strip remaining tags
  s = s.replace(/<[^>]+>/g, " ");
  // entities (the common set the bank uses)
  s = s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
       .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  // template boilerplate lines
  s = s.split("\n").filter((line) => !/^\s*(READING PASSAGE \d|You should spend about 20 minutes)/i.test(line)).join("\n");
  // collapse whitespace, keep paragraph breaks
  s = s.replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
  return s;
}

function extractAll(): { exams: AtlasExam[]; parseFailures: string[] } {
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith(".js") && f !== "manifest.js");
  const out: AtlasExam[] = [];
  const failures: string[] = [];
  for (const f of files) {
    try {
      const d = extractRegisteredJson(fs.readFileSync(path.join(SRC, f), "utf8")) as {
        examId: string;
        meta: { title: string; category?: string };
        passage: { blocks: { kind: string; html?: string; text?: string }[] };
      };
      const body = (d.passage?.blocks ?? [])
        .map((b) => (b.kind === "text" ? (b.text ?? "") : htmlToText(b.html ?? "")))
        .filter((t) => t.trim().length > 0)
        .join("\n\n");
      out.push({
        examId: d.examId,
        title: (d.meta?.title ?? d.examId).trim(),
        category: d.meta?.category ?? "P?",
        text: body,
        words: body.split(/\s+/).filter(Boolean).length,
      });
    } catch (e) {
      failures.push(`${f}: ${(e as Error).message}`);
    }
  }
  return { exams: out, parseFailures: failures };
}

/* ── import ─────────────────────────────────────────────────────────────── */

async function main() {
  const { exams, parseFailures } = extractAll();
  if (parseFailures.length) console.log(`[atlas] parse failures:\n  ${parseFailures.join("\n  ")}`);
  const usable = exams.filter((e) => e.words >= 50 && /[a-zA-Z]/.test(e.text));
  console.log(`[atlas] extracted ${exams.length} passages, ${usable.length} usable (>=50 words), ${parseFailures.length} parse failures`);
  const wordStats = usable.map((e) => e.words).sort((a, b) => a - b);
  if (wordStats.length) {
    console.log(`[atlas] words: min=${wordStats[0]} median=${wordStats[Math.floor(wordStats.length / 2)]} max=${wordStats[wordStats.length - 1]}`);
  }

  if (DRY) {
    for (const cat of ["P1", "P2", "P3"]) {
      const s = usable.find((e) => e.category === cat);
      if (s) console.log(`\n[atlas] sample ${cat}: "${s.title}" (${s.words} words)\n${s.text.slice(0, 260)}…`);
    }
    return;
  }

  const { importContentAction } = await import("../src/app/actions");
  const { db } = await import("../src/db");
  const { users, learningProfiles, appConfig } = await import("../src/db/schema");
  const { eq } = await import("drizzle-orm");
  const [cfg] = await db.select().from(appConfig).where(eq(appConfig.key, "activeExam")).limit(1);
  if (cfg?.value && cfg.value !== "ielts") {
    console.error(`[atlas] active exam is "${cfg.value}" — Atlas passages are IELTS material; refusing to import into another exam's corpus.`);
    process.exit(1);
  }
  const [u] = await db.select().from(users).where(eq(users.examProfile, "ielts")).limit(1);
  if (!u) { console.error("[atlas] no ielts user"); process.exit(1); }
  // learning_profiles has no unique constraint on user_id — "onConflictDoNothing"
  // had nothing to conflict with and silently appended a blank second profile.
  // Create the row only when the learner has none.
  const [existingProfile] = await db.select({ id: learningProfiles.id })
    .from(learningProfiles).where(eq(learningProfiles.userId, u.id)).limit(1);
  if (!existingProfile) await db.insert(learningProfiles).values({ userId: u.id });

  let created = 0, duplicate = 0, rejected = 0;
  const dupTitles: string[] = [];
  for (const e of usable) {
    const res = await importContentAction({
      text: e.text,
      title: `[${e.category}] ${e.title}`.slice(0, 180),
      topic: `atlas-${e.category.toLowerCase()}`.slice(0, 40),
    }) as { ok?: boolean; duplicate?: boolean; error?: string; id?: number };
    if (res.ok && res.duplicate) { duplicate++; if (dupTitles.length < 8) dupTitles.push(e.title); }
    else if (res.ok) created++;
    else { rejected++; console.log(`[atlas] rejected: ${e.title} — ${res.error ?? ""}`); }
  }
  console.log(`\n[atlas] RESULT: ${created} created, ${duplicate} duplicates (skipped), ${rejected} rejected`);
  if (dupTitles.length) console.log(`[atlas] sample duplicates (already in library): ${dupTitles.join(" | ")}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
