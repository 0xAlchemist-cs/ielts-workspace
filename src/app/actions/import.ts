"use server";


import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { sentences as sentencesT } from "@/db/schema";
import { getCurrentUser } from "@/server/current-user";
import { saveTextMaterial } from "@/server/services/content-selection";
import { contentTokens, splitSentences, tokenizeWords } from "@/lib/text";
import { wordRanksFor } from "@/server/services/dictionary";
import type { CEFR, ContentType } from "@/lib/types";


export async function assessDifficultyAction(text: string): Promise<{
  cefr: string;
  advancedRatio: number;
  avgSentenceLen: number;
  words: number;
}> {
  const trimmed = text.trim();
  const sents = splitSentences(trimmed.replace(/\n+/g, "\n\n"));
  const words = tokenizeWords(trimmed);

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
}): Promise<{ ok: boolean; id?: number; contentType?: ContentType; duplicate?: boolean; error?: string }> {
  const cu = await getCurrentUser();
  if (!cu) return { ok: false, error: "未登录" };

  const body = (input.text ?? "").trim();
  let title = (input.title ?? "").trim();
  if (!body) return { ok: false, error: "没有可导入的英文正文，请粘贴正文或上传文件" };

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
      title: title.slice(0, 180),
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

  try {
    revalidatePath("/library");
    revalidatePath("/");
  } catch {
    /* outside request context */
  }
  return { ok: true, id: material.id, contentType: material.type, ...(!material.created && { duplicate: true }) };
}
