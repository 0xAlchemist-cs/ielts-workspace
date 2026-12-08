import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const ROOT = path.resolve(import.meta.dirname, "..");
const ISO_DB = path.join(ROOT, "data", "test-fixtures", "fingerprint-test.db");
process.env.IELTS_DB_PATH = ISO_DB;

const DEFAULT_DB = path.join(ROOT, "data", "app.db");
if (!fs.existsSync(DEFAULT_DB)) {
  console.error("data/app.db not found — run `npm run db:push` first.");
  process.exit(1);
}
for (const p of [ISO_DB, `${ISO_DB}-wal`, `${ISO_DB}-shm`]) {
  if (fs.existsSync(p)) fs.rmSync(p);
}
const schemaSource = new Database(DEFAULT_DB, { readonly: true });
try {
  const ddl = schemaSource
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL " +
      "AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { sql: string }[];
  const iso = new Database(ISO_DB);
  try {
    iso.pragma("foreign_keys = OFF");
    for (const { sql } of ddl) iso.prepare(sql).run();
  } finally {
    iso.close();
  }
} finally {
  schemaSource.close();
}

let pass = 0;
let fail = 0;
const findings: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    findings.push(`${name}${detail ? ` — ${detail}` : ""}`);
  }
  console.log(`${ok ? "✓ PASS" : "✗ FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}
// ≥ 2000 normalized chars shared, then diverging endings
const sharedPrefix = ("The history of urban planning reveals a persistent tension. ".repeat(60)).slice(0, 2400);
const articleA = sharedPrefix + " In conclusion, cities must prioritize green space above all else.";
const articleB = sharedPrefix + " In conclusion, public transport remains the decisive factor.";

async function main() {
  const { db, sqlite } = await import("../src/db");
  const { users, learningProfiles, appConfig, contents, contentHistory, importedResources, sentences } = await import("../src/db/schema");
  const { eq, and } = await import("drizzle-orm");
  const { importContentAction } = await import("../src/app/actions");
  const { importFile, deleteImports, readUpload } = await import("../src/server/services/import-resource");
  const { contentFingerprint } = await import("../src/server/services/content-selection");

  const [u] = await db.insert(users).values({ name: "__fingerprint__" }).returning({ id: users.id });
  const uid = u.id;
  await db.insert(learningProfiles).values({ userId: uid });
  await db.insert(appConfig).values({ key: "activeExam", value: "ielts" });

  /* ── F1 · same 2000-char prefix, different endings → both live ── */
  const a = await importContentAction({ text: articleA, title: "Prefix article A" });
  const b = await importContentAction({ text: articleB, title: "Prefix article B" });
  check("F1: first import created content", a.ok === true && a.duplicate !== true, JSON.stringify(a).slice(0, 80));
  check("F1: second (same prefix, different ending) is NOT a duplicate",
    b.ok === true && b.duplicate !== true && b.id !== a.id, `ok=${b.ok} dup=${(b as { duplicate?: boolean }).duplicate}`);
  const rowsA = await db.select().from(contents).where(eq(contents.examProfile, "ielts"));
  const bodies = rowsA.filter((c) => c.body.includes("In conclusion"));
  check("F1: both distinct bodies exist in the library", bodies.length === 2, `rows=${bodies.length}`);

  /* ── F2 · whitespace/case variants of the SAME text still dedupe ── */
  const messy = articleA.toUpperCase().replace(/ /g, "   \n\t ") + "  ";
  const c = await importContentAction({ text: messy, title: "Same text, messy" });
  check("F2: case/whitespace variant resolves to the original (duplicate)",
    c.ok === true && c.duplicate === true && c.id === a.id, `dup=${(c as { duplicate?: boolean }).duplicate} id=${(c as { id?: number }).id}`);

  /* ── F3 · identical text in ANOTHER exam's corpus is not a duplicate ── */
  const [u4] = await db.insert(users).values({ name: "__fingerprint_cet__", examProfile: "cet4" }).returning({ id: users.id });
  await db.insert(learningProfiles).values({ userId: u4.id });
  await db.update(appConfig).set({ value: "cet4" }).where(eq(appConfig.key, "activeExam"));
  const d = await importContentAction({ text: articleA, title: "Same text, other exam" });
  const cetRows = await db.select().from(contents).where(eq(contents.examProfile, "cet4"));
  check("F3: same body in the CET corpus is its own material (no duplicate)",
    d.ok === true && d.duplicate !== true && cetRows.length === 1, `ok=${d.ok} cetRows=${cetRows.length}`);
  await db.update(appConfig).set({ value: "ielts" }).where(eq(appConfig.key, "activeExam"));

  /* ── F4 · file import dedupes by text fingerprint (and repeat import) ── */
  const fileBody = ("Renewable energy policy differs sharply across regions. ".repeat(80)) +
    " Solar leads in one region; wind dominates another.";
  const mkTxt = (text: string, name: string) => ({ fileName: name, buf: Buffer.from(text, "utf-8") });
  const f1 = await importFile(uid, mkTxt(fileBody, "energy.txt"));
  check("F4: file import created ready content", f1.ok === true && f1.status === "ready", `${f1.status} ${f1.error ?? ""}`);
  const f2 = await importFile(uid, mkTxt(fileBody, "energy-copy.txt"));
  check("F4: re-import of the same text is a duplicate pointing at the content",
    f2.ok === true && f2.status === "duplicate" && f2.contentId === f1.contentId, `status=${f2.status}`);

  /* ── F5 · ownership: deleting imports never removes referenced content ── */
  // paste-created content + a file import that merely REFERENCES it
  const pasted = await importContentAction({
    text: ("Language transfer research shows remarkable patterns. ".repeat(90)) + " Conclusion follows here.",
    title: "Pasted original",
  });
  const pastedBody = (await db.select().from(contents).where(eq(contents.id, (pasted as { id: number }).id)).limit(1))[0].body;
  const ref = await importFile(uid, mkTxt(pastedBody, "pasted-copy.txt"));
  check("F5: file import referencing pasted content is a duplicate (ownsContent false)",
    ref.status === "duplicate" && ref.contentId === (pasted as { id: number }).id, `status=${ref.status}`);
  await deleteImports(uid);
  const survivor = await db.select().from(contents).where(eq(contents.id, (pasted as { id: number }).id)).limit(1);
  check("F5: pasted original survives import deletion (ownership respected)",
    survivor.length === 1 && survivor[0].body === pastedBody);
  const importedOnes = await db.select().from(contents).where(and(eq(contents.examProfile, "ielts"), eq(contents.type, "reading")));
  check("F5: import-CREATED contents were removed by the same delete",
    !importedOnes.some((c) => c.body === fileBody));

  /* ── F6 · legacy-prefix rows still dedupe (dual-read) ──
   * A row written before the fix carries the OLD fingerprint (hash of the
   * first 2000 normalized chars). Re-importing that exact text must still
   * resolve to the legacy row. */
  const legacyBody = (" Maritime trade shaped the modern economy in countless ways. ".repeat(80)) +
    " The final chapter discusses containerization.";
  const legacyFp = contentFingerprint(legacyBody); // = new full-text hash after the fix
  // emulate the pre-fix writer: hash only the first 2000 normalized chars
  const { createHash } = await import("node:crypto");
  const legacyPrefixHash = createHash("sha256")
    .update(legacyBody.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 2000))
    .digest("hex");
  const [legacyRow] = await db.insert(contents).values({
    type: "reading", title: "Legacy row (pre-fix fingerprint)", topic: "imported", cefr: "B2",
    body: legacyBody, fingerprint: legacyPrefixHash, examProfile: "ielts",
  }).returning({ id: contents.id });
  void legacyFp;
  const g = await importContentAction({ text: legacyBody, title: "Re-import of legacy material" });
  check("F6: re-import of a legacy-fingerprint row resolves to it (dual-read)",
    g.ok === true && g.duplicate === true && g.id === legacyRow.id,
    `ok=${g.ok} dup=${(g as { duplicate?: boolean }).duplicate} id=${(g as { id?: number }).id} want=${legacyRow.id}`);
  // and a same-prefix-different-ending variant must NOT match the legacy row
  const legacyVariant = legacyBody.slice(0, 2200) + " A different ending entirely.";
  const h = await importContentAction({ text: legacyVariant, title: "Prefix variant of legacy" });
  check("F6: prefix variant of a legacy row is NOT swallowed by it",
    h.ok === true && h.duplicate !== true && h.id !== legacyRow.id, `dup=${(h as { duplicate?: boolean }).duplicate}`);

  /* ── F7 · same-prefix pair never shares a fingerprint value ── */
  const fpA = contentFingerprint(articleA);
  const fpB = contentFingerprint(articleB);
  check("F7: distinct endings produce distinct full-text fingerprints", fpA !== fpB);
  const dupeFp = contentFingerprint(messy);
  check("F7: normalized variants produce identical fingerprints", dupeFp === fpA);

  const contested = legacyBody.slice(0, 2230) + " An independently published edition with a different conclusion.";
  const [canonical] = await db.insert(contents).values({
    type: "reading", title: "Full fingerprint row", topic: "imported", cefr: "B2",
    body: contested, fingerprint: contentFingerprint(contested), examProfile: "ielts",
  }).returning({ id: contents.id });
  const pastedExact = await importContentAction({ text: contested });
  const fileExact = await importFile(uid, mkTxt(contested, "contested.txt"));
  const matches = await db.select({ id: contents.id }).from(contents).where(eq(contents.fingerprint, contentFingerprint(contested)));
  check("F8: paste must prefer the exact full fingerprint over the earlier prefix candidate",
    pastedExact.duplicate === true && pastedExact.id === canonical.id, JSON.stringify(pastedExact));
  check("F8: upload must prefer the same exact full fingerprint",
    fileExact.status === "duplicate" && fileExact.contentId === canonical.id, JSON.stringify(fileExact));
  check("F8: both entrances leave exactly one row with the full fingerprint", matches.length === 1, `rows=${matches.length}`);

  const fileFirstBody = fileBody + " This version independently reappears as a pasted article.";
  const fileFirst = await importFile(uid, mkTxt(fileFirstBody, "file-first.txt"));
  const pastedAfter = await importContentAction({ text: fileFirstBody });
  check("F9: pasting a file-first article reuses its identity", pastedAfter.duplicate === true && pastedAfter.id === fileFirst.contentId);
  const studied = await importFile(uid, mkTxt(fileBody + " A learner completed this reading.", "studied.txt"));
  if (studied.contentId === undefined) throw new Error("Missing studied fixture");
  await db.insert(contentHistory).values({ userId: uid, contentId: studied.contentId, skill: "reading",
    startedAt: 1000, lastUsedAt: 2000, completedAt: 2000, completionStatus: "completed", timesUsed: 2 });
  await deleteImports(uid);
  const survivors = await db.select({ id: contents.id }).from(contents);
  const [history] = await db.select().from(contentHistory).where(eq(contentHistory.contentId, studied.contentId));
  check("F9: deleting uploads cannot delete an independently pasted material", survivors.some((r) => r.id === fileFirst.contentId));
  const [retained] = await db.select().from(contents).where(eq(contents.id, fileFirst.contentId ?? -1));
  check("F9: local difficulty stays an estimate after its last upload is removed", retained?.cefrMeta.estimated === true);
  check("F10: deleting uploads preserves studied content and its original learning fact",
    survivors.some((r) => r.id === studied.contentId) && history?.completedAt === 2000 && history.timesUsed === 2);

  const shared = fileBody + " Two different upload sources point to this edition.";
  const sourceA = await importFile(uid, mkTxt(shared, "source-a.txt"));
  const sourceB = await importFile(uid, mkTxt(shared.replace(/ /g, "  "), "source-b.txt"));
  if (sourceA.resourceId === undefined || sourceB.resourceId === undefined) throw new Error("Missing source fixtures");
  const denied = await deleteImports(u4.id, sourceA.resourceId);
  check("F11: deleting another learner's upload has no effect", denied.files === 0);
  const removedFirst = await deleteImports(uid, sourceA.resourceId);
  const [remaining] = await db.select().from(importedResources).where(eq(importedResources.id, sourceB.resourceId));
  check("F11: deleting the creating source preserves the other file and its material",
    sourceA.contentId === sourceB.contentId && removedFirst.files === 1 && removedFirst.contents === 0 &&
    remaining?.ownsContent === true && remaining.contentId === sourceA.contentId);
  const removedLast = await deleteImports(uid, sourceB.resourceId);
  check("F11: an unused upload-only material is deleted only with its final source", removedLast.contents === 1);

  const crossExam = await importFile(u4.id, mkTxt(contested, "cet-owner.txt"));
  const [cetRecord] = await db.select().from(importedResources).where(eq(importedResources.userId, u4.id));
  check("F12: bytes and text in another exam follow the requesting learner, not the global exam selector",
    crossExam.contentId !== canonical.id && cetRecord.examProfile === "cet4" && cetRecord.contentId === crossExam.contentId);

  const nullBody = fileBody + " This older plain-text corpus item never received a fingerprint.";
  const [oldPlain] = await db.insert(contents).values({
    type: "reading", title: "Older plain text", topic: "reading", cefr: "B2", body: nullBody, examProfile: "ielts",
  }).returning({ id: contents.id });
  const nullReuse = await importContentAction({ text: nullBody.replace(/ /g, "  ") });
  check("F13: historical text without a fingerprint is matched by normalized body without rewriting it",
    nullReuse.id === oldPlain.id &&
    (await db.select().from(contents).where(eq(contents.id, oldPlain.id)))[0].fingerprint === null);

  const atomicBody = fileBody + " File ownership failure fixture.";
  sqlite.exec(`CREATE TRIGGER verify_import_source_abort BEFORE INSERT ON imported_resources
    WHEN NEW.file_name = 'ownership-fail.txt' BEGIN SELECT RAISE(ABORT, 'fixture ownership failure'); END`);
  const failedFile = await importFile(uid, mkTxt(atomicBody, "ownership-fail.txt"));
  sqlite.exec("DROP TRIGGER verify_import_source_abort");
  check("F14: failure inserting the source rolls back the already inserted material and registry",
    !failedFile.ok &&
    (await db.select().from(contents).where(eq(contents.fingerprint, contentFingerprint(atomicBody)))).length === 0 &&
    (await db.select().from(importedResources).where(eq(importedResources.fileName, "ownership-fail.txt"))).length === 0);
  const retry = await importFile(uid, mkTxt(atomicBody, "ownership-fail.txt"));
  check("F14: retry after a source-write failure creates one complete material", retry.status === "ready");
  if (retry.resourceId === undefined || retry.contentId === undefined) throw new Error("Missing retry fixture");
  sqlite.exec(`CREATE TRIGGER verify_import_delete_abort BEFORE DELETE ON contents
    WHEN OLD.id = ${retry.contentId} BEGIN SELECT RAISE(ABORT, 'fixture deletion failure'); END`);
  const failedDelete = await Promise.allSettled([deleteImports(uid, retry.resourceId)]);
  sqlite.exec("DROP TRIGGER verify_import_delete_abort");
  const [retrySource] = await db.select().from(importedResources).where(eq(importedResources.id, retry.resourceId));
  check("F14: material deletion failure rolls back removal of the source and leaves the file usable",
    failedDelete[0].status === "rejected" &&
    retrySource != null && (await readUpload(retrySource.storageKey)) !== null &&
    (await db.select().from(contents).where(eq(contents.id, retry.contentId))).length === 1);

  const pasteFailure = fileBody + " Failed sentence-cache fixture.";
  sqlite.exec(`CREATE TRIGGER verify_paste_sentence_abort BEFORE INSERT ON sentences
    WHEN NEW.text LIKE '%Failed sentence-cache fixture%' BEGIN SELECT RAISE(ABORT, 'fixture sentence failure'); END`);
  const failedPaste = await Promise.allSettled([importContentAction({ text: pasteFailure })]);
  sqlite.exec("DROP TRIGGER verify_paste_sentence_abort");
  check("F14: paste sentence-write failure does not leave a material",
    failedPaste[0].status === "rejected" &&
    (await db.select().from(contents).where(eq(contents.fingerprint, contentFingerprint(pasteFailure)))).length === 0);
  const retryPaste = await importContentAction({ text: pasteFailure });
  check("F14: pasted material and its sentences can be committed on retry",
    retryPaste.id !== undefined && (await db.select().from(sentences).where(eq(sentences.contentId, retryPaste.id))).length > 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) {
    console.log("\nFAILURES:");
    for (const f of findings) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
