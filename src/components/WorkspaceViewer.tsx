import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  Code2,
  Copy,
  FileDiff,
  FolderOpen,
  Loader2,
  MessageSquare,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { copyText } from "../clipboard";
import { DiffView } from "./DiffView";
import { FilePreview, detectFileKind } from "./FilePreview";
import { ImageDiffViewer } from "./viewers/ImageDiffViewer";

export interface WorkspaceTab {
  id: string;
  kind: "file" | "diff";
  title: string;
  filePath: string; // full path for file tabs, relative path for diff tabs
  line?: number;
}

export interface ReviewComment {
  id: string;
  filePath: string;
  line: number;
  text: string;
}

interface FileDiffInfo {
  diff: string;
  is_untracked: boolean;
  is_binary: boolean;
  total_lines: number;
  truncated: boolean;
  status: string;
}

interface ImageDiffResult {
  old_url: string | null;
  new_url: string | null;
  ext: string;
}

interface Props {
  tabs: WorkspaceTab[];
  activeTabId: string;
  cwd: string;
  wrapDiffs?: boolean;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onCloseAll: () => void;
  onOpenFile: (path: string, line?: number) => void;
  onRefreshGit: () => void;
  onSendComments?: (formatted: string) => void;
  notify: (msg: string) => void;
}

