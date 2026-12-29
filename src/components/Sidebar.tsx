import React from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Folder,
  FolderOpen,
  GitBranch,
  Loader2,
  PanelLeftClose,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  X,
} from "lucide-react";
import type { AgentSession, AgentStatus, ProviderId } from "../types";

export const PROVIDER_META: Record<ProviderId, { label: string; dot: string }> = {
  agy: { label: "Antigravity", dot: "bg-emerald-400" },
  claude: { label: "Claude Code", dot: "bg-amber-400" },
  codex: { label: "Codex", dot: "bg-sky-400" },
  opencode: { label: "OpenCode", dot: "bg-violet-400" },
  gemini: { label: "Gemini CLI", dot: "bg-cyan-400" },
  aider: { label: "Aider", dot: "bg-rose-400" },
  cursor: { label: "Cursor", dot: "bg-indigo-400" },
  copilot: { label: "GitHub Copilot", dot: "bg-teal-400" },
  kiro: { label: "Kiro", dot: "bg-fuchsia-400" },
};

export function getProviderMeta(pid: string): { label: string; dot: string } {
  const known = PROVIDER_META[pid as ProviderId];
  if (known) return known;
  if (pid.startsWith("byok:")) {
    return { label: "BYOK API", dot: "bg-lime-400" };
  }
  return { label: pid, dot: "bg-zinc-400" };
}

function folderLabel(p: string): string {
  const clean = p.replace(/[\\/]+$/, "");
  return clean.split(/[\\/]/).pop() || clean;
}

