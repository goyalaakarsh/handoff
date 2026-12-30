import React, { useEffect, useState } from "react";
import {
  FileDiff,
  FolderTree,
  GitCommitHorizontal,
  Link2,
  MessageSquare,
  X,
} from "lucide-react";
import type { ContextChip } from "../types";
import { formatBytesCompact, formatTokensCompact } from "../utils/promptTemplates";

function chipIcon(kind: ContextChip["kind"]) {
  switch (kind) {
    case "diff":
      return FileDiff;
    case "git":
      return GitCommitHorizontal;
    case "folder":
      return FolderTree;
    case "url":
      return Link2;
    case "session":
      return MessageSquare;
  }
}

interface Props {
  chip: ContextChip;
  onRemove?: () => void;
  compact?: boolean;
}

export const ContextChipBadge: React.FC<Props> = ({ chip, onRemove, compact = false }) => {
  const Icon = chipIcon(chip.kind);
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    if (!previewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setPreviewOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewOpen]);

  const tok = formatTokensCompact(chip.estTokens);
  const size = formatBytesCompact(chip.bytes);

  return (
    <>
      <span
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900/90 font-mono text-[10.5px] text-zinc-200 ${
          compact ? "h-6 max-w-[190px] px-2" : "h-11 max-w-[260px] px-2.5"
        }`}
        title={chip.source ? `${chip.label} — ${chip.source}` : chip.label}
      >
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          className="inline-flex min-w-0 items-center gap-1.5 text-left hover:text-white"
        >
          <Icon size={compact ? 11 : 12} className="shrink-0 text-accent-400" />
          <span className="truncate">{chip.label}</span>
          {!compact && tok && (
            <span className="shrink-0 text-[9.5px] text-zinc-500">
              {tok}
            </span>
          )}
        </button>
        {onRemove && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="shrink-0 text-zinc-500 hover:text-rose-400"
            title="Remove context"
            aria-label="Remove context"
          >
            <X size={10} />
          </button>
        )}
      </span>

      {previewOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Context preview: ${chip.label}`}
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/75 p-5 backdrop-blur-sm"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPreviewOpen(false);
          }}
        >
          <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#141416] shadow-2xl">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <Icon size={14} className="shrink-0 text-accent-400" />
                <span className="truncate text-[13px] font-semibold text-zinc-100">
                  {chip.label}
                </span>
                <span className="shrink-0 rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  {size}
                  {tok ? ` · ${tok}` : ""}
                  {chip.truncated ? " · truncated" : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                aria-label="Close preview"
              >
                <X size={14} />
              </button>
            </div>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-300">
              {chip.content}
            </pre>
          </div>
        </div>
      )}
    </>
  );
};
