import React, { useEffect, useState } from "react";
import { Check, Copy, FolderOpen, X } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { FilePreview } from "./FilePreview";

interface Props {
  filePath: string;
  onClose: () => void;
  notify: (msg: string) => void;
}

export const FileEditorModal: React.FC<Props> = ({ filePath, onClose }) => {
  const [dirty, setDirty] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const requestClose = () => {
    if (dirty && !window.confirm(`Discard unsaved changes to ${fileName}?`)) {
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dirty, fileName]);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px] sm:p-6"
      onClick={requestClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`View ${fileName}`}
        className="flex h-[84vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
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
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(filePath).catch(() => {});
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
                const dir = filePath.replace(/[\\/][^\\/]+$/, "");
                invoke("open_target", { target: dir, kind: "explorer" }).catch(() => {});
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
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <FilePreview filePath={filePath} onDirtyChange={setDirty} />
        </div>
      </div>
    </div>
  );
};
