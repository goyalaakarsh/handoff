import React from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Blocks,
  BookOpen,
  Folder,
  FolderOpen,
  GitBranch,
  Loader2,
  Pin,
  Plus,
  Search,
  Settings,
  Users,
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
  onRenameChange: (v: string) => void;
  onRenameCommit: (id: string, nextTitle: string) => void;
  onRenameCancel: () => void;
  onCloseSession: (id: string) => void;
  onSelectWorkspace: (path: string) => void;
  onAddWorkspace: () => void;
  onIsolateWorktree: () => void;
  onToggleOverlay: (view: "accounts" | "extensions" | "guide" | "settings") => void;
}

export const Sidebar: React.FC<Props> = ({
  agents,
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
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onCloseSession,
  onSelectWorkspace,
  onAddWorkspace,
  onIsolateWorktree,
  onToggleOverlay,
}) => {
  const [wsOpen, setWsOpen] = React.useState(false);
  const renderRow = (s: AgentSession) => {
    const isActive = s.id === activeId;
    const isRenaming = renamingId === s.id;
    return (
      <div
        key={s.id}
        onClick={() => {
          onSelectSession(s.id);
        }}
        className={`group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[11.5px] transition ${
          isActive
            ? "bg-zinc-800/90 text-zinc-100"
            : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        }`}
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
          <button
            onClick={(e) => {
              e.stopPropagation();
              invoke("stop_session", { sessionId: s.id }).catch(() => {});
              onCloseSession(s.id);
            }}
            className="hidden shrink-0 text-zinc-500 transition hover:text-rose-400 group-hover:inline-flex"
            aria-label="Close session"
          >
            <X size={11} />
          </button>
        )}
      </div>
    );
  };

  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-800/70 bg-zinc-900/35 select-none">
      <div className="space-y-2 p-2.5">
        <button
          onClick={() => onNewSession(activeSession?.provider ?? "claude")}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-zinc-100 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:bg-white"
        >
          <Plus size={13} strokeWidth={2.5} /> New session
        </button>

        {/* Quick-launch pills (installed CLIs first, clean compact grid) */}
        <div className="flex flex-wrap gap-1">
          {(() => {
            const allPids: ProviderId[] = [
              "claude",
              "opencode",
              "codex",
              "agy",
              "gemini",
              "aider",
              "cursor",
              "copilot",
              "kiro",
            ];
            const installed = allPids.filter((id) => agents.find((a) => a.id === id)?.installed);
            const shown = installed.length >= 2 ? installed : allPids.slice(0, 6);
            const shortMap: Record<ProviderId, string> = {
              claude: "CC",
              opencode: "OC",
              codex: "CX",
              agy: "AG",
              gemini: "GM",
              aider: "AI",
              cursor: "CR",
              copilot: "GH",
              kiro: "KR",
            };
            return shown.map((pid) => {
              const st = agents.find((a) => a.id === pid);
              return (
                <button
                  key={pid}
                  onClick={() => onNewSession(pid)}
                  className="flex min-w-[44px] flex-1 items-center justify-center gap-1 rounded-md border border-zinc-800/90 bg-zinc-950/70 px-1.5 py-1 text-[10px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
                  title={`New ${PROVIDER_META[pid].label} session (${st?.installed ? "Installed" : "Not installed"})`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      st?.installed ? PROVIDER_META[pid].dot : "bg-zinc-700"
                    }`}
                  />
                  {shortMap[pid]}
                </button>
              );
            });
          })()}
        </div>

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
                    {list.length > 0 ? (
                      list.map(renderRow)
                    ) : (
                      <div className="px-6 py-1 text-[10.5px] text-zinc-600">
                        No sessions yet
                      </div>
                    )}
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
          onClick={() => onToggleOverlay("accounts")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
            overlay === "accounts"
              ? "bg-zinc-800 text-zinc-100"
              : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
          }`}
        >
          <Users size={13} /> Accounts & Auth
        </button>
        <button
          onClick={() => onToggleOverlay("extensions")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
            overlay === "extensions"
              ? "bg-zinc-800 text-zinc-100"
              : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
          }`}
        >
          <Blocks size={13} /> MCP & Skills
        </button>
        <button
          onClick={() => onToggleOverlay("guide")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
            overlay === "guide"
              ? "bg-zinc-800 text-zinc-100"
              : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
          }`}
        >
          <BookOpen size={13} /> Prompts & Guide
        </button>
        <button
          onClick={() => onToggleOverlay("settings")}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
            overlay === "settings"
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
