import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, eq, exists, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { chunks, contents as contentsT, contentHistory, dailyMissions, importedResources, listeningClips, listeningMisses, sentences, shadowAttempts, users } from "@/db/schema";
import type { Content } from "@/db/schema";
import { getProvider, isLiveConfigured } from "@/lib/ai";
import { examConfig } from "@/lib/exam-profiles";
import { saveTextMaterial } from "@/server/services/content-selection";
import { analyzeContent } from "@/server/services/content-analysis";
import {
  FORMAT_KIND,
  MAX_SIZE,
  MIME_OF,
  extractDocx,
  extractPdf,
  extractPlainText,
  extractSubtitles,
  ocrImage,
  sha256,
  sniffFormat,
  type ImportFormat,
  type NormalizedText,
} from "@/lib/import/extract";

const UPLOAD_DIR = path.join(process.cwd(), "data", "uploads");

export type ImportStatus = "ready" | "duplicate" | "needs_attention" | "needs_transcription" | "failed";

export interface ImportResult {
  ok: boolean;
  status: ImportStatus | "rejected";
  resourceId?: number;
  contentId?: number;
  contentType?: Content["type"];
  duplicate?: boolean;
  title?: string;
  format?: ImportFormat;
  kind?: string;
  meta?: { pages?: number; durationMs?: number; ocrConfidence?: number; cues?: number; folder?: string };
  /** V9: AI-analyzed difficulty level (only set for IELTS imports with live AI) */
  level?: string;
  error?: string;
}

const SAFE_KEY = /^[a-f0-9-]{36}\.[a-z0-9]{2,4}$/;

/** Stream an uploaded file back for playback. Key re-validation makes path
 * traversal structurally impossible (uuid names only, fixed directory). */
export async function readUpload(storageKey: string): Promise<{ buf: Buffer; mime: string } | null> {
  if (!SAFE_KEY.test(storageKey)) return null;
  const format = storageKey.split(".")[1] as ImportFormat;
  const mime = MIME_OF[format];
  if (!mime) return null;
  try {
    const buf = await readFile(path.join(UPLOAD_DIR, path.basename(storageKey)));
    return { buf, mime };
  } catch {
    return null;
  }
}

/** Sanitize a client-provided relative folder path ("Reading/…") into a safe
 * display-only meta value — no traversal segments, no drive letters. */
