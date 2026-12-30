import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  File as FileIcon,
  FolderOpen,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  WrapText,
} from "lucide-react";
import { copyText } from "../clipboard";
import { MarkdownView } from "./MarkdownView";
import { ImageViewer } from "./viewers/ImageViewer";
import { FontViewer } from "./viewers/FontViewer";
import { MediaViewer } from "./viewers/MediaViewer";
import { langFromPath } from "./viewers/syntax";

const PdfViewer = lazy(() => import("./viewers/PdfViewer").then((m) => ({ default: m.PdfViewer })));
const OfficeViewer = lazy(() => import("./viewers/OfficeViewer").then((m) => ({ default: m.OfficeViewer })));
const CodeEditor = lazy(() => import("./viewers/CodeEditor").then((m) => ({ default: m.CodeEditor })));

export type FileKind =
  | "image"
  | "font"
  | "pdf"
  | "audio"
  | "video"
  | "markdown"
  | "office"
  | "binary"
  | "code";

export function detectFileKind(filePath: string): FileKind {
  const ext = (filePath.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"].includes(ext)) return "image";
  if (["ttf", "otf", "woff", "woff2"].includes(ext)) return "font";
  if (ext === "pdf") return "pdf";
  if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "audio";
  if (["mp4", "webm"].includes(ext)) return "video";
  if (["md", "mdx", "markdown"].includes(ext)) return "markdown";
  if (["ppt", "pptx", "doc", "docx", "xls", "xlsx", "csv", "odt", "odp", "ods"].includes(ext))
    return "office";
  if (["zip", "7z", "rar", "tar", "gz", "exe", "dll", "pdb", "sqlite", "db", "bin", "wasm"].includes(ext))
    return "binary";
  return "code";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function mimeForMedia(ext: string): string {
  const map: Record<string, string> = {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    webm: "video/webm",
  };
  return map[ext.toLowerCase()] || "application/octet-stream";
}

interface FileInspectResult {
  content: string;
  size: number;
  mtime_ms: number;
  encoding: string;
  eol: string;
  is_binary: boolean;
  truncated: boolean;
  hex_preview: string;
}

interface Props {
  filePath: string;
  cwd?: string;
  jumpToLine?: number | null;
  gitStatus?: string | null;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenFile?: (path: string, line?: number) => void;
}

const normalizeEol = (s: string) => s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

export const FilePreview: React.FC<Props> = ({
  filePath,
  cwd,
  jumpToLine = null,
  gitStatus = null,
  onSaved,
  onDirtyChange,
  onOpenFile,
}) => {
  const kind = useMemo(() => detectFileKind(filePath), [filePath]);
  const lang = useMemo(() => langFromPath(filePath), [filePath]);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const ext = (fileName.split(".").pop() || "").toUpperCase();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [base64Data, setBase64Data] = useState<string | null>(null);
  const [svgSource, setSvgSource] = useState<string | null>(null);
  const [inspectMeta, setInspectMeta] = useState<Omit<FileInspectResult, "content"> | null>(null);
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [headContent, setHeadContent] = useState<string | null>(null);
  const [mode, setMode] = useState<"preview" | "edit">(kind === "markdown" ? "preview" : "edit");
  const [wrap, setWrap] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [externalChanged, setExternalChanged] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const dirty =
    (kind === "code" || kind === "markdown") &&
    !inspectMeta?.is_binary &&
    !inspectMeta?.truncated &&
    normalizeEol(text) !== normalizeEol(savedText);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const relPath = useMemo(() => {
    if (!cwd) return null;
    const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const normFile = filePath.replace(/\\/g, "/");
    if (normFile.toLowerCase().startsWith(normCwd + "/")) {
      return normFile.slice(normCwd.length + 1);
    }
    return null;
  }, [cwd, filePath]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDataUrl(null);
    setBase64Data(null);
    setSvgSource(null);
    setInspectMeta(null);
    setText("");
    setSavedText("");
    setHeadContent(null);
    setExternalChanged(false);
    setMode(kind === "markdown" ? "preview" : "edit");

    const done = () => {
      if (!cancelled) setLoading(false);
    };

    if (kind === "pdf" || kind === "office" || kind === "audio" || kind === "video") {
      const legacy = ["doc", "ppt", "odt", "odp", "ods"].includes(ext.toLowerCase());
      if (kind === "office" && legacy) {
        done();
        return;
      }
      invoke<string>("read_file_bytes_base64", { path: filePath })
        .then((b64) => {
          if (!cancelled) setBase64Data(b64);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        })
        .finally(done);
      return () => {
        cancelled = true;
      };
    }

    if (kind === "image" || kind === "font") {
      invoke<string>("read_file_data_url", { path: filePath })
        .then((url) => {
          if (!cancelled) setDataUrl(url);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        })
        .finally(done);
      if (kind === "image" && ext === "SVG") {
        invoke<string>("read_file_text", { path: filePath })
          .then((src) => {
            if (!cancelled) setSvgSource(src);
          })
          .catch(() => {});
      }
      return () => {
        cancelled = true;
      };
    }

    invoke<FileInspectResult>("inspect_file_text", { path: filePath, maxBytes: null })
      .then((res) => {
        if (cancelled) return;
        setInspectMeta({
          size: res.size,
          mtime_ms: res.mtime_ms,
          encoding: res.encoding,
          eol: res.eol,
          is_binary: res.is_binary,
          truncated: res.truncated,
          hex_preview: res.hex_preview,
        });
        setText(res.content);
        setSavedText(res.content);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      })
      .finally(done);

    if (cwd && relPath && (kind === "code" || kind === "markdown")) {
      invoke<string | null>("git_file_head_content", { cwd, filePath: relPath })
        .then((hc) => {
          if (!cancelled) setHeadContent(hc);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [filePath, kind, ext, cwd, relPath, reloadTick]);

  // Detect external modifications on window focus
  useEffect(() => {
    if (!inspectMeta || (kind !== "code" && kind !== "markdown")) return;
    const onFocus = () => {
      invoke<number>("get_file_mtime_ms", { path: filePath })
        .then((mtime) => {
          if (mtime > inspectMeta.mtime_ms + 500) {
            if (!dirty) {
              setReloadTick((t) => t + 1);
            } else {
              setExternalChanged(true);
            }
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [filePath, inspectMeta, kind, dirty]);

  const handleSave = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await invoke("write_file_text", { path: filePath, content: text });
      setSavedText(text);
      setExternalChanged(false);
      const newMtime = await invoke<number>("get_file_mtime_ms", { path: filePath }).catch(() => Date.now());
      setInspectMeta((m) => (m ? { ...m, mtime_ms: newMtime } : m));
      onSaved?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const openExternal = () => {
    invoke("open_target", { target: filePath, kind: "default" }).catch(() => {
      invoke("open_target", { target: filePath, kind: "reveal" }).catch(() => {});
    });
  };

  const revealFolder = () => {
    invoke("open_target", { target: filePath, kind: "reveal" }).catch(() => {});
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 size={14} className="animate-spin text-accent-400" /> Loading preview…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="max-w-sm rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={openExternal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-500"
          >
            <ExternalLink size={12} /> Open in Default App
          </button>
          <button
            type="button"
            onClick={revealFolder}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800"
          >
            <FolderOpen size={12} /> Reveal in Explorer
          </button>
        </div>
      </div>
    );
  }

  if (kind === "image" && dataUrl) {
    return <ImageViewer dataUrl={dataUrl} fileName={fileName} svgSource={svgSource} />;
  }

  if (kind === "font" && dataUrl) {
    return <FontViewer dataUrl={dataUrl} fileName={fileName} />;
  }

  if (kind === "pdf" && base64Data) {
    return (
      <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-zinc-400">Loading PDF viewer…</div>}>
        <PdfViewer base64={base64Data} fileName={fileName} onOpenExternal={openExternal} />
      </Suspense>
    );
  }

  if (kind === "office") {
    return (
      <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-zinc-400">Loading document viewer…</div>}>
        <OfficeViewer
          base64={base64Data || ""}
          fileName={fileName}
          onOpenExternal={openExternal}
          onReveal={revealFolder}
        />
      </Suspense>
    );
  }

  if ((kind === "audio" || kind === "video") && base64Data) {
    return (
      <MediaViewer
        kind={kind}
        base64={base64Data}
        mime={mimeForMedia(ext)}
        fileName={fileName}
      />
    );
  }

  // Binary / Hex preview fallback
  if (kind === "binary" || inspectMeta?.is_binary) {
    return (
      <div className="flex h-full flex-col bg-zinc-950">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2 text-[11px]">
          <div className="flex items-center gap-2 text-zinc-300">
            <FileIcon size={13} className="text-zinc-400" />
            <span className="font-semibold">{fileName}</span>
            <span className="font-mono text-[10px] text-zinc-500">
              Binary{inspectMeta ? ` · ${formatBytes(inspectMeta.size)}` : ""}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={openExternal}
              className="inline-flex items-center gap-1 rounded bg-accent-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-accent-500"
            >
              <ExternalLink size={11} /> Open
            </button>
            <button
              type="button"
              onClick={revealFolder}
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              <FolderOpen size={11} /> Reveal
            </button>
          </div>
        </div>
        {inspectMeta?.hex_preview ? (
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <div className="mb-2 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
              Hex preview (first 4 KB)
            </div>
            <pre className="font-mono text-[11px] leading-[1.6] text-zinc-300">
              {inspectMeta.hex_preview}
            </pre>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-xs text-zinc-500">
            Binary file cannot be rendered inline.
          </div>
        )}
      </div>
    );
  }

  // Code & Markdown views powered by CodeMirror 6
  return (
    <div className="@container flex h-full flex-col bg-zinc-950">
      <div className="flex shrink-0 flex-nowrap items-center justify-between gap-1.5 overflow-x-auto border-b border-zinc-800 bg-zinc-900/50 px-2 py-1 text-[11px]">
        <div className="flex shrink-0 items-center gap-0.5 rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          {kind === "markdown" && (
            <button
              type="button"
              onClick={() => setMode("preview")}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-medium transition ${
                mode === "preview" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Eye size={11} /> Preview
            </button>
          )}
          <button
            type="button"
            onClick={() => setMode("edit")}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 font-medium transition ${
              mode === "edit" || kind !== "markdown"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {inspectMeta?.truncated ? <Code2 size={11} /> : <Pencil size={11} />}
            {inspectMeta?.truncated ? "Read-only" : "Edit"}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            className={`rounded p-1 transition ${
              wrap ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
            title="Toggle word wrap"
          >
            <WrapText size={12} />
          </button>
          <button
            type="button"
            onClick={() => {
              copyText(text);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title={copied ? "Copied" : "Copy file contents"}
          >
            {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
            <span className="hidden @[340px]:inline">{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            onClick={openExternal}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Open in default app"
          >
            <ExternalLink size={12} />
          </button>
          {dirty && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="ml-0.5 inline-flex items-center gap-1 whitespace-nowrap rounded bg-accent-600 px-2 py-0.5 font-medium text-white hover:bg-accent-500 disabled:opacity-50"
            >
              {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
              Save
            </button>
          )}
        </div>
      </div>

      {externalChanged && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle size={12} /> Modified on disk by an external process or agent.
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 font-medium hover:bg-amber-500/30"
            >
              <RefreshCw size={10} /> Reload
            </button>
            <button
              type="button"
              onClick={() => setExternalChanged(false)}
              className="rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              Keep Mine
            </button>
          </div>
        </div>
      )}

      {inspectMeta?.truncated && (
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/70 px-3 py-1 text-[10.5px] text-amber-300">
          <span>
            Large file ({formatBytes(inspectMeta.size)}) — showing first 2 MB read-only.
          </span>
          <button
            type="button"
            onClick={openExternal}
            className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-200 hover:bg-zinc-700"
          >
            Open externally
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden">
        {kind === "markdown" && mode === "preview" ? (
          <div className="h-full overflow-y-auto p-5">
            <MarkdownView text={text} onOpenFile={onOpenFile} />
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
                <Loader2 size={14} className="animate-spin text-accent-400" /> Loading editor…
              </div>
            }
          >
            <CodeEditor
              value={text}
              lang={lang}
              readOnly={Boolean(inspectMeta?.truncated)}
              wrap={wrap}
              headContent={headContent}
              markAllAdded={gitStatus === "A" || gitStatus === "??" || gitStatus === "UNTRACKED"}
              jumpToLine={jumpToLine}
              onChange={(val) => setText(val)}
              onCursorChange={setCursor}
              onSave={handleSave}
            />
          </Suspense>
        )}
      </div>

      <div className="flex shrink-0 flex-nowrap items-center justify-between gap-2 overflow-hidden whitespace-nowrap border-t border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1 font-mono text-[10px] text-zinc-500">
        <div className="flex shrink-0 items-center gap-2">
          <span>
            {cursor.line}:{cursor.col}
          </span>
          <span className="uppercase text-zinc-400">{lang}</span>
          {dirty && <span className="text-amber-400">● Mod</span>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {inspectMeta && (
            <>
              <span className="hidden @[300px]:inline">{inspectMeta.encoding}</span>
              <span>{inspectMeta.eol}</span>
              <span>{formatBytes(inspectMeta.size)}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