function relativeTime(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

interface Props {
  agents: AgentStatus[];
  workspaces: string[];
  sessions: AgentSession[];
  activeSession: AgentSession | null;
  activeId: string | null;
  overlay: "none" | "accounts" | "extensions" | "guide" | "settings";
  sessionQuery: string;
  sidebarMode: "status" | "project";
  renamingId: string | null;
  renameDraft: string;
  statusBuckets: { key: string; label: string; items: AgentSession[] }[];
  groupedSessions: [string, AgentSession[]][];
  onQueryChange: (q: string) => void;
  onModeChange: (m: "status" | "project") => void;
  onNewSession: (provider: ProviderId, cwdOverride?: string) => void;
  onSelectSession: (id: string) => void;
  onRenameStart: (id: string, currentTitle: string) => void;
  onRenameChange: (v: string) => void;
  onRenameCommit: (id: string, nextTitle: string) => void;
  onRenameCancel: () => void;
  onCloseSession: (id: string) => void;
  onCollapseSidebar: () => void;
  onSelectWorkspace: (path: string) => void;
  onAddWorkspace: () => void;
  onIsolateWorktree: () => void;
  onToggleOverlay: (view: "accounts" | "extensions" | "guide" | "settings") => void;
}

export const Sidebar: React.FC<Props> = ({
  workspaces,
  activeSession,
  activeId,
  overlay,
  sessionQuery,
  sidebarMode,
  renamingId,
  renameDraft,
  statusBuckets,
  groupedSessions,
  onQueryChange,
  onModeChange,
  onNewSession,
  onSelectSession,
  onRenameStart,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onCloseSession,
  onCollapseSidebar,
  onSelectWorkspace,
  onAddWorkspace,
  onIsolateWorktree,
  onToggleOverlay,
}) => {
  const [wsOpen, setWsOpen] = React.useState(false);
  const [expandedProjects, setExpandedProjects] = React.useState<Record<string, boolean>>({});
  const renderRow = (s: AgentSession) => {
    const isActive = s.id === activeId;
    const isRenaming = renamingId === s.id;
    return (
      <div
        key={s.id}
        onClick={() => {
          onSelectSession(s.id);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onRenameStart(s.id, s.title);
        }}
        className={`group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] transition ${
          isActive
            ? "bg-zinc-800/90 text-zinc-100"
            : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        }`}
        title="Double-click to rename"
      >
        {s.status === "running" ? (
          <Loader2 size={11} className="shrink-0 animate-spin text-accent-400" />
        ) : (
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              s.status === "error" ? "bg-rose-400" : getProviderMeta(s.provider).dot
            }`}
          />
        )}
        {isRenaming ? (
          <input
            autoFocus
            value={renameDraft}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => onRenameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onRenameCommit(s.id, renameDraft.trim() || s.title);
              if (e.key === "Escape") onRenameCancel();
            }}
            onBlur={() => onRenameCommit(s.id, renameDraft.trim() || s.title)}
            className="min-w-0 flex-1 rounded bg-zinc-950 px-1.5 py-0.5 text-[11.5px] text-zinc-100 outline-none ring-1 ring-accent-500"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate">{s.title}</span>
        )}
        {s.pinned && !isRenaming && <Pin size={9} className="shrink-0 text-accent-400/80" />}
        {s.queue.length > 0 && !isRenaming && (
          <span className="shrink-0 rounded bg-amber-500/20 px-1 font-mono text-[9px] text-amber-300">
            {s.queue.length}
          </span>
        )}
        {!isRenaming && (
          <span className="shrink-0 font-mono text-[9.5px] text-zinc-600 group-hover:hidden">
            {relativeTime(s.updatedAt ?? s.createdAt)}
          </span>
        )}
        {!isRenaming && (
          <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onRenameStart(s.id, s.title);
              }}
              className="rounded p-0.5 text-zinc-500 transition hover:text-zinc-200"
              aria-label="Rename session"
              title="Rename"
            >
              <Pencil size={10} />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                invoke("stop_session", { sessionId: s.id }).catch(() => {});
                onCloseSession(s.id);
              }}
              className="rounded p-0.5 text-zinc-500 transition hover:text-rose-400"
              aria-label="Close session"
              title="Close"
            >
              <X size={11} />
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col border-r border-zinc-800/70 bg-zinc-900/35 select-none">
      {/* Full-height Sidebar Brand Header (starts from very top!) */}
      <div className="flex h-[48px] shrink-0 items-center justify-between border-b border-zinc-800/70 px-3">
        <span className="text-[13.5px] font-semibold tracking-tight text-zinc-100">
          Handoff
        </span>
        <button
          type="button"
          onClick={onCollapseSidebar}
          className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
          title="Close sidebar"
        >
          <PanelLeftClose size={14} />
        </button>
      </div>

      <div className="space-y-2 p-2.5">
        <button
          onClick={() => onNewSession(activeSession?.provider ?? "claude")}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white"
        >
          <Plus size={13} strokeWidth={2.5} /> New session
        </button>

        {/* Search + group toggle */}
        <div className="flex items-center gap-1 rounded-lg border border-zinc-800/80 bg-zinc-950 px-2 py-1">
          <Search size={11} className="shrink-0 text-zinc-500" />
          <input
            value={sessionQuery}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Filter sessions…"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none placeholder:text-zinc-600"
          />
          {sessionQuery && (
            <button
              onClick={() => onQueryChange("")}
              className="text-zinc-500 hover:text-zinc-200"
            >
              <X size={10} />
            </button>
          )}
        </div>

        <div className="flex rounded-md bg-zinc-950 p-0.5 text-[10px]">
          {(["status", "project"] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => onModeChange(mode)}
              className={`flex-1 rounded py-1 font-medium capitalize transition ${
                sidebarMode === mode
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {mode === "status" ? "Activity" : "Workspaces"}
            </button>
          ))}
        </div>
      </div>

      {/* Session list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {sidebarMode === "status" ? (
          <div className="space-y-3">
            {statusBuckets.map((b) => (
              <div key={b.key} className="space-y-0.5">
                <div className="px-2 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  {b.label}
                </div>
                {b.items.map(renderRow)}
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            {(() => {
              const allCwds = new Set<string>(workspaces);
              for (const [cwd] of groupedSessions) allCwds.add(cwd);
              return Array.from(allCwds).map((cwd) => {
                const match = groupedSessions.find(([k]) => k === cwd);
                const list = match ? match[1] : [];
                return (
                  <div key={cwd} className="space-y-0.5">
                    <div
                      className="group/hdr flex items-center justify-between gap-1 px-2 pb-0.5 text-[10.5px] font-medium text-zinc-400"
                      title={cwd}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <Folder size={11} className="shrink-0 text-zinc-500" />
                        <span className="truncate">{folderLabel(cwd)}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onNewSession(activeSession?.provider ?? "agy", cwd)}
                        className="rounded p-0.5 text-zinc-500 opacity-0 transition hover:bg-zinc-800 hover:text-zinc-100 group-hover/hdr:opacity-100"
                        title={`New session in ${folderLabel(cwd)}`}
                      >
                        <Plus size={11} />
                      </button>
                    </div>
                    {(() => {
                      if (list.length === 0) {
                        return (
                          <div className="px-6 py-1 text-[10.5px] text-zinc-600">
                            No sessions yet
                          </div>
                        );
                      }
                      const LIMIT = 5;
                      const isExpanded = Boolean(expandedProjects[cwd]) || Boolean(sessionQuery.trim());
                      const shown = isExpanded ? list : list.slice(0, LIMIT);
                      const hiddenCount = list.length - shown.length;
                      return (
                        <>
                          {shown.map(renderRow)}
                          {hiddenCount > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedProjects((p) => ({ ...p, [cwd]: true }))
                              }
                              className="w-full rounded-md px-6 py-1 text-left text-[10.5px] font-medium text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
                            >
                              Show {hiddenCount} More
                            </button>
                          )}
                          {isExpanded && list.length > LIMIT && !sessionQuery.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedProjects((p) => ({ ...p, [cwd]: false }))
                              }
                              className="w-full rounded-md px-6 py-1 text-left text-[10.5px] text-zinc-600 transition hover:bg-zinc-900 hover:text-zinc-300"
                            >
                              Show less
                            </button>
                          )}
                        </>
                      );
                    })()}
                  </div>
                );
              });
            })()}
          </div>
        )}
        {statusBuckets.length === 0 && (
          <div className="px-3 py-8 text-center text-[11px] text-zinc-500">
            No matching sessions
          </div>
        )}
      </div>

      {/* Bottom Workspace Switcher + Nav */}
      <div className="space-y-1 border-t border-zinc-800/70 p-2 text-[11.5px]">
        {activeSession && (
          <div className="relative flex items-center gap-1 px-1 pb-1">
            <button
              onClick={() => setWsOpen((v) => !v)}
              className="flex flex-1 items-center gap-1.5 rounded-md bg-zinc-950/80 px-2 py-1.5 text-left text-[11px] text-zinc-300 ring-1 ring-zinc-800/80 hover:bg-zinc-800/60 hover:text-zinc-100"
              title={`Workspace: ${activeSession.cwd}`}
            >
              <FolderOpen size={12} className="shrink-0 text-accent-400/80" />{" "}
              <span className="truncate font-medium">{folderLabel(activeSession.cwd)}</span>
            </button>
            <button
              onClick={onAddWorkspace}
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100"
              title="Add project / folder"
            >
              <Plus size={12} />
            </button>
            <button
              onClick={onIsolateWorktree}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800/60 hover:text-accent-300"
              title="Isolate session in new git worktree"
            >
              <GitBranch size={12} />
            </button>

            {wsOpen && (
              <div className="absolute bottom-full left-0 right-0 z-[90] mb-1.5 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900 p-1 shadow-2xl">
                <div className="px-2 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                  Projects
                </div>
                <div className="max-h-48 overflow-y-auto">
                  {(workspaces.includes(activeSession.cwd)
                    ? workspaces
                    : [activeSession.cwd, ...workspaces]
                  ).map((ws) => (
                    <button
                      key={ws}
                      onClick={() => {
                        onSelectWorkspace(ws);
                        setWsOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11px] transition ${
                        ws === activeSession.cwd
                          ? "bg-zinc-800 font-medium text-zinc-100"
                          : "text-zinc-300 hover:bg-zinc-800/60"
                      }`}
                      title={ws}
                    >
                      <Folder size={11} className="shrink-0 text-zinc-500" />
                      <span className="truncate">{folderLabel(ws)}</span>
                    </button>
                  ))}
                </div>
                <div className="my-1 border-t border-zinc-800" />
                <button
                  onClick={() => {
                    setWsOpen(false);
                    onAddWorkspace();
                  }}
                  className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium text-accent-400 hover:bg-zinc-800"
                >
                  <Plus size={12} /> Add project / folder…
                </button>
              </div>
            )}
          </div>
        )}
        <button
          onClick={() => onToggleOverlay("settings")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
            overlay === "settings" ||
            overlay === "accounts" ||
            overlay === "extensions" ||
            overlay === "guide"
              ? "bg-zinc-800 text-zinc-100"
              : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
          }`}
        >
          <Settings size={13} /> Settings
        </button>
      </div>
    </aside>
  );
};
