"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Trash2 } from "lucide-react";
import { Modal } from "@/components/motion";
import { T } from "@/components/i18n";
import { btn, RequestFeedback } from "@/components/ui";
import { plural } from "@/lib/plural";
import { deleteImportsAction } from "./import-actions";

/* ── Your imports — the management side of the corpus center ────────────────
 * One quiet health line, three status chips, an honest list (state + reason +
 * open), and the two deliberate destructive/bulk actions. Parser internals,
 * hashes and queue metrics never appear. */

export interface ImportRow {
  id: number;
  fileName: string;
  folder: string | null;
  format: string;
  resourceType: string;
  status: "ready" | "duplicate" | "needs_attention" | "needs_transcription" | "failed";
  error: string | null;
  contentId: number | null;
  contentType: "reading" | "listening" | null;
  fileSize: number;
  createdAt: number;
}

export function ImportsManager({
  rows,
  summary,
}: {
  rows: ImportRow[];
  summary: { total: number; ready: number; needsAttention: number };
}) {
  const [filter, setFilter] = useState<"all" | "ready" | "attention">("all");
  const [confirming, setConfirming] = useState<number | "all" | null>(null);
  const [pending, start] = useTransition();
  const [deleteFailed, setDeleteFailed] = useState(false);
  const close = () => { setConfirming(null); setDeleteFailed(false); };
  const router = useRouter();
  const selectedFile = typeof confirming === "number" ? rows.find((row) => row.id === confirming) : null;

  const visible = rows.filter((r) =>
    filter === "all" ? true : filter === "ready" ? r.status === "ready" || r.status === "duplicate" : r.status !== "ready" && r.status !== "duplicate",
  );

  // status → human words; the snake_case never reaches the learner
  const statusHuman: Record<ImportRow["status"], string> = {
    ready: "Ready to learn",
    duplicate: "Already in your library",
    needs_attention: "Needs attention",
    needs_transcription: "Ready to listen",
    failed: "Couldn't import",
  };

  const doDelete = () => {
    start(async () => {
      setDeleteFailed(false);
      try {
        const result = await deleteImportsAction(typeof confirming === "number" ? confirming : undefined);
        if (!result.ok) {
          setDeleteFailed(true);
          return;
        }
      } catch {
        setDeleteFailed(true);
        return;
      }
      close();
      router.refresh();
      requestAnimationFrame(() => document.getElementById("file-import-trigger")?.focus());
    });
  };

  if (rows.length === 0) return null;

  return (
    <div className="rounded-2xl bg-surface p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13px] text-ink-2">
          <T
            en={`${plural(summary.total, "file")} · ${summary.ready} ready · ${summary.needsAttention} need attention`}
            zh={`共 ${summary.total} 个文件 · ${summary.ready} 份可学 · ${summary.needsAttention} 份需注意`}
          />
        </p>
        <div className="flex items-center gap-1">
          {(["all", "ready", "attention"] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`press rounded-full px-2.5 py-1 text-[11.5px] font-medium transition-colors duration-150 ${
                filter === f ? "bg-accent text-on-accent" : "bg-surface-2 text-ink-2 hover:text-ink"
              }`}
            >
              {f === "all" ? <T en="All" zh="全部" /> : f === "ready" ? <T en="Ready" zh="可学" /> : <T en="Needs attention" zh="需注意" />}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-3 max-h-[320px] space-y-1.5 overflow-y-auto">
        {visible.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-2 px-3.5 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12.5px] font-medium text-ink">
                {r.folder ? <span className="text-ink-3">{r.folder}/</span> : null}
                {r.fileName}
              </span>
              {r.status === "ready" || r.status === "duplicate" ? (
                <span className="text-[11px] text-ink-3">
                  {r.format.toUpperCase()}
                  {r.status === "duplicate" ? <T en=" · already in your library" zh=" · 已在库中" /> : null}
                </span>
              ) : (
                <span className="flex items-center gap-1 text-[11px] leading-relaxed text-ink-3">
                  {r.status === "needs_transcription" || r.status === "needs_attention" ? (
                    <AlertTriangle size={11} strokeWidth={2} className="shrink-0 text-warn-text" />
                  ) : null}
                  {r.error ?? statusHuman[r.status]}
                </span>
              )}
            </span>
            {r.contentId !== null && r.contentType !== null && (
              <>
                {(r.status === "ready" || r.status === "duplicate") && <Check size={13} strokeWidth={2.4} className="shrink-0 text-ok-text" />}
                <button
                  type="button"
                  onClick={() => router.push(r.contentType === "listening" ? `/listen/${r.contentId}` : `/read/${r.contentId}`)}
                  className="press text-[12px] font-medium text-accent-text hover:underline"
                >
                  <T en="Open" zh="打开" />
                </button>
              </>
            )}
            <button type="button" onClick={() => setConfirming(r.id)} className={`${btn.ghost} text-err-text`}
              aria-label={`Remove ${r.fileName} / 移除 ${r.fileName}`}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button type="button" onClick={() => setConfirming("all")} className={`${btn.ghost} h-9 px-3.5 text-[12.5px] text-err-text`}>
          <Trash2 size={13} strokeWidth={2} className="mr-1.5" />
          <T en="Remove all uploaded files" zh="移除全部上传文件" />
        </button>
        <span className="text-[11.5px] text-ink-3">
          <T en="Shared materials and learning history are kept." zh="共享材料和学习历史会保留。" />
        </span>
      </div>

      <Modal open={confirming !== null} onClose={close} closeLocked={pending}
        role="alertdialog" aria-labelledby="remove-upload-title" aria-describedby="remove-upload-description"
        className="enter m-auto w-[calc(100%-2rem)] max-w-sm rounded-modal bg-surface p-6 shadow-pop">
        <h4 id="remove-upload-title" className="text-[16px] font-semibold text-ink">
          {confirming === "all" ? <T en="Remove all uploaded files?" zh="移除全部上传文件？" />
          : <T en="Remove this uploaded file?" zh="移除这个上传文件？" />}
        </h4>
        {selectedFile && <p className="mt-2 break-words text-[13px] font-medium text-ink">{selectedFile.fileName}</p>}
        <p id="remove-upload-description" className="mt-2 text-[13px] leading-relaxed text-ink-2">
          <T
            en="This deletes the selected files from storage. Shared materials and learning history are kept. Removed recordings can no longer play."
            zh="所选文件会从存储中移除。共享材料和学习历史会保留；移除的录音将无法播放。"
          />
        </p>
        {deleteFailed && <RequestFeedback error message={{ en: "Could not remove the upload. Try again.", zh: "无法移除上传文件，请重试。" }} />}
        <div className="mt-5 flex justify-end gap-2.5">
          <button data-initial-focus type="button" onClick={close} disabled={pending} className={btn.secondary}>
            <T en="Cancel" zh="取消" />
          </button>
          <button
            type="button"
            onClick={doDelete}
            disabled={pending}
            className={btn.dangerConfirm}
          >
            <T en={pending ? "Removing…" : "Remove"} zh={pending ? "移除中…" : "移除"} />
          </button>
        </div>
      </Modal>
    </div>
  );
}
