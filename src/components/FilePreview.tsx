import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  Eye,
  File as FileIcon,
  FolderOpen,
  Loader2,
  Pencil,
  Save,
} from "lucide-react";
import { copyText } from "../clipboard";
import { MarkdownView } from "./MarkdownView";

export type FileKind = "image" | "font" | "pdf" | "audio" | "video" | "markdown" | "office" | "binary" | "code";

export function detectFileKind(filePath: string): FileKind {
  const ext = (filePath.split(".").pop() || "").toLowerCase();
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"].includes(ext)) return "image";
  if (["ttf", "otf", "woff", "woff2"].includes(ext)) return "font";
  if (ext === "pdf") return "pdf";
  if (["mp3", "wav", "ogg", "m4a"].includes(ext)) return "audio";
  if (["mp4", "webm"].includes(ext)) return "video";
  if (["md", "mdx", "markdown"].includes(ext)) return "markdown";
  if (["ppt", "pptx", "doc", "docx", "xls", "xlsx", "odt", "odp", "ods"].includes(ext)) return "office";
  if (["zip", "7z", "rar", "tar", "gz", "exe", "dll", "pdb", "sqlite", "db", "bin", "wasm"].includes(ext)) return "binary";
  return "code";
}

function langFromPath(filePath: string): string {
  const ext = (filePath.split(".").pop() || "").toLowerCase();
  const map: Record<string, string> = {
    ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", mjs: "js", cjs: "js",
    rs: "rust", py: "python", go: "go", java: "java", kt: "kotlin",
    c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp",
    json: "json", toml: "toml", yaml: "yaml", yml: "yaml", xml: "xml",
    html: "html", css: "css", scss: "scss", sql: "sql",
    sh: "bash", bash: "bash", ps1: "powershell", bat: "bat", cmd: "bat",
    txt: "text", log: "text", env: "ini", ini: "ini", cfg: "ini",
  };
  return map[ext] || ext || "text";
}

function isHashCommentLang(lang: string): boolean {
  return ["python", "bash", "powershell", "yaml", "toml", "ini", "ruby", "r"].includes(lang);
}

const KW_RE =
  /\b(const|let|var|function|return|if|else|for|while|match|switch|case|break|continue|async|await|try|catch|finally|throw|new|class|interface|type|enum|struct|impl|fn|pub|mod|use|from|import|export|default|true|false|null|undefined|None|Some|Ok|Err|def|elif|pass|with|as|in|of|self|this|mut|ref|where|trait|pub|crate|super|static|readonly|extends|implements|void|string|number|boolean|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|CREATE|TABLE)\b/;