function sanitizeRelPath(rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  const parts = rel
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== "." && p !== ".." && !/[:*?"<>|]/.test(p));
  if (!parts.length) return undefined;
  return parts.slice(0, 6).join("/").slice(0, 200);
}

export async function importFile(
  userId: number,
  input: { fileName: string; buf: Buffer; durationMs?: number; relPath?: string },
): Promise<ImportResult> {
  const fileName = input.fileName.slice(0, 200).replace(/[\r\n"]/g, "");
  const buf = input.buf;
  const folder = sanitizeRelPath(input.relPath);
  const baseMeta = folder ? { folder } : {};
  const [owner] = await db.select({ exam: users.examProfile }).from(users).where(eq(users.id, userId));
  if (!owner) return { ok: false, status: "rejected", error: "Import owner not found.", meta: baseMeta };
  const { exam } = owner;

  if (buf.length === 0) return { ok: false, status: "rejected", error: "Empty file.", meta: baseMeta };
  const format = sniffFormat(buf, fileName);
  if (!format) {
    return {
      ok: false,
      status: "rejected",
      error: `Unsupported file type. Supported: PDF, DOCX, TXT, MD, PNG/JPG/WEBP, SRT/VTT, MP3, WAV, M4A, MP4.`,
      meta: baseMeta,
    };
  }
  const kind = FORMAT_KIND[format];
  if (buf.length > MAX_SIZE[kind]) {
    return { ok: false, status: "rejected", error: `File too large (limit ${Math.round(MAX_SIZE[kind] / 1048576)} MB).`, meta: baseMeta };
  }

  const hash = sha256(buf);
  const [previous] = await db
    .select({ resource: importedResources, contentType: contentsT.type })
    .from(importedResources)
    .leftJoin(contentsT, eq(importedResources.contentId, contentsT.id))
    .where(and(eq(importedResources.userId, userId), eq(importedResources.contentHash, hash)));
  const prior = previous?.resource;
  if (prior) {
    return {
      ok: true,
      status: prior.status === "ready" ? "duplicate" : prior.status,
      resourceId: prior.id,
      contentId: prior.contentId ?? undefined,
      contentType: previous.contentType ?? undefined,
      duplicate: true,
      title: prior.fileName,
      format: prior.format as ImportFormat,
      kind: prior.resourceType,
      meta: { ...baseMeta, ...prior.meta },
      error: prior.error ?? undefined,
    };
  }

  const storageKey = `${randomUUID()}.${format}`;
  const resource = { userId, fileName, resourceType: kind, format, mimeType: MIME_OF[format],
    fileSize: buf.length, contentHash: hash, storageKey, examProfile: exam };
  const fail = (status: "needs_attention" | "failed", error: string, meta: ImportResult["meta"] = {}): ImportResult => {
    const details = { ...baseMeta, ...meta };
    const [row] = db.insert(importedResources).values({
      ...resource, status, error, ownsContent: false, meta: details,
    }).returning({ id: importedResources.id }).all();
    return { ok: status !== "failed", status, resourceId: row.id, error, format, kind, meta: details };
  };

  try {
    await mkdir(UPLOAD_DIR, { recursive: true });
    await writeFile(path.join(UPLOAD_DIR, storageKey), buf);
    if (kind === "audio" || kind === "video") {
      const durationMs = input.durationMs && input.durationMs > 0 && input.durationMs < 24 * 3600_000
        ? Math.round(input.durationMs)
        : undefined;
      const minutes = durationMs ? Math.max(1, Math.round(durationMs / 60_000)) : 5;
      const meta = { ...baseMeta, ...(durationMs ? { durationMs } : {}) };
      const { resourceId, contentId } = db.transaction((tx) => {
        const [r] = tx.insert(importedResources)
          .values({ ...resource, status: "needs_transcription", ownsContent: true, meta })
          .returning({ id: importedResources.id }).all();
        const c = tx
          .insert(contentsT)
          .values({
            type: "listening",
            title: fileName.replace(/\.[a-z0-9]+$/i, "").slice(0, 160) || "Imported audio",
            body: "",
            topic: "imported",
            cefr: "B2",
            cefrMeta: { estimated: true },
            difficulty: 3,
            minutes,
            audioUrl: `/api/uploads/${r.id}`,
            examProfile: exam,
          })
          .returning({ id: contentsT.id })
          .all()[0];
        tx.update(importedResources).set({ contentId: c.id }).where(eq(importedResources.id, r.id)).run();
        return { resourceId: r.id, contentId: c.id };
      });
      return {
        ok: true, status: "needs_transcription", resourceId, contentId, contentType: "listening",
        title: fileName, format, kind, meta,
        error: "Audio imported. Transcription isn't available locally yet — the Listening Lab works with or without a transcript.",
      };
    }

    // ── text-bearing formats: extract → analyze → content ──────────────────
    let normalized: NormalizedText;
    try {
      if (format === "pdf") normalized = await extractPdf(buf);
      else if (format === "docx") normalized = await extractDocx(buf);
      else if (format === "srt" || format === "vtt") normalized = await extractSubtitles(buf.toString("utf-8"));
      else if (format === "png" || format === "jpg" || format === "webp") normalized = await ocrImage(buf);
      else normalized = extractPlainText(buf.toString("utf-8"), format === "md");
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === "NO_TEXT_LAYER") {
        return fail(
          "needs_attention",
          "This PDF looks scanned (no text layer). Page-image OCR isn't available yet — import a text PDF, or paste the text.",
        );
      }
      return fail("failed", `Couldn't extract text from this ${format.toUpperCase()} file.`);
    }

    const words = normalized.body.split(/\s+/).filter(Boolean).length;
    if (words < 30 || !/[a-zA-Z]/.test(normalized.body)) {
      return fail(
        "needs_attention",
        (normalized.meta.ocrConfidence ?? 100) < 70
          ? "OCR couldn't read enough text from this image — some text may need review or the image may not contain English."
          : "Couldn't find enough English text in this file.",
        normalized.meta,
      );
    }

    const analysis = await analyzeContent(normalized.body);
    const type = kind === "subtitle" ? "listening" : "reading";
    const meta = { ...baseMeta, ...normalized.meta };
    const { material, resourceId } = db.transaction((tx) => {
      const material = saveTextMaterial(tx, {
        type,
        title: (normalized.title || fileName).slice(0, 160) || "Imported material",
        topic: analysis.topic || "imported",
        cefr: analysis.cefr as (typeof contentsT.$inferInsert)["cefr"],
        cefrMeta: { estimated: true },
        difficulty: analysis.difficulty,
        body: normalized.body,
        minutes: Math.max(1, Math.round(words / 130)),
        examProfile: exam,
      }, "upload");
      const [row] = tx.insert(importedResources).values({
        ...resource, status: material.created ? "ready" : "duplicate",
        contentId: material.id, ownsContent: material.created, meta,
      }).returning({ id: importedResources.id }).all();
      return { material, resourceId: row.id };
    }, { behavior: "immediate" });

    const { id: contentId } = material;
    if (!material.created) {
      return {
        ok: true, status: "duplicate", resourceId, contentId, contentType: material.type,
        duplicate: true, title: normalized.title || fileName, format, kind, meta,
      };
    }

    // ── V9 (IELTS only): AI difficulty classification — one call per new
    // content; failure degrades to "not analyzed yet", never blocks import.
    // The local heuristic estimate below (analysis.cefr) participates in
    // ranking ONLY — the UI never displays an unanalyzed level. ────────────
    let level: string | undefined;
    if (examConfig(exam).hasContentClassifier && isLiveConfigured()) {
      try {
        const provider = getProvider();
        if (provider.classifyContentLevel) {
          const cls = await provider.classifyContentLevel({
            title: normalized.title || fileName,
            content: normalized.body,
            resourceType: type,
          });
          // isMock results come from the FallbackProvider after a live error —
          // a heuristic "B1, confidence 0.5" is demo output, never verified
          // difficulty data. Content stays at unknown-for-display instead.
          if (!cls.isMock) {
            await db
              .update(contentsT)
              .set({ cefr: cls.level, cefrMeta: { confidence: cls.confidence, summary: cls.summary } })
              .where(eq(contentsT.id, contentId));
            level = cls.level;
          }
        }
      } catch {
        /* classification is best-effort — content stays at unknown-for-display */
      }
    }

    return {
      ok: true, status: "ready", resourceId, contentId, contentType: material.type,
      title: normalized.title || fileName, format, kind, level, meta,
    };
  } catch (e) {
    await removeUpload(storageKey);
    return { ok: false, status: "failed", error: `Import failed: ${(e as Error).message.slice(0, 160)}`, format, kind, meta: baseMeta };
  }
}

export interface ImportListItem {
  id: number;
  fileName: string;
  folder: string | null;
  format: string;
  resourceType: string;
  status: ImportStatus;
  error: string | null;
  contentId: number | null;
  contentType: Content["type"] | null;
  fileSize: number;
  createdAt: number;
}

export async function listImports(userId: number): Promise<ImportListItem[]> {
  const rows = await db.select({ file: importedResources, contentType: contentsT.type })
    .from(importedResources).leftJoin(contentsT, eq(importedResources.contentId, contentsT.id))
    .where(eq(importedResources.userId, userId));
  return rows
    .map(({ file: r, contentType }) => ({
      id: r.id,
      fileName: r.fileName,
      folder: r.meta.folder ?? null,
      format: r.format,
      resourceType: r.resourceType,
      status: r.status,
      error: r.error,
      contentId: r.contentId,
      contentType,
      fileSize: r.fileSize,
      createdAt: r.createdAt,
    }))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 500);
}

export interface ImportSummary {
  total: number;
  ready: number; // learnable now (ready + duplicates that produced content)
  needsAttention: number; // needs_attention | needs_transcription | failed
}

export async function importSummary(userId: number): Promise<ImportSummary> {
  const rows = await db
    .select({ status: importedResources.status })
    .from(importedResources)
    .where(eq(importedResources.userId, userId));
  const s: ImportSummary = { total: rows.length, ready: 0, needsAttention: 0 };
  for (const r of rows) {
    if (r.status === "ready" || r.status === "duplicate") s.ready++;
    else s.needsAttention++;
  }
  return s;
}

export async function deleteImports(userId: number, resourceId?: number) {
  const result = db.transaction((tx) => {
    const scope = and(eq(importedResources.userId, userId),
      resourceId === undefined ? undefined : eq(importedResources.id, resourceId));
    const files = tx.delete(importedResources).where(scope).returning().all();
    const owned = new Set(files.flatMap((r) =>
      r.contentId !== null && (r.ownsContent ?? r.status !== "duplicate") ? [r.contentId] : []));
    let removedContents = 0;

    for (const id of owned) {
      const [remaining] = tx.select({ id: importedResources.id }).from(importedResources)
        .where(eq(importedResources.contentId, id)).orderBy(importedResources.id).limit(1).all();
      if (remaining) {
        tx.update(importedResources).set({ ownsContent: true }).where(eq(importedResources.id, remaining.id)).run();
        continue;
      }

      const referenced = tx.select({ id: contentsT.id }).from(contentsT).where(and(eq(contentsT.id, id), or(
        exists(tx.select().from(contentHistory).where(eq(contentHistory.contentId, id))),
        exists(tx.select().from(listeningMisses).where(eq(listeningMisses.contentId, id))),
        exists(tx.select().from(shadowAttempts).where(eq(shadowAttempts.contentId, id))),
        exists(tx.select().from(chunks).where(eq(chunks.sourceContentId, id))),
        exists(tx.select().from(dailyMissions).where(sql`${id} in (
          json_extract(${dailyMissions.plan}, '$.reading.contentId'),
          json_extract(${dailyMissions.plan}, '$.listening.contentId'),
          json_extract(${dailyMissions.plan}, '$.notice.contentId')
        )`)),
      ))).get();
      if (referenced) continue;

      tx.delete(sentences).where(eq(sentences.contentId, id)).run();
      tx.delete(listeningClips).where(eq(listeningClips.contentId, id)).run();
      removedContents += tx.delete(contentsT).where(eq(contentsT.id, id)).run().changes;
    }

    if (files.length) {
      tx.update(contentsT).set({ audioUrl: null })
        .where(inArray(contentsT.audioUrl, files.map((r) => `/api/uploads/${r.id}`))).run();
    }
    return { files, removedContents };
  }, { behavior: "immediate" });

  let bytesFreed = 0;
  for (const file of result.files) {
    if (await removeUpload(file.storageKey)) bytesFreed += file.fileSize;
  }
  return { files: result.files.length, contents: result.removedContents, bytesFreed };
}

async function removeUpload(storageKey: string): Promise<boolean> {
  try {
    await unlink(path.join(UPLOAD_DIR, path.basename(storageKey)));
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      console.error("Could not remove an import file", error);
    }
    return false;
  }
}