export const WorkspaceViewer: React.FC<Props> = ({
  tabs,
  activeTabId,
  cwd,
  wrapDiffs = false,
  onSelectTab,
  onCloseTab,
  onCloseAll,
  onOpenFile,
  onRefreshGit,
  onSendComments,
  notify,
}) => {
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [diffMode, setDiffMode] = useState<"unstaged" | "staged" | "head" | "auto">("auto");
  const [diffInfo, setDiffInfo] = useState<FileDiffInfo | null>(null);
  const [imgDiff, setImgDiff] = useState<ImageDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [diffTick, setDiffTick] = useState(0);

  const toFullPath = (p: string) => {
    if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/")) return p;
    const sep = cwd.includes("\\") ? "\\" : "/";
    return `${cwd.replace(/[\\/]+$/, "")}${sep}${p.replace(/\//g, sep)}`;
  };

  useEffect(() => {
    if (!activeTab || activeTab.kind !== "diff") return;
    let cancelled = false;
    setLoadingDiff(true);
    setDiffInfo(null);
    setImgDiff(null);

    const isImg = detectFileKind(activeTab.filePath) === "image";
    if (isImg) {
      invoke<ImageDiffResult>("git_image_diff_data_urls", {
        cwd,
        filePath: activeTab.filePath,
      })
        .then((res) => {
          if (!cancelled) setImgDiff(res);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingDiff(false);
        });
      return () => {
        cancelled = true;
      };
    }

    invoke<FileDiffInfo>("git_diff_file_info", {
      cwd,
      filePath: activeTab.filePath,
      mode: diffMode,
    })
      .then((res) => {
        if (!cancelled) setDiffInfo(res);
      })
      .catch(() => {
        if (!cancelled) setDiffInfo(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingDiff(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTab?.id, activeTab?.filePath, activeTab?.kind, cwd, diffMode, diffTick]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseAll();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "w" && activeTab) {
        e.preventDefault();
        onCloseTab(activeTab.id);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Tab" && tabs.length > 1) {
        e.preventDefault();
        const idx = tabs.findIndex((t) => t.id === activeTab?.id);
        const next = tabs[(idx + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
        if (next) onSelectTab(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTab, tabs, onCloseAll, onCloseTab, onSelectTab]);

  if (!activeTab) return null;

  const fullPath = toFullPath(activeTab.filePath);

  const handleSendComments = () => {
    if (!comments.length || !onSendComments) return;
    const formatted = [
      "Please address these inline review comments:",
      ...comments.map((c) => `- \`${c.filePath}:${c.line}\`: ${c.text}`),
    ].join("\n");
    onSendComments(formatted);
    setComments([]);
    notify(`Added ${comments.length} review comment${comments.length === 1 ? "" : "s"} to composer`);
    onCloseAll();
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 backdrop-blur-[2px] sm:p-5"
      onClick={onCloseAll}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Workspace Viewer"
        className="flex h-[88%] max-h-[calc(100%-24px)] w-full max-w-[min(1152px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Tab bar */}
        <div className="flex h-[40px] shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/80 px-2">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-2">
            {tabs.map((tab) => {
              const isAct = tab.id === activeTab.id;
              const isDirty = dirtyMap[tab.id];
              return (
                <div
                  key={tab.id}
                  onClick={() => onSelectTab(tab.id)}
                  className={`group flex h-[30px] max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] transition ${
                    isAct
                      ? "bg-zinc-950 text-zinc-100 ring-1 ring-zinc-700/80"
                      : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200"
                  }`}
                >
                  {tab.kind === "diff" ? (
                    <FileDiff size={12} className="shrink-0 text-amber-400" />
                  ) : (
                    <Code2 size={12} className="shrink-0 text-sky-400" />
                  )}
                  <span className="truncate font-mono text-[11px]">{tab.title}</span>
                  {isDirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    className="ml-0.5 rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                    title="Close tab (Ctrl+W)"
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {comments.length > 0 && onSendComments && (
              <button
                type="button"
                onClick={handleSendComments}
                className="inline-flex items-center gap-1 rounded-md bg-accent-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-accent-500"
              >
                <Send size={11} /> Send {comments.length} comment{comments.length === 1 ? "" : "s"}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                copyText(fullPath);
                setCopiedPath(true);
                window.setTimeout(() => setCopiedPath(false), 1200);
              }}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title={copiedPath ? "Copied!" : "Copy full path"}
            >
              {copiedPath ? <Check size={13} className="text-emerald-400" /> : <Copy size={13} />}
            </button>
            <button
              type="button"
              onClick={() => {
                invoke("open_target", { target: fullPath, kind: "reveal" }).catch(() => {});
              }}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="Reveal in Explorer"
            >
              <FolderOpen size={13} />
            </button>
            <button
              type="button"
              onClick={onCloseAll}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="Close viewer (Esc)"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Diff mode sub-toolbar */}
        {activeTab.kind === "diff" && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/40 px-3 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono text-[10.5px] text-zinc-400">
                {activeTab.filePath}
              </span>
              {diffInfo?.is_untracked && (
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9.5px] font-semibold text-emerald-300">
                  UNTRACKED
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="flex rounded border border-zinc-800 bg-zinc-950 p-0.5 text-[10.5px]">
                {(
                  [
                    ["auto", "Auto"],
                    ["unstaged", "Unstaged"],
                    ["staged", "Staged"],
                    ["head", "vs HEAD"],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDiffMode(m)}
                    className={`rounded px-2 py-0.5 font-medium transition ${
                      diffMode === m ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => onOpenFile(fullPath)}
                className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10.5px] text-zinc-200 hover:bg-zinc-800"
              >
                <Code2 size={11} /> Edit File
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab.kind === "file" ? (
            <FilePreview
              filePath={fullPath}
              cwd={cwd}
              jumpToLine={activeTab.line ?? null}
              onSaved={onRefreshGit}
              onDirtyChange={(d) => setDirtyMap((p) => ({ ...p, [activeTab.id]: d }))}
              onOpenFile={onOpenFile}
            />
          ) : loadingDiff ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 size={14} className="animate-spin text-accent-400" /> Loading diff…
            </div>
          ) : imgDiff ? (
            <div className="h-full overflow-auto p-4">
              <ImageDiffViewer
                oldUrl={imgDiff.old_url}
                newUrl={imgDiff.new_url}
                fileName={activeTab.title}
              />
            </div>
          ) : (
            <div className="h-full overflow-auto p-3">
              <DiffView
                diff={diffInfo?.diff ?? ""}
                filePath={activeTab.filePath}
                cwd={cwd}
                diffMode={diffMode}
                maxLines={1200}
                wrap={wrapDiffs}
                isUntracked={diffInfo?.is_untracked}
                totalSourceLines={diffInfo?.total_lines}
                sourceTruncated={diffInfo?.truncated}
                onHunkChanged={() => {
                  setDiffTick((t) => t + 1);
                  onRefreshGit();
                }}
                onOpenFileAtLine={(line) => onOpenFile(fullPath, line)}
                onAddComment={
                  onSendComments
                    ? (c) =>
                        setComments((prev) => [
                          ...prev,
                          { id: `${Date.now()}-${Math.random()}`, ...c },
                        ])
                    : undefined
                }
                notify={notify}
              />
            </div>
          )}
        </div>

        {/* Collected review comments strip */}
        {comments.length > 0 && (
          <div className="max-h-28 shrink-0 space-y-1 overflow-y-auto border-t border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px]">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <MessageSquare size={10} /> {comments.length} Pending Review Comment{comments.length === 1 ? "" : "s"}
              </span>
              <button
                type="button"
                onClick={() => setComments([])}
                className="text-zinc-500 hover:text-rose-300"
              >
                Clear
              </button>
            </div>
            {comments.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2 rounded bg-zinc-950 px-2 py-1">
                <span className="min-w-0 truncate">
                  <span className="font-mono text-accent-300">
                    {c.filePath}:{c.line}
                  </span>{" "}
                  <span className="text-zinc-200">{c.text}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setComments((prev) => prev.filter((x) => x.id !== c.id))}
                  className="shrink-0 text-zinc-500 hover:text-rose-400"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
