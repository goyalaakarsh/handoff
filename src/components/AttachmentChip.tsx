import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileCode2, FileSpreadsheet, FileText, Paperclip, X } from "lucide-react";

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg"]);

export function isImagePath(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTS.has(ext);
}

function fileIcon(path: string) {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["ts", "tsx", "js", "jsx", "rs", "py", "go", "java", "c", "cpp", "css", "html", "json", "toml", "yaml", "yml", "sql", "sh", "ps1", "xml"].includes(ext)) {
    return FileCode2;
  }
  if (["csv", "tsv", "xlsx", "xls"].includes(ext)) return FileSpreadsheet;
  if (["pdf", "md", "txt", "doc", "docx", "log"].includes(ext)) return FileText;
  return Paperclip;
}

const dataUrlCache = new Map<string, string>();

interface Props {
  path: string;
  onRemove?: () => void;
  compact?: boolean;
}

export const AttachmentChip: React.FC<Props> = ({ path, onRemove, compact = false }) => {
  const isImg = isImagePath(path);
  const name = path.split(/[\\/]/).pop() || path;
  const [src, setSrc] = useState<string | null>(() => (isImg ? dataUrlCache.get(path) ?? null : null));
  const [lightbox, setLightbox] = useState(false);

  useEffect(() => {
    if (!isImg || src) return;
    let cancelled = false;
    invoke<string>("read_image_data_url", { path })
      .then((url) => {
        dataUrlCache.set(path, url);
        if (!cancelled) setSrc(url);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isImg, path, src]);

  if (isImg) {
    return (
      <>
        <div className="group relative inline-flex overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950">
          {src ? (
            <button
              type="button"
              onClick={() => setLightbox(true)}
              className="block focus:outline-none"
              title={`Preview ${name}`}
            >
              <img
                src={src}
                alt={name}
                className={`${
                  compact ? "h-12 w-12" : "h-11 w-11"
                } object-cover transition group-hover:opacity-90`}
              />
            </button>
          ) : (
            <div
              className={`flex ${
                compact ? "h-12 w-20" : "h-11 w-20"
              } items-center justify-center px-1.5 font-mono text-[9px] text-zinc-500`}
            >
              <span className="truncate">{name}</span>
            </div>
          )}
          {onRemove && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
              className="absolute right-0.5 top-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-black/80 text-zinc-200 ring-1 ring-white/15 transition hover:bg-rose-500 hover:text-white"
              title="Remove attachment"
            >
              <X size={8} />
            </button>
          )}
        </div>

        {lightbox && src && (
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
            onClick={() => setLightbox(false)}
          >
            <img
              src={src}
              alt={name}
              className="max-h-[88vh] max-w-[90vw] rounded-xl border border-zinc-700 object-contain shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        )}
      </>
    );
  }

  const Icon = fileIcon(path);
  return (
    <span
      className="inline-flex h-11 max-w-[200px] shrink-0 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 font-mono text-[10px] text-zinc-300"
      title={path}
    >
      <Icon size={11} className="shrink-0 text-accent-400/90" />
      <span className="truncate">{name}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="shrink-0 text-zinc-500 hover:text-rose-400"
          title="Remove attachment"
        >
          <X size={10} />
        </button>
      )}
    </span>
  );
};