function highlightCodeLine(line: string, lang: string, lineIdx: number): React.ReactNode[] {
  const re = isHashCommentLang(lang)
    ? /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const out: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const tok = m[0];
    let cls = "";
    if (tok.startsWith("//") || tok.startsWith("/*") || tok.startsWith("#")) {
      cls = "text-zinc-500 italic";
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      cls = "text-emerald-300";
    } else if (/^\d/.test(tok)) {
      cls = "text-amber-300";
    } else if (KW_RE.test(tok)) {
      cls = "text-sky-300 font-medium";
    }
    out.push(cls ? <span key={`${lineIdx}-${idx++}`} className={cls}>{tok}</span> : tok);
    last = re.lastIndex;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

interface Props {
  filePath: string;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export const FilePreview: React.FC<Props> = ({ filePath, onSaved, onDirtyChange }) => {
  const kind = useMemo(() => detectFileKind(filePath), [filePath]);
  const lang = useMemo(() => langFromPath(filePath), [filePath]);
  const fileName = filePath.split(/[\\/]/).pop() || filePath;
  const ext = (fileName.split(".").pop() || "").toUpperCase();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [mode, setMode] = useState<"preview" | "edit">(kind === "markdown" ? "preview" : "preview");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fontFamily, setFontFamily] = useState<string | null>(null);
  const [fontSample, setFontSample] = useState("The quick brown fox jumps over the lazy dog 0123456789");
  const [showAllLines, setShowAllLines] = useState(false);
  const gutterRef = useRef<HTMLDivElement>(null);

  const lines = useMemo(() => text.split("\n"), [text]);
  const PREVIEW_LINE_CAP = 400;
  const visibleLines = useMemo(
    () => (showAllLines || lines.length <= PREVIEW_LINE_CAP ? lines : lines.slice(0, PREVIEW_LINE_CAP)),
    [lines, showAllLines]
  );
  const highlightedLines = useMemo(() => {
    if (kind !== "code" || mode !== "preview") return null;
    return visibleLines.map((ln, idx) => (
      <div key={idx} className="flex hover:bg-zinc-900/45">
        <span className="mr-4 w-9 shrink-0 select-none text-right text-zinc-600">
          {idx + 1}
        </span>
        <span className="min-w-0 flex-1 whitespace-pre">{highlightCodeLine(ln, lang, idx)}</span>
      </div>
    ));
  }, [visibleLines, kind, mode, lang]);

  const dirty = (kind === "code" || kind === "markdown") && text !== savedText;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDataUrl(null);
    setText("");
    setSavedText("");
    setFontFamily(null);
    setMode("preview");
    setShowAllLines(false);

    if (kind === "office" || kind === "binary") {
      setLoading(false);
      return;
    }

    if (kind === "image" || kind === "font" || kind === "pdf" || kind === "audio" || kind === "video") {
      invoke<string>("read_file_data_url", { path: filePath })
        .then(async (url) => {
          if (cancelled) return;
          setDataUrl(url);
          if (kind === "font") {
            const fam = `ho-preview-${Date.now()}`;
            try {
              const face = new FontFace(fam, `url(${url})`);
              await face.load();
              if (!cancelled) {
                document.fonts.add(face);
                setFontFamily(fam);
              }
            } catch (fe) {
              if (!cancelled) setError(`Failed to parse font: ${String(fe)}`);
            }
          }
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
        setText(txt);
        setSavedText(txt);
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
  }, [filePath, kind]);

  const handleSave = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      await invoke("write_file_text", { path: filePath, content: text });
      setSavedText(text);
      onSaved?.();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (kind !== "code" && kind !== "markdown") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && dirty) {
        e.preventDefault();
        handleSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [kind, dirty, text]);

  const openExternal = () => {
    invoke("open_target", { target: filePath, kind: "default" }).catch(() => {
      const dir = filePath.replace(/[\\/][^\\/]+$/, "");
      invoke("open_target", { target: dir, kind: "explorer" }).catch(() => {});
    });
  };

  const revealFolder = () => {
    const dir = filePath.replace(/[\\/][^\\/]+$/, "");
    invoke("open_target", { target: dir, kind: "explorer" }).catch(() => {});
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

  if (kind === "office" || kind === "binary") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900 text-zinc-300">
          <FileIcon size={24} />
        </div>
        <div className="space-y-1">
          <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
          <div className="text-xs text-zinc-400">
            {kind === "office"
              ? `${ext} document — open in your system app for full slide/document fidelity.`
              : `${ext || "Binary"} file cannot be rendered inline.`}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={openExternal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-accent-500"
          >
            <ExternalLink size={12} /> Open in Default App
          </button>
          <button
            type="button"
            onClick={revealFolder}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <FolderOpen size={12} /> Reveal in Explorer
          </button>
        </div>
      </div>
    );
  }

  if (kind === "image" && dataUrl) {
    return (
      <div className="ho-checkerboard flex h-full items-center justify-center overflow-auto p-6">
        <img
          src={dataUrl}
          alt={fileName}
          className="max-h-full max-w-full rounded-lg border border-zinc-700/80 object-contain shadow-xl"
        />
      </div>
    );
  }

  if (kind === "font") {
    return (
      <div className="h-full space-y-5 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
            <div className="text-[11px] text-zinc-500">Live font specimen ({ext})</div>
          </div>
        </div>
        <input
          value={fontSample}
          onChange={(e) => setFontSample(e.target.value)}
          placeholder="Type custom preview text…"
          className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-zinc-500"
        />
        <div
          style={{ fontFamily: fontFamily ? `"${fontFamily}", sans-serif` : "inherit" }}
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 text-zinc-100"
        >
          {[42, 30, 22, 16, 13].map((sz) => (
            <div key={sz} className="space-y-1 border-b border-zinc-800/70 pb-3 last:border-b-0 last:pb-0">
              <div className="font-mono text-[10px] text-zinc-500">{sz}px</div>
              <div style={{ fontSize: sz, lineHeight: 1.25 }} className="break-words">
                {fontSample || "Aa Bb Cc Dd Ee Ff Gg"}
              </div>
            </div>
          ))}
          <div className="pt-2 text-lg leading-relaxed text-zinc-300">
            ABCDEFGHIJKLMNOPQRSTUVWXYZ
            <br />
            abcdefghijklmnopqrstuvwxyz
            <br />
            0123456789 !@#$%^&*()_+-=[]&#123;&#125;;:&apos;&quot;,.?
          </div>
        </div>
      </div>
    );
  }

  if (kind === "pdf" && dataUrl) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/40 px-3 py-1.5 text-[11px]">
          <span className="text-zinc-400">PDF Document</span>
          <button
            type="button"
            onClick={openExternal}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
          >
            <ExternalLink size={11} /> Open externally
          </button>
        </div>
        <iframe src={dataUrl} title={fileName} className="min-h-0 w-full flex-1 bg-zinc-950" />
      </div>
    );
  }

  if (kind === "audio" && dataUrl) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
        <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
        <audio controls src={dataUrl} className="w-full max-w-md" />
      </div>
    );
  }

  if (kind === "video" && dataUrl) {
    return (
      <div className="flex h-full items-center justify-center bg-black/40 p-4">
        <video controls src={dataUrl} className="max-h-full max-w-full rounded-lg border border-zinc-800" />
      </div>
    );
  }

  // Code & Markdown views
  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/45 px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 p-0.5">
          <button
            type="button"
            onClick={() => setMode("preview")}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
              mode === "preview" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {kind === "markdown" ? <Eye size={11} /> : <Code2 size={11} />}
            {kind === "markdown" ? "Preview" : "Highlighted"}
          </button>
          <button
            type="button"
            onClick={() => setMode("edit")}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-medium transition ${
              mode === "edit" ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Pencil size={11} /> Edit
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[10px] uppercase text-zinc-500">{lang}</span>
          <button
            type="button"
            onClick={() => {
              copyText(text);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            {copied ? <Check size={11} className="text-emerald-400" /> : <Copy size={11} />}
            {copied ? "Copied" : "Copy"}
          </button>
          {dirty && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="inline-flex items-center gap-1 rounded bg-accent-600 px-2.5 py-0.5 font-medium text-white hover:bg-accent-500 disabled:opacity-50"
            >
              {saving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
              Save
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-zinc-950">
        {mode === "edit" ? (
          <div className="flex min-h-full font-mono text-[11.5px] leading-[1.65]">
            <div
              ref={gutterRef}
              aria-hidden="true"
              className="select-none overflow-hidden border-r border-zinc-800/80 bg-zinc-900/30 px-2.5 py-3 text-right text-zinc-600"
            >
              {lines.map((_, i) => (
                <div key={i}>{i + 1}</div>
              ))}
            </div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onScroll={(e) => {
                if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
              }}
              wrap="off"
              spellCheck={false}
              className="min-h-full w-full flex-1 resize-none whitespace-pre bg-transparent p-3 text-zinc-200 outline-none"
            />
          </div>
        ) : kind === "markdown" ? (
          <div className="p-5">
            <MarkdownView text={text} />
          </div>
        ) : (
          <>
            <pre className="p-3 font-mono text-[11.5px] leading-[1.65] text-zinc-200">
              <code>{highlightedLines}</code>
            </pre>
            {!showAllLines && lines.length > PREVIEW_LINE_CAP && (
              <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400">
                <span>
                  Showing first {PREVIEW_LINE_CAP.toLocaleString()} of {lines.length.toLocaleString()} lines
                </span>
                <button
                  type="button"
                  onClick={() => setShowAllLines(true)}
                  className="rounded-md bg-zinc-800 px-2.5 py-1 font-medium text-zinc-200 transition hover:bg-zinc-700"
                >
                  Show all lines
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
