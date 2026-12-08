"use server";

/* ── Content import (paste/URL) + difficulty assessment ── split from src/app/actions.ts (step-11); the original
 *  module re-exports these unchanged — UI call sites keep working. */

import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { sentences as sentencesT } from "@/db/schema";
import { getCurrentUser } from "@/server/current-user";
import { saveTextMaterial } from "@/server/services/content-selection";
import { contentTokens, splitSentences, tokenizeWords } from "@/lib/text";
import { wordRanksFor } from "@/server/services/dictionary";
import { fetchPublicPage } from "@/lib/url-guard";
import type { CEFR, ContentType } from "@/lib/types";

function extractReadable(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  let body = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
  // rebuild paragraph breaks on sentence boundaries (crude but effective)
  body = body.replace(/(?<=[.!?])\s{2,}/g, "\n\n");
  const title = titleMatch?.[1]?.trim().slice(0, 120) ?? "";
  return { title, text: body };
}

// ── Immersion level (topbar quick switch) ──────────────────────────────────

export async function assessDifficultyAction(text: string): Promise<{
  cefr: string;
  advancedRatio: number;
  avgSentenceLen: number;
  words: number;
}> {
  const trimmed = text.trim();
  const sents = splitSentences(trimmed.replace(/\n+/g, "\n\n"));
  const words = tokenizeWords(trimmed);

  // Rank-based scoring over CONTENT words only (function words drag the mean down).
  const content = contentTokens(trimmed);
  const uniqueLower = [...new Set(content.map((w) => w))];
  const ranks = wordRanksFor(uniqueLower);
  const logs: number[] = [];
  let advanced = 0;
  let counted = 0;
  for (const w of uniqueLower) {
    if (ranks[w] === undefined) continue;
    counted++;
    logs.push(Math.log10(ranks[w]));
    if (ranks[w] > 12000) advanced++;
  }
  const avgLog = logs.length ? logs.reduce((a, b) => a + b, 0) / logs.length : 4;
  const advancedRatio = counted ? Math.round((advanced / counted) * 1000) / 10 : 0;
  const avgSentenceLen = sents.length ? Math.round(words.length / sents.length) : 0;

  let cefr = "B1";
  if (avgLog >= 3.9 || avgSentenceLen >= 24) cefr = "B2";
  if (avgLog >= 4.3 || avgSentenceLen >= 30) cefr = "C1";
  return { cefr, advancedRatio, avgSentenceLen, words: words.length };
}

export async function importContentAction(input: {
  title?: string;
  topic?: string;
  cefr?: string;
  text?: string;
  url?: string;
}): Promise<{ ok: boolean; id?: number; contentType?: ContentType; duplicate?: boolean; error?: string }> {
  const cu = await getCurrentUser();
  if (!cu) return { ok: false, error: "未登录" };

  let body = (input.text ?? "").trim();
  let title = (input.title ?? "").trim();
  let sourceNote = "";

  if (!body && input.url?.trim()) {
    // SSRF-safe fetch: the strong guard (hostname + DNS resolution) validates
    // the URL AND every redirect hop; redirects are followed manually, never
    // by the fetch runtime (which would skip the guard).
    const res = await fetchPublicPage(input.url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; IELTSWorkspace/1.0)" },
    });
    if (!res.ok) return { ok: false, error: `抓取失败：${res.error}` };
    if (res.status !== 200) return { ok: false, error: `抓取失败：HTTP ${res.status}` };
    const parsed = extractReadable(res.text);
    body = parsed.text;
    if (!title) title = parsed.title;
    sourceNote = ` (source: ${new URL(res.url).hostname})`;
  }

  const words = tokenizeWords(body).length;
  if (words < 50) {
    return { ok: false, error: `内容太短（${words} 词）——至少需要 50 词的英文正文` };
  }
  if (!/[a-zA-Z]/.test(body)) {
    return { ok: false, error: "未检测到英文正文，请确认粘贴的是英文文章" };
  }
  if (!title) {
    const firstLine = body.split("\n")[0]?.trim() ?? "Imported article";
    title = firstLine.split(/[.!?]/)[0].slice(0, 80) || "Imported article";
  }

  const cefr = (["A2", "B1", "B2", "C1"].includes(input.cefr ?? "") ? input.cefr : "B2") as CEFR;
  const material = db.transaction((tx) => {
    const result = saveTextMaterial(tx, {
      type: "reading",
      title: (title + sourceNote).slice(0, 180),
      topic: (input.topic ?? "imported").slice(0, 40),
      cefr,
      summaryEn: body.slice(0, 160),
      body,
      minutes: Math.max(2, Math.ceil(words / 180)),
      examProfile: cu.user.examProfile,
    }, "library");
    if (result.created) {
      const sentences = splitSentences(body);
      if (sentences.length) {
        tx.insert(sentencesT).values(sentences.map((text, orderNo) => ({ contentId: result.id, orderNo, text }))).run();
      }
    }
    return result;
  }, { behavior: "immediate" });

  // tolerate direct (non-request) invocation from scripts
  try {
    revalidatePath("/library");
    revalidatePath("/");
  } catch {
    /* outside request context */
  }
  return { ok: true, id: material.id, contentType: material.type, ...(!material.created && { duplicate: true }) };
}

// ── Bank operations ────────────────────────────────────────────────────────
