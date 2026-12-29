import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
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
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { estimateCostUsd, formatUsd } from "../cost";
import { DiffView } from "./DiffView";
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
  allThoughts: string[];
  allTools: ToolCallItem[];
  totalTokens: number;
  wrapDiffs?: boolean;
  onIsolateWorktree: () => void;
  onOpenFile: (path: string) => void;
  onRefreshGit: () => void;
  onRunInTerminal?: (command: string) => void;
  notify: (msg: string) => void;
}

function parsePorcelainPath(line: string): string {
  const raw = line.slice(3).trim();
  if (raw.includes(" -> ")) {
    return raw.split(" -> ").pop()!.trim();
  }
  return raw;
}

export const Inspector: React.FC<Props> = ({
  session,
  inspectorTab,
  onTabChange,
  changedFiles,
  toolEditedFiles = [],
  diffStat,
  allThoughts,
  allTools,
  totalTokens,
  wrapDiffs = false,
  onIsolateWorktree,
  onOpenFile,
  onRefreshGit,
  onRunInTerminal,
  notify,
}) => {
  const [filesMode, setFilesMode] = useState<"changes" | "tree">("changes");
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
  const [previewText, setPreviewText] = useState("");
  const [previewSaved, setPreviewSaved] = useState("");
  const [previewImg, setPreviewImg] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const openInlinePreview = useCallback(
    (fullPath: string) => {
      setPreviewPath(fullPath);
      setPreviewLoading(true);
      setPreviewError(null);
      setPreviewImg(null);
      setPreviewText("");
      setPreviewSaved("");
      const isImg = /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(fullPath);
      if (isImg) {
        invoke<string>("read_image_data_url", { path: fullPath })
          .then((url) => setPreviewImg(url))
          .catch((e) => setPreviewError(String(e)))
          .finally(() => setPreviewLoading(false));
      } else {
        invoke<string>("read_file_text", { path: fullPath })
          .then((txt) => {
            setPreviewText(txt);
            setPreviewSaved(txt);
          })
          .catch((e) => setPreviewError(String(e)))
          .finally(() => setPreviewLoading(false));
      }
      onOpenFile(fullPath);
    },
    [onOpenFile]
  );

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

  const renderTree = (dirPath: string, depth: number): React.ReactNode => {
    const entries = treeCache[dirPath] ?? [];
    if (entries.length === 0) {
      return (
        <div
          style={{ paddingLeft: `${depth * 12 + 12}px` }}
          className="py-1 text-[10.5px] text-zinc-600"
        >
          Empty
        </div>
      );
    }
    return entries.map((entry) => {
      const isOpen = Boolean(expanded[entry.path]);
      return (
        <div key={entry.path}>
          <button
            type="button"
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
                  <FolderOpen size={12} className="shrink-0 text-accent-400/80" />
                ) : (
                  <Folder size={12} className="shrink-0 text-zinc-500" />
                )}
              </>
            ) : (
              <>
                <span className="w-[10px] shrink-0" />
                <FileCode2 size={11} className="shrink-0 text-zinc-500" />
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

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l border-zinc-800/70 bg-zinc-900/35 text-xs">
      {previewPath && (
        <div className="flex min-h-0 flex-1 flex-col bg-zinc-950">
          <div className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3">
            <button
              type="button"
              onClick={() => setPreviewPath(null)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <ArrowLeft size={12} /> Back
            </button>
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold text-zinc-100" title={previewPath}>
              {previewPath.split(/[\\/]/).pop()}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(previewPath);
                  notify("Copied path");
                }}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                title="Copy path"
              >
                <Copy size={12} />
              </button>
              {!previewImg && !previewError && previewText !== previewSaved && (
                <button
                  type="button"
                  onClick={() => {
                    invoke("write_file_text", { path: previewPath, content: previewText })
                      .then(() => {
                        setPreviewSaved(previewText);
                        onRefreshGit();
                        notify("Saved file");
                      })
                      .catch((e) => notify(String(e)));
                  }}
                  className="inline-flex items-center gap-1 rounded bg-accent-600 px-2 py-1 text-[10.5px] font-medium text-white hover:bg-accent-500"
                >
                  <Save size={11} /> Save
                </button>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {previewLoading ? (
              <div className="flex h-full items-center justify-center gap-2 text-zinc-400">
                <Loader2 size={13} className="animate-spin text-accent-400" /> Loading…
              </div>
            ) : previewError ? (
              <div className="p-4 text-[11px] text-rose-300">{previewError}</div>
            ) : previewImg ? (
              <div className="flex h-full items-center justify-center p-4">
                <img
                  src={previewImg}
                  alt={previewPath}
                  className="max-h-full max-w-full rounded-lg border border-zinc-800 object-contain"
                />
              </div>
            ) : (
              <textarea
                value={previewText}
                onChange={(e) => setPreviewText(e.target.value)}
                spellCheck={false}
                className="h-full min-h-[400px] w-full resize-none bg-zinc-950 p-3 font-mono text-[11px] leading-[1.6] text-zinc-200 outline-none"
              />
            )}
          </div>
        </div>
      )}
      {!previewPath && (
      <>
      <div className="flex shrink-0 overflow-x-auto border-b border-zinc-800/80 px-1 text-[10px]">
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
            onClick={() => onTabChange(id)}
            className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1.5 py-2 font-medium transition ${
              inspectorTab === id
                ? "border-accent-500 text-zinc-100"
                : "border-transparent text-zinc-500 hover:text-zinc-200"
            }`}
          >
            <Icon size={10} className="shrink-0" /> <span>{lbl}</span>
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {inspectorTab === "files" && (
          <div className="space-y-3">
            {/* Sub-toggle: Changes | File Tree */}
            <div className="flex items-center gap-1 rounded-lg bg-zinc-950 p-0.5 text-[10.5px]">
              <button
                onClick={() => setFilesMode("changes")}
                className={`flex-1 rounded-md py-1 font-medium transition ${
                  filesMode === "changes"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                Changes ({changedFiles.length > 0 ? changedFiles.length : toolEditedFiles.length})
              </button>
              <button
                onClick={() => setFilesMode("tree")}
                className={`flex-1 rounded-md py-1 font-medium transition ${
                  filesMode === "tree"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                Explore
              </button>
            </div>

            {filesMode === "tree" ? (
              <div className="space-y-1.5">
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
                <div className="space-y-1.5">
                  {[
                    {
                      label: "Review in PushPull",
                      keys: "CTRL ALT R",
                      icon: FolderGit2,
                      run: () =>
                        invoke("open_target", { target: session.cwd, kind: "pushpull" }).catch(
                          (e) => notify(String(e))
                        ),
                    },
                    {
                      label: "Terminal",
                      keys: "CTRL ALT T",
                      icon: Terminal,
                      run: () =>
                        invoke("open_target", { target: session.cwd, kind: "terminal" }).catch(
                          (e) => notify(String(e))
                        ),
                    },
                    {
                      label: "New Worktree",
                      keys: "CTRL ALT W",
                      icon: GitBranch,
                      run: onIsolateWorktree,
                    },
                  ].map((a) => {
                    const Icon = a.icon;
                    return (
                      <button
                        key={a.label}
                        onClick={a.run}
                        className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/80 px-2.5 py-2 text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
                      >
                        <span className="flex items-center gap-2">
                          <Icon size={12} className="text-zinc-500" />
                          {a.label}
                        </span>
                        <kbd className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500">
                          {a.keys}
                        </kbd>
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
                          {!isUntracked && (
                            <button
                              type="button"
                              onClick={() => {
                                if (
                                  !window.confirm(
                                    `Discard all uncommitted changes to "${rel}"? This cannot be undone.`
                                  )
                                ) {
                                  return;
                                }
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
                              className="hidden shrink-0 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400 group-hover:inline-flex"
                              title="Discard changes"
                            >
                              <RotateCcw size={10} />
                            </button>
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
                      className="w-full rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 outline-none focus:border-accent-500"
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
                    <DiffView diff={fileDiff} wrap={wrapDiffs} />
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
                        navigator.clipboard.writeText(art.text);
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

        {inspectorTab === "preview" && (
          <div className="flex h-full min-h-[420px] flex-col gap-2">
            <div className="flex items-center gap-1.5">
              <input
                value={previewUrl}
                onChange={(e) => setPreviewUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") setPreviewFrameKey((k) => k + 1);
                }}
                placeholder="http://localhost:5173"
                className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[10.5px] text-zinc-200 outline-none focus:border-accent-500"
              />
              <button
                type="button"
                onClick={() => setPreviewFrameKey((k) => k + 1)}
                className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 hover:text-zinc-100"
                title="Reload preview"
              >
                <RefreshCw size={11} />
              </button>
              <button
                type="button"
                onClick={() =>
                  invoke("open_target", { target: previewUrl, kind: "browser" }).catch((e) =>
                    notify(String(e))
                  )
                }
                className="rounded-md border border-zinc-800 bg-zinc-900 p-1 text-zinc-400 hover:text-zinc-100"
                title="Open in default browser"
              >
                <ExternalLink size={11} />
              </button>
            </div>
            <iframe
              key={previewFrameKey}
              src={previewUrl}
              title="Localhost preview"
              className="min-h-[360px] w-full flex-1 rounded-lg border border-zinc-800 bg-white"
            />
            <div className="text-[10px] text-zinc-500">
              Sites that send X-Frame-Options can be opened via the browser button above.
            </div>
          </div>
        )}

        {inspectorTab === "tokens" && (
          <div className="space-y-1.5">
            {[
              [
                "Est. Cost",
                formatUsd(
                  estimateCostUsd(
                    session.model,
                    session.inputTokens,
                    session.outputTokens,
                    session.cachedTokens ?? 0
                  )
                ),
              ],
              ["Input", session.inputTokens.toLocaleString()],
              [
                "Cached",
                (session.cachedTokens ?? 0) > 0
                  ? `${(session.cachedTokens ?? 0).toLocaleString()} (${Math.min(
                      100,
                      Math.round(
                        ((session.cachedTokens ?? 0) / Math.max(1, session.inputTokens)) * 100
                      )
                    )}%)`
                  : "—",
              ],
              ["Output", session.outputTokens.toLocaleString()],
              [
                "Thinking",
                (session.thinkingTokens ?? 0) > 0
                  ? (session.thinkingTokens ?? 0).toLocaleString()
                  : "—",
              ],
              ["Session Total", totalTokens.toLocaleString()],
              [
                "Last turn",
                session.lastDurationMs > 0
                  ? `${(session.lastDurationMs / 1000).toFixed(1)}s`
                  : "—",
              ],
              [
                "CLI Session",
                session.providerSessionId ? `${session.providerSessionId.slice(0, 12)}…` : "New",
              ],
            ].map(([k, v]) => (
              <div
                key={k}
                className="flex items-center justify-between rounded-lg bg-zinc-950 px-3 py-2"
              >
                <span className="text-zinc-400">{k}</span>
                <span className="font-mono font-semibold text-zinc-100">{v}</span>
              </div>
            ))}
          </div>
        )}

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
                          <button
                            type="button"
                            onClick={() => {
                              if (!window.confirm(`Merge branch "${wt.branch}" into the current workspace?`)) return;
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
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (!window.confirm(`Remove worktree "${wt.branch || wt.path}"?`)) return;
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
                        >
                          <Trash2 size={11} />
                        </button>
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
};
