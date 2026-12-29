import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, FolderOpen, Loader2, Save, X } from "lucide-react";

interface Props {
  filePath: string;
  onClose: () => void;
  notify: (msg: string) => void;
}

export const FileEditorModal: React.FC<Props> = ({ filePath, onClose, notify }) => {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgSrc, setImgSrc] = useState<string | null>(null);

  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const isImage = /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(fileName);
  const dirty = !isImage && content !== savedContent;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setImgSrc(null);
    if (isImage) {
      invoke<string>("read_image_data_url", { path: filePath })
        .then((url) => {
          if (!cancelled) setImgSrc(url);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    invoke<string>("read_file_text", { path: filePath })
      .then((txt) => {
        if (cancelled) return;
        setContent(txt);
        setSavedContent(txt);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [filePath, isImage]);

  const handleSave = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await invoke("write_file_text", { path: filePath, content });
      setSavedContent(content);
      notify(`Saved ${fileName}`);
    } catch (e) {
      notify(String(e));
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty && !window.confirm(`Discard unsaved changes to ${fileName}?`)) {
      return;
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        requestClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [content, savedContent, dirty, saving, fileName]);

  const lineCount = content ? content.split("\n").length : 1;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-6 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/70 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-mono text-xs font-semibold text-zinc-100">
              {fileName}
            </span>
            {dirty && (
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                title="Unsaved changes"
              />
            )}
            <span className="hidden truncate font-mono text-[10.5px] text-zinc-500 sm:inline">
              {filePath}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(filePath);
                notify("Copied file path");
              }}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Copy path"
            >
              <Copy size={13} />
            </button>
            <button
              type="button"
              onClick={() => {
                const dir = filePath.replace(/[\\/][^\\/]+$/, "");
                invoke("open_target", { target: dir, kind: "explorer" }).catch(() => {});
              }}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Reveal folder in Explorer"
            >
              <FolderOpen size={13} />
            </button>
            <button
              type="button"
              disabled={!dirty || saving || Boolean(error)}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-[11px] font-medium text-white transition hover:bg-accent-500 disabled:opacity-40"
              title="Save (Ctrl+S)"
            >
              {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
              Save
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              aria-label="Close editor"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 size={14} className="animate-spin text-accent-400" /> Loading file…
            </div>
          ) : error ? (
            <div className="p-6 text-xs text-rose-300">{error}</div>
          ) : isImage && imgSrc ? (
            <div className="flex h-full items-center justify-center overflow-auto bg-zinc-950 p-6">
              <img
                src={imgSrc}
                alt={fileName}
                className="max-h-full max-w-full rounded-xl border border-zinc-800 object-contain shadow-2xl"
              />
            </div>
          ) : (
            <div className="flex h-full overflow-auto bg-zinc-950 font-mono text-[11.5px] leading-[1.6]">
              <div className="select-none border-r border-zinc-800/80 bg-zinc-900/30 px-3 py-3 text-right text-zinc-600">
                {Array.from({ length: lineCount }, (_, idx) => (
                  <div key={idx}>{idx + 1}</div>
                ))}
              </div>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                spellCheck={false}
                className="min-h-full w-full flex-1 resize-none bg-transparent p-3 text-zinc-200 outline-none"
              />
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-zinc-800 bg-zinc-900/50 px-4 py-1.5 font-mono text-[10px] text-zinc-500">
          <span>
            {lineCount.toLocaleString()} lines · {content.length.toLocaleString()} chars
          </span>
          <span>Ctrl+S to save · Esc to close</span>
        </div>
      </div>
    </div>
  );
};
