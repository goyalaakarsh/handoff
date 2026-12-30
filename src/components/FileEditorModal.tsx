import React, { useEffect, useState } from "react";
import { Check, Copy, FolderOpen, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { copyText } from "../clipboard";
import { FilePreview } from "./FilePreview";

interface Props {
  filePath: string;
  cwd?: string;
  onSaved?: () => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

export const FileEditorModal: React.FC<Props> = ({ filePath, cwd, onSaved, onClose }) => {
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const requestClose = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (confirmDiscard) setConfirmDiscard(false);
        else requestClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, confirmDiscard, fileName]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px] sm:p-6"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`View ${fileName}`}
        className="flex h-[84%] max-h-[calc(100%-24px)] w-full max-w-[min(896px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-semibold text-zinc-100">
              {fileName}
            </span>
            {dirty && <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />}
            <span className="hidden truncate font-mono text-[10.5px] text-zinc-500 sm:inline">
              {filePath}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {confirmDiscard ? (
              <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px]">
                <span className="text-amber-200">Discard changes?</span>
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded bg-rose-600 px-2 py-0.5 font-medium text-white hover:bg-rose-500"
                >
                  Discard
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    copyText(filePath);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  }}
                  className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label="Copy path"
                  title={copied ? "Copied!" : "Copy path"}
                >
                  {copied ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    invoke("open_target", { target: filePath, kind: "reveal" }).catch(() => {});
                  }}
                  className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label="Reveal in Explorer"
                >
                  <FolderOpen size={13} />
                </button>
                <button
                  type="button"
                  onClick={requestClose}
                  className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label="Close"
                >
                  <X size={14} />
                </button>
              </>
            )}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <FilePreview filePath={filePath} cwd={cwd} onSaved={onSaved} onDirtyChange={setDirty} />
        </div>
      </div>
    </div>
  );
};
