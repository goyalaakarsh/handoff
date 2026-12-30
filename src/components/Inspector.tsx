import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ConfirmButton } from "./ui";
import {
  ArrowLeft,
  Brain,
  Check,
  ChevronRight,
  Coins,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Globe,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { copyText } from "../clipboard";
import { estimateCostUsd, formatUsd } from "../cost";
import { getCurrentZoom } from "../zoom";
import {
  DEFAULT_INSPECTOR_W,
  MAX_INSPECTOR_W,
  MIN_INSPECTOR_W,
} from "../hooks/useLayoutBudget";
import { DiffView } from "./DiffView";
import { FilePreview } from "./FilePreview";
import { MarkdownView } from "./MarkdownView";
import { ToolCard } from "./ToolCard";
import type { AgentSession, FileEntry, ToolCallItem } from "../types";

export type InspectorTab =
  | "files"
  | "thoughts"
  | "tools"
  | "artifacts"
  | "preview"
  | "tokens"
  | "logs";

interface WorktreeEntry {
  path: string;
  head: string;
  branch: string;
}

interface Props {
  session: AgentSession;
  inspectorTab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  changedFiles: string[];
  toolEditedFiles?: string[];
  diffStat: string;
  externalDiffFile?: { id: number; path: string } | null;
  allThoughts: string[];
  allTools: ToolCallItem[];
  totalTokens: number;
  wrapDiffs?: boolean;
  onIsolateWorktree: () => void;
  onOpenFile: (path: string) => void;
  onRefreshGit: () => void;
  onRunInTerminal?: (command: string) => void;
  isOverlayDrawer?: boolean;
  maxAllowedWidth?: number;
  onWidthChange?: (w: number) => void;
  notify: (msg: string) => void;
}

function parsePorcelainPath(line: string): string {
  const raw = line.slice(3).trim();
  if (raw.includes(" -> ")) {
    return raw.split(" -> ").pop()!.trim();
  }
  return raw;
}

export const Inspector: React.FC<Props> = React.memo(({
  session,
  inspectorTab,
  onTabChange,
  changedFiles,
  toolEditedFiles = [],
  diffStat,
  externalDiffFile,
  allThoughts,
  allTools,
  totalTokens,
  wrapDiffs = false,
  onIsolateWorktree,
  onRefreshGit,
  onRunInTerminal,
  isOverlayDrawer = false,
  maxAllowedWidth = MAX_INSPECTOR_W,
  onWidthChange,
  notify,
}) => {
  const [filesMode, setFilesMode] = useState<"changes" | "tree">("changes");
  const [panelWidth, setPanelWidth] = useState<number>(() => {
    try {
      const n = parseInt(localStorage.getItem("ho_inspector_w_v1") || String(DEFAULT_INSPECTOR_W), 10);
      return Number.isFinite(n)
        ? Math.min(MAX_INSPECTOR_W, Math.max(MIN_INSPECTOR_W, n))
        : DEFAULT_INSPECTOR_W;
    } catch {
      return DEFAULT_INSPECTOR_W;
    }
  });
  const effectivePanelW = Math.min(maxAllowedWidth, Math.max(MIN_INSPECTOR_W, panelWidth));
  const [previewUrl, setPreviewUrl] = useState("http://localhost:5173");
  const [previewFrameKey, setPreviewFrameKey] = useState(0);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileDiff, setFileDiff] = useState("");
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [committing, setCommitting] = useState(false);
  const [rawLog, setRawLog] = useState("");
  const [worktrees, setWorktrees] = useState<WorktreeEntry[]>([]);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewDirty, setPreviewDirty] = useState(false);
  const [copiedPreviewPath, setCopiedPreviewPath] = useState(false);

  const openInlinePreview = useCallback((fullPath: string) => {
    setPreviewDirty(false);
    setPreviewPath(fullPath);
  }, []);

  useEffect(() => {
    if (inspectorTab === "logs") {
      invoke<string>("read_last_provider_log", { provider: session.provider })
        .then(setRawLog)
        .catch(() => setRawLog(""));
    } else if (inspectorTab === "files") {
      invoke<WorktreeEntry[]>("git_list_worktrees", { repoPath: session.cwd })
        .then(setWorktrees)
        .catch(() => setWorktrees([]));
    }
  }, [inspectorTab, session.provider, session.cwd, session.status]);

  // File tree state
  const [treeCache, setTreeCache] = useState<Record<string, FileEntry[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [loadingTree, setLoadingTree] = useState(false);
  const [treeFilter, setTreeFilter] = useState("");

  const loadFolder = useCallback(async (dirPath: string) => {
    try {
      const entries = await invoke<FileEntry[]>("list_dir", { path: dirPath });
      setTreeCache((p) => ({ ...p, [dirPath]: entries }));
    } catch (e) {
      notify(String(e));
    }
  }, [notify]);

  useEffect(() => {
    setSelectedFile(null);
    setFileDiff("");
    setTreeCache({});
    setExpanded({});
  }, [session.id, session.cwd]);

  useEffect(() => {
    if (!externalDiffFile) return;
    setPreviewPath(null);
    setFilesMode("changes");
    const rel = externalDiffFile.path.replace(/\\/g, "/");
    setSelectedFile(rel);
    setLoadingDiff(true);
    invoke<string>("git_diff_file", { cwd: session.cwd, filePath: rel })
      .then((txt) => setFileDiff(txt))
      .catch(() => setFileDiff(""))
      .finally(() => setLoadingDiff(false));
  }, [externalDiffFile?.id, session.cwd]);

  useEffect(() => {
    if (inspectorTab === "files" && filesMode === "tree" && !treeCache[session.cwd]) {
      setLoadingTree(true);
      loadFolder(session.cwd).finally(() => setLoadingTree(false));
    }
  }, [inspectorTab, filesMode, session.cwd, treeCache, loadFolder]);

  const toggleDir = async (dirPath: string) => {
    const next = !expanded[dirPath];
    setExpanded((p) => ({ ...p, [dirPath]: next }));
    if (next && !treeCache[dirPath]) {
      await loadFolder(dirPath);
    }
  };

  const fileIconColor = (name: string): string => {
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (["ts", "tsx"].includes(ext)) return "text-sky-400";
    if (["js", "jsx", "mjs", "cjs"].includes(ext)) return "text-amber-300";
    if (["rs"].includes(ext)) return "text-orange-400";
    if (["py"].includes(ext)) return "text-yellow-300";
    if (["json", "toml", "yaml", "yml"].includes(ext)) return "text-emerald-400";
    if (["css", "scss", "html"].includes(ext)) return "text-indigo-400";
    if (["md", "mdx"].includes(ext)) return "text-zinc-300";
    if (["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"].includes(ext)) return "text-pink-400";
    if (["ttf", "otf", "woff", "woff2"].includes(ext)) return "text-violet-400";
    if (["pdf"].includes(ext)) return "text-rose-400";
    if (["mp3", "wav", "ogg", "m4a", "mp4", "webm"].includes(ext)) return "text-cyan-400";
    return "text-zinc-500";
  };

  const renderTree = (dirPath: string, depth: number): React.ReactNode => {
    const q = treeFilter.trim().toLowerCase();
    const rawEntries = treeCache[dirPath] ?? [];
    const entries = q
      ? rawEntries.filter((e) => e.is_dir || e.name.toLowerCase().includes(q))
      : rawEntries;
    if (entries.length === 0) {
      return (
        <div
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
          className="py-1 text-[10.5px] text-zinc-600"
        >
          {q ? "No matches" : "Empty"}
        </div>
      );
    }
    return entries.map((entry) => {
      const isOpen = Boolean(expanded[entry.path]);
      return (
        <div key={entry.path}>
          <button
            type="button"
            draggable={!entry.is_dir}
            onDragStart={(e) => {
              if (!entry.is_dir) {
                e.dataTransfer.setData("application/x-handoff-file", entry.path);
                e.dataTransfer.effectAllowed = "copy";
              }
            }}
            onClick={() => (entry.is_dir ? toggleDir(entry.path) : openInlinePreview(entry.path))}
            style={{ paddingLeft: `${depth * 12 + 6}px` }}
            className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left font-mono text-[10.5px] text-zinc-300 transition hover:bg-zinc-900 hover:text-zinc-100"
            title={entry.path}
          >
            {entry.is_dir ? (
              <>
                <ChevronRight
                  size={10}
                  className={`shrink-0 text-zinc-500 transition-transform ${isOpen ? "rotate-90" : ""}`}
                />
                {isOpen ? (
                  <FolderOpen size={12} className="shrink-0 text-zinc-300" />
                ) : (
                  <Folder size={12} className="shrink-0 text-zinc-500" />
                )}
              </>
            ) : (
              <>
                <span className="w-[10px] shrink-0" />
                <FileCode2 size={11} className={`shrink-0 ${fileIconColor(entry.name)}`} />
              </>
            )}
            <span className="min-w-0 truncate">{entry.name}</span>
          </button>
          {entry.is_dir && isOpen && renderTree(entry.path, depth + 1)}
        </div>
      );
    });
  };

  const loadDiff = async (path: string | null) => {
    setSelectedFile(path);
    setLoadingDiff(true);
    try {
      const txt = path
        ? await invoke<string>("git_diff_file", { cwd: session.cwd, filePath: path })
        : await invoke<string>("git_full_diff", { cwd: session.cwd });
      setFileDiff(txt);
    } catch {
      setFileDiff("");
    } finally {
      setLoadingDiff(false);
    }
  };

  const totalTools = session.messages.reduce((acc, m) => acc + (m.tools?.length ?? 0), 0);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const z = getCurrentZoom() || 1;
    const startX = e.clientX;
    const startW = effectivePanelW;
    let latest = startW;
    const onMove = (ev: MouseEvent) => {
      const delta = (startX - ev.clientX) / z;
      latest = Math.min(maxAllowedWidth, Math.max(MIN_INSPECTOR_W, Math.round(startW + delta)));
      setPanelWidth(latest);
      onWidthChange?.(latest);
    };
    const onUp = () => {
      try {
        localStorage.setItem("ho_inspector_w_v1", String(latest));
      } catch {
        /* ignore */
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const resetPanelWidth = () => {
    const next = Math.min(maxAllowedWidth, DEFAULT_INSPECTOR_W);
    setPanelWidth(next);
    onWidthChange?.(next);
    try {
      localStorage.setItem("ho_inspector_w_v1", String(next));
    } catch {
      /* ignore */
    }
  };

  return (
    <aside
      style={{ width: effectivePanelW }}
      className={`@container flex shrink-0 flex-col border-l border-zinc-800/70 text-xs ${
        isOverlayDrawer
          ? "fixed inset-y-0 right-0 z-[60] h-full bg-zinc-950/98 shadow-2xl backdrop-blur-sm"
          : "relative bg-zinc-900/35"
      }`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector panel (double-click to reset)"
        title="Drag to resize · Double-click to reset"
        onMouseDown={startResize}
        onDoubleClick={resetPanelWidth}
        className="group/resizer absolute inset-y-0 -left-1 z-20 flex w-2 cursor-col-resize items-center justify-center"
      >
        <span className="h-full w-[1px] bg-transparent transition-colors group-hover/resizer:w-[2px] group-hover/resizer:bg-zinc-500/70" />
      </div>
      {previewPath && (
        <div className="flex min-h-0 flex-1 flex-col bg-zinc-950">
          <div className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3">
            {previewDirty ? (
              <ConfirmButton
                confirmLabel="Discard"
                onConfirm={() => setPreviewPath(null)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <ArrowLeft size={12} /> Back
              </ConfirmButton>
            ) : (
              <button
                type="button"
                onClick={() => setPreviewPath(null)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <ArrowLeft size={12} /> Back
              </button>
            )}
            <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[11px] font-semibold text-zinc-100" title={previewPath}>
              <span className="truncate">{previewPath.split(/[\\/]/).pop()}</span>
              {previewDirty && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
              )}
            </span>
            <button
              type="button"
              onClick={() => {
                copyText(previewPath);
                setCopiedPreviewPath(true);
                window.setTimeout(() => setCopiedPreviewPath(false), 1400);
              }}
              className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title={copiedPreviewPath ? "Copied!" : "Copy path"}
              aria-label="Copy path"
            >
              {copiedPreviewPath ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">
            <FilePreview
              filePath={previewPath}
              cwd={session.cwd}
              onSaved={() => onRefreshGit()}
              onDirtyChange={setPreviewDirty}
            />
          </div>
        </div>
      )}
      {!previewPath && (
      <>
      <div
        role="tablist"
        aria-label="Inspector tabs"
        className="flex h-[34px] shrink-0 items-center justify-between gap-0.5 border-b border-zinc-800/80 bg-zinc-950/90 px-1.5 text-[11px]"
      >
        {(
          [
            ["files", "Files", FolderGit2],
            ["tools", "Tools", Wrench],
            ["artifacts", "Plans", FileText],
            ["preview", "Web", Globe],
            ["thoughts", "Think", Brain],
            ["tokens", "Usage", Coins],
            ["logs", "Logs", Terminal],
          ] as const
        ).map(([id, lbl, Icon]) => (
          <button
            key={id}
            type="button"
            role="tab"
            title={lbl}
            aria-label={lbl}
            aria-selected={inspectorTab === id}
            onClick={() => onTabChange(id)}
            className={`inline-flex h-[25px] min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 font-medium transition-colors ${
              inspectorTab === id
                ? "bg-zinc-800/90 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
            }`}
          >
            <Icon size={12} className="shrink-0" />
            <span className="hidden truncate @[440px]:inline">{lbl}</span>
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
        {inspectorTab === "files" && (
          <div className="space-y-3.5">
            {/* Sub-toggle: Changes | File Tree */}
            <div className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/80 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setFilesMode("changes")}
                className={`flex-1 rounded-md py-1.5 font-medium transition ${
                  filesMode === "changes"
                    ? "bg-zinc-700/90 text-zinc-100 shadow-sm ring-1 ring-zinc-600/50"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Changes ({changedFiles.length > 0 ? changedFiles.length : toolEditedFiles.length})
              </button>
              <button
                type="button"
                onClick={() => setFilesMode("tree")}
                className={`flex-1 rounded-md py-1.5 font-medium transition ${
                  filesMode === "tree"
                    ? "bg-zinc-700/90 text-zinc-100 shadow-sm ring-1 ring-zinc-600/50"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                Explore
              </button>
            </div>

            {filesMode === "tree" ? (
              <div className="space-y-1.5">
                <input
                  value={treeFilter}
                  onChange={(e) => setTreeFilter(e.target.value)}
                  placeholder="Filter files…"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-zinc-500"
                />
                <div className="flex items-center justify-between px-1">
                  <span className="truncate font-mono text-[10px] text-zinc-500" title={session.cwd}>
                    {session.cwd}
                  </span>
                  <button
                    onClick={() => {
                      setLoadingTree(true);
                      loadFolder(session.cwd).finally(() => setLoadingTree(false));
                    }}
                    className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                    title="Refresh file tree"
                  >
                    <RefreshCw size={10} className={loadingTree ? "animate-spin" : ""} />
                  </button>
                </div>
                <div className="rounded-lg border border-zinc-800/70 bg-zinc-950/70 p-1">
                  {loadingTree && !treeCache[session.cwd] ? (
                    <div className="p-3 text-center text-[11px] text-zinc-500">Loading tree…</div>
                  ) : (
                    renderTree(session.cwd, 0)
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    {
                      label: "PushPull",
                      title: "Review in PushPull (Ctrl+Alt+R)",
                      icon: FolderGit2,
                      run: () =>
                        invoke("open_target", { target: session.cwd, kind: "pushpull" }).catch(
                          (e) => notify(String(e))
                        ),
                    },
                    {
                      label: "Terminal",
                      title: "Open Terminal (Ctrl+Alt+T)",
                      icon: Terminal,
                      run: () =>
                        invoke("open_target", { target: session.cwd, kind: "terminal" }).catch(
                          (e) => notify(String(e))
                        ),
                    },
                    {
                      label: "Worktree",
                      title: "New Worktree (Ctrl+Alt+W)",
                      icon: GitBranch,
                      run: onIsolateWorktree,
                    },
                  ].map((a) => {
                    const Icon = a.icon;
                    return (
                      <button
                        key={a.label}
                        type="button"
                        onClick={a.run}
                        title={a.title}
                        aria-label={a.label}
                        className="flex min-w-0 items-center justify-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950/80 px-2 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
                      >
                        <Icon size={12} className="shrink-0 text-zinc-400" />
                        <span className="hidden truncate @[320px]:inline">{a.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="font-medium text-zinc-300">
                    Changed ({changedFiles.length > 0 ? changedFiles.length : toolEditedFiles.length})
                  </span>
                  {changedFiles.length > 0 && (
                    <button
                      onClick={() => loadDiff(null)}
                      className="text-[10.5px] text-accent-400 hover:underline"
                    >
                      All diff
                    </button>
                  )}
                </div>

                {changedFiles.length === 0 ? (
                  toolEditedFiles.length === 0 ? (
                    <div className="text-zinc-500">Clean working tree.</div>
                  ) : (
                    <div className="space-y-1 font-mono text-[10.5px]">
                      {toolEditedFiles.map((fp) => {
                        const base = fp.split(/[\\/]/).pop() || fp;
                        return (
                          <button
                            key={fp}
                            type="button"
                            onClick={() => openInlinePreview(fp)}
                            className="flex w-full items-center justify-between gap-2 rounded-md bg-zinc-950 px-2 py-1.5 text-left text-zinc-300 hover:bg-zinc-900"
                            title={fp}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="w-4 shrink-0 text-[10px] font-semibold text-emerald-400">
                                E
                              </span>
                              <span className="truncate">{base}</span>
                            </span>
                            <FileCode2 size={11} className="shrink-0 text-zinc-500" />
                          </button>
                        );
                      })}
                    </div>
                  )
                ) : (
                  <div className="space-y-1 font-mono text-[10.5px]">
                    {changedFiles.map((f) => {
                      const x = f[0] ?? " ";
                      const y = f[1] ?? " ";
                      const isStaged = x !== " " && x !== "?";
                      const isUntracked = x === "?" && y === "?";
                      const status = f.slice(0, 2).trim() || "M";
                      const rel = parsePorcelainPath(f);
                      const active = selectedFile === rel;
                      const statusCls = isUntracked
                        ? "text-emerald-400"
                        : status.includes("D")
                          ? "text-rose-400"
                          : isStaged
                            ? "text-accent-400"
                            : "text-amber-300";
                      return (
                        <div key={f} className="group flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => loadDiff(rel)}
                            className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left transition ${
                              active
                                ? "bg-zinc-800 text-zinc-100 ring-1 ring-accent-500/40"
                                : "bg-zinc-950 text-zinc-300 hover:bg-zinc-900"
                            }`}
                            title={`View diff for ${rel}`}
                          >
                            <span className={`w-4 shrink-0 text-[10px] font-semibold ${statusCls}`}>
                              {status}
                            </span>
                            <span className="min-w-0 truncate">{rel}</span>
                          </button>
                          {isStaged ? (
                            <button
                              type="button"
                              onClick={() =>
                                invoke("git_unstage_file", { cwd: session.cwd, filePath: rel })
                                  .then(() => {
                                    onRefreshGit();
                                    notify(`Unstaged ${rel}`);
                                  })
                                  .catch((e) => notify(String(e)))
                              }
                              className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-amber-300"
                              title="Unstage file"
                            >
                              <Minus size={10} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                invoke("git_stage_file", { cwd: session.cwd, filePath: rel })
                                  .then(() => {
                                    onRefreshGit();
                                    notify(`Staged ${rel}`);
                                  })
                                  .catch((e) => notify(String(e)))
                              }
                              className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-emerald-400"
                              title="Stage file"
                            >
                              <Plus size={10} />
                            </button>
                          )}
                          {!isUntracked ? (
                            <ConfirmButton
                              confirmLabel="Discard"
                              onConfirm={() => {
                                invoke("git_discard_file", { cwd: session.cwd, filePath: rel })
                                  .then(() => {
                                    onRefreshGit();
                                    if (selectedFile === rel) {
                                      setSelectedFile(null);
                                      setFileDiff("");
                                    }
                                    notify(`Discarded ${rel}`);
                                  })
                                  .catch((e) => notify(String(e)));
                              }}
                              className="hidden shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 group-hover:inline-flex group-focus-within:inline-flex"
                              title="Discard changes"
                              ariaLabel={`Discard changes to ${rel}`}
                            >
                              <RotateCcw size={10} />
                            </ConfirmButton>
                          ) : (
                            <ConfirmButton
                              confirmLabel="Trash"
                              onConfirm={() => {
                                invoke("git_discard_file", { cwd: session.cwd, filePath: rel })
                                  .then(() => {
                                    onRefreshGit();
                                    if (selectedFile === rel) {
                                      setSelectedFile(null);
                                      setFileDiff("");
                                    }
                                    notify(`Moved ${rel} to Recycle Bin`);
                                  })
                                  .catch((e) => notify(String(e)));
                              }}
                              className="hidden shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 group-hover:inline-flex group-focus-within:inline-flex"
                              title="Move untracked file to Recycle Bin"
                              ariaLabel={`Move ${rel} to Recycle Bin`}
                            >
                              <Trash2 size={10} />
                            </ConfirmButton>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const sep = session.cwd.includes("\\") ? "\\" : "/";
                              const full = `${session.cwd.replace(/[\\/]+$/, "")}${sep}${rel.replace(/\//g, sep)}`;
                              openInlinePreview(full);
                            }}
                            className="shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-100"
                            title="Open in inline editor"
                          >
                            <FileCode2 size={11} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {changedFiles.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2">
                    <input
                      value={commitMsg}
                      onChange={(e) => setCommitMsg(e.target.value)}
                      placeholder="Commit message (staged files)…"
                      className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 outline-none focus:border-zinc-500"
                    />
                    <button
                      type="button"
                      disabled={!commitMsg.trim() || committing}
                      onClick={async () => {
                        setCommitting(true);
                        try {
                          await invoke("git_commit", { cwd: session.cwd, message: commitMsg });
                          setCommitMsg("");
                          setFileDiff("");
                          setSelectedFile(null);
                          onRefreshGit();
                          notify("Committed staged changes");
                        } catch (e) {
                          notify(String(e));
                        } finally {
                          setCommitting(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-md bg-accent-600 px-2.5 py-1.5 text-[11px] font-medium text-white transition hover:bg-accent-500 disabled:opacity-40"
                    >
                      <Check size={11} /> Commit Staged
                    </button>
                  </div>
                )}

                {loadingDiff ? (
                  <div className="text-[11px] text-zinc-500">Loading diff…</div>
                ) : fileDiff ? (
                  <div className="space-y-1.5">
                    <div className="truncate font-mono text-[10px] text-zinc-500">
                      {selectedFile ?? "Full unstaged diff"}
                    </div>
                    <DiffView
                      diff={fileDiff}
                      filePath={selectedFile ?? undefined}
                      cwd={session.cwd}
                      wrap={wrapDiffs}
                      onHunkChanged={() => {
                        onRefreshGit();
                        loadDiff(selectedFile);
                      }}
                      notify={notify}
                    />
                  </div>
                ) : diffStat ? (
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-950 p-2 font-mono text-[10px] text-zinc-400">
                    {diffStat}
                  </pre>
                ) : null}
              </>
            )}
          </div>
        )}

        {inspectorTab === "thoughts" &&
          (allThoughts.length === 0 ? (
            <div className="text-zinc-500">No reasoning yet.</div>
          ) : (
            <div className="space-y-2">
              {allThoughts.map((t, i) => (
                <pre
                  key={i}
                  className="whitespace-pre-wrap rounded-lg border border-zinc-800/70 bg-zinc-950 p-2.5 font-mono text-[10.5px] leading-5 text-zinc-300"
                >
                  {t}
                </pre>
              ))}
            </div>
          ))}

        {inspectorTab === "tools" &&
          (allTools.length === 0 ? (
            <div className="text-zinc-500">No tool calls yet.</div>
          ) : (
            <div className="space-y-1.5">
              {allTools.map((t, i) => (
                <ToolCard
                  key={t.id ?? i}
                  name={t.name}
                  input={t.input}
                  output={t.output}
                  status={t.status}
                  exitCode={t.exitCode}
                  durationMs={t.durationMs}
                  diff={t.diff}
                  isSubagent={t.isSubagent}
                  subagentRole={t.subagentRole}
                  onRunInTerminal={onRunInTerminal}
                />
              ))}
            </div>
          ))}

        {inspectorTab === "artifacts" && (() => {
          const artifacts = session.messages
            .filter(
              (m) =>
                m.role === "assistant" &&
                m.text &&
                (m.text.includes("# ") || m.text.includes("## ") || m.text.length > 500)
            )
            .map((m, idx) => {
              const heading =
                m.text
                  .split("\n")
                  .find((l) => l.trim().startsWith("#"))
                  ?.replace(/^#+\s*/, "")
                  .trim() || `Artifact #${idx + 1}`;
              return { id: m.id, title: heading, text: m.text, ts: m.ts };
            });
          return artifacts.length === 0 ? (
            <div className="text-zinc-500">
              No plans, walkthroughs, or markdown artifacts captured in this session yet.
            </div>
          ) : (
            <div className="space-y-2.5">
              {artifacts.map((art) => (
                <div
                  key={art.id}
                  className="overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-950/80"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/50 px-3 py-1.5">
                    <span className="min-w-0 truncate text-[11px] font-semibold text-zinc-100">
                      {art.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        copyText(art.text);
                        notify("Copied artifact markdown");
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-700"
                    >
                      <Copy size={9} /> Copy
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto p-3 text-[11px]">
                    <MarkdownView text={art.text} />
                  </div>
                </div>
              ))}
            </div>
          );
        })()}

        {inspectorTab === "preview" && (() => {
          const normalizedUrl = /^https?:\/\//i.test(previewUrl.trim())
            ? previewUrl.trim()
            : `http://${previewUrl.trim() || "localhost:5173"}`;
          return (
            <div className="flex h-full min-h-[420px] flex-col gap-2.5">
              <div className="flex items-center gap-1.5">
                <input
                  value={previewUrl}
                  onChange={(e) => setPreviewUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") setPreviewFrameKey((k) => k + 1);
                  }}
                  placeholder="http://localhost:5173"
                  className="min-w-0 flex-1 rounded-lg border border-zinc-700/80 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-200 focus:border-zinc-500"
                />
                <button
                  type="button"
                  onClick={() => setPreviewFrameKey((k) => k + 1)}
                  className="rounded-lg border border-zinc-700/80 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                  title="Reload"
                >
                  <RefreshCw size={12} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    invoke("open_target", { target: normalizedUrl, kind: "browser" }).catch((e) =>
                      notify(String(e))
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-accent-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-accent-500"
                  title="Open in default browser"
                >
                  <ExternalLink size={11} /> Open
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {["localhost:5173", "localhost:3000", "localhost:1420", "localhost:8080"].map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => {
                      setPreviewUrl(`http://${u}`);
                      setPreviewFrameKey((k) => k + 1);
                    }}
                    className={`rounded-md border px-2 py-0.5 font-mono text-[10px] transition ${
                      normalizedUrl === `http://${u}`
                        ? "border-accent-500/50 bg-accent-500/15 text-accent-300"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    :{u.split(":")[1]}
                  </button>
                ))}
              </div>
              <div className="relative min-h-[340px] flex-1 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                <iframe
                  key={`${previewFrameKey}-${normalizedUrl}`}
                  src={normalizedUrl}
                  aria-label="Web preview"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                  className="h-full w-full bg-zinc-950"
                />
              </div>
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2 text-[10.5px] leading-relaxed text-zinc-400">
                Blank or blocked icon? Either no dev server is running on{" "}
                <span className="font-mono text-zinc-300">{normalizedUrl}</span>, or the site sends{" "}
                <span className="font-mono text-zinc-300">X-Frame-Options</span>. Click{" "}
                <strong className="text-zinc-200">Open</strong> to launch it directly in your browser.
              </div>
            </div>
          );
        })()}

        {inspectorTab === "tokens" && (() => {
          const inp = session.inputTokens || 0;
          const out = session.outputTokens || 0;
          const cached = session.cachedTokens ?? 0;
          const think = session.thinkingTokens ?? 0;
          const sum = Math.max(1, inp + out + think);
          const uncachedIn = Math.max(0, inp - cached);
          const cacheHitPct = inp > 0 ? Math.min(100, Math.round((cached / inp) * 100)) : 0;
          const estUsd = formatUsd(estimateCostUsd(session.model, inp, out, cached));
          const cap = 512_000;
          const capPct = Math.min(100, Math.round((totalTokens / cap) * 100));
          const rows = [
            { label: "Input (uncached)", value: uncachedIn, pct: Math.round((uncachedIn / sum) * 100), color: "bg-sky-400" },
            { label: "Cached input", value: cached, pct: Math.round((cached / sum) * 100), color: "bg-emerald-400" },
            { label: "Output", value: out, pct: Math.round((out / sum) * 100), color: "bg-indigo-400" },
            { label: "Thinking", value: think, pct: Math.round((think / sum) * 100), color: "bg-amber-400" },
          ];
          return (
            <div className="space-y-4">
              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-lg font-semibold text-zinc-100">{capPct}%</span>
                  <span className="font-mono text-[10.5px] text-zinc-400">
                    {(totalTokens / 1000).toFixed(1)}k tok · Cache {cacheHitPct}%
                  </span>
                </div>
                <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-zinc-800">
                  {rows.map((r) =>
                    r.value > 0 ? (
                      <div
                        key={r.label}
                        className={`h-full ${r.color}`}
                        style={{ width: `${Math.max(2, r.pct)}%` }}
                      />
                    ) : null
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between text-[10.5px] text-zinc-400">
                  <span>Est. Session Cost</span>
                  <span className="font-mono font-semibold text-zinc-100">{estUsd}</span>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  Breakdown
                </div>
                <div className="divide-y divide-zinc-800/60 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/70">
                  {rows.map((r) => (
                    <div key={r.label} className="space-y-1 px-3 py-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-300">{r.label}</span>
                        <span className="font-mono text-zinc-200">
                          {r.value.toLocaleString()}{" "}
                          <span className="text-zinc-500">({r.pct}%)</span>
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800/80">
                        {r.value > 0 && (
                          <div className={`h-full rounded-full ${r.color}`} style={{ width: `${Math.max(2, r.pct)}%` }} />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[10.5px]">
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-zinc-500">Tool calls</div>
                  <div className="mt-0.5 font-mono font-semibold text-zinc-100">{totalTools}</div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-zinc-500">Messages</div>
                  <div className="mt-0.5 font-mono font-semibold text-zinc-100">{session.messages.length}</div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-zinc-500">Last turn</div>
                  <div className="mt-0.5 font-mono font-semibold text-zinc-100">
                    {session.lastDurationMs > 0 ? `${(session.lastDurationMs / 1000).toFixed(1)}s` : "—"}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2">
                  <div className="text-zinc-500">CLI session</div>
                  <div className="mt-0.5 truncate font-mono font-semibold text-zinc-100">
                    {session.providerSessionId ? `${session.providerSessionId.slice(0, 8)}…` : "New"}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {inspectorTab === "logs" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] text-zinc-400">
                last_{session.provider}_stdout.log
              </span>
              <button
                type="button"
                onClick={() =>
                  invoke<string>("read_last_provider_log", { provider: session.provider })
                    .then(setRawLog)
                    .catch(() => setRawLog(""))
                }
                className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                Refresh
              </button>
            </div>
            <pre className="max-h-[65vh] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[10px] leading-4 text-zinc-400">
              {rawLog || "No log output captured yet for this provider."}
            </pre>
            {worktrees.length > 1 && (
              <div className="space-y-1.5 pt-2">
                <div className="text-[10.5px] font-medium text-zinc-300">
                  Active Worktrees ({worktrees.length})
                </div>
                {worktrees.map((wt) => (
                  <div
                    key={wt.path}
                    className="flex items-center justify-between gap-2 rounded-lg bg-zinc-950 px-2.5 py-1.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[10px] text-accent-300">
                        {wt.branch || wt.head}
                      </div>
                      <div className="truncate font-mono text-[9.5px] text-zinc-500">
                        {wt.path}
                      </div>
                    </div>
                    {wt.path.toLowerCase() !== session.cwd.toLowerCase() && (
                      <div className="flex shrink-0 items-center gap-1">
                        {wt.branch && (
                          <ConfirmButton
                            confirmLabel="Merge"
                            confirmClassName="rounded bg-accent-600 px-1.5 py-0.5 text-[9.5px] font-medium text-white hover:bg-accent-500"
                            onConfirm={() => {
                              invoke("git_merge_branch", {
                                repoPath: session.cwd,
                                branchName: wt.branch,
                              })
                                .then(() => {
                                  onRefreshGit();
                                  notify(`Merged "${wt.branch}"!`);
                                })
                                .catch((e) => notify(`Merge failed: ${String(e)}`));
                            }}
                            className="rounded border border-accent-500/40 bg-accent-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-accent-300 hover:bg-accent-500/20"
                            title="Merge branch into current workspace"
                          >
                            Merge
                          </ConfirmButton>
                        )}
                        <ConfirmButton
                          confirmLabel="Remove"
                          onConfirm={() => {
                            invoke("git_remove_worktree", {
                              repoPath: session.cwd,
                              wtPath: wt.path,
                            })
                              .then(() => {
                                setWorktrees((p) => p.filter((x) => x.path !== wt.path));
                                notify("Removed worktree");
                              })
                              .catch((e) => notify(String(e)));
                          }}
                          className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                          title="Remove worktree"
                          ariaLabel={`Remove worktree ${wt.branch || wt.path}`}
                        >
                          <Trash2 size={11} />
                        </ConfirmButton>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      </>
      )}
    </aside>
  );
});
