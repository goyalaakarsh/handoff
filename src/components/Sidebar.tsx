import React from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Clock,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  Split,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { AgentSession, AgentStatus, ProviderId } from "../types";
import { getCurrentZoom } from "../zoom";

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

import {
  DEFAULT_SIDEBAR_W,
  MAX_SIDEBAR_W,
  MIN_SIDEBAR_W,
} from "../hooks/useLayoutBudget";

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
  isOverlayDrawer?: boolean;
  maxAllowedWidth?: number;
  onWidthChange?: (w: number) => void;
  onQueryChange: (q: string) => void;
  onModeChange: (m: "status" | "project") => void;
  onNewSession: (provider: ProviderId, cwdOverride?: string) => void;
  onSelectSession: (id: string) => void;
  onRenameStart: (id: string, currentTitle: string) => void;
  onRenameChange: (v: string) => void;
  onRenameCommit: (id: string, nextTitle: string) => void;
  onRenameCancel: () => void;
  onCloseSession: (id: string) => void;
  onArchiveSession?: (id: string) => void;
  onTogglePin?: (id: string) => void;
  onForkSession?: (session: AgentSession) => void;
  showArchived?: boolean;
  onToggleShowArchived?: () => void;
  onCollapseSidebar: () => void;
  onSelectWorkspace: (path: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace?: (path: string) => void;
  onReorderWorkspaces: (next: string[]) => void;
  onIsolateWorktree: () => void;
  onToggleOverlay: (view: "accounts" | "extensions" | "guide" | "settings") => void;
}

export const Sidebar: React.FC<Props> = React.memo(({
  workspaces,
  activeSession,
  activeId,
  sessionQuery,
  sidebarMode,
  renamingId,
  renameDraft,
  statusBuckets,
  groupedSessions,
  isOverlayDrawer = false,
  maxAllowedWidth = MAX_SIDEBAR_W,
  onWidthChange,
  onQueryChange,
  onModeChange,
  onNewSession,
  onSelectSession,
  onRenameStart,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onCloseSession,
  onArchiveSession,
  onTogglePin,
  onForkSession,
  showArchived = false,
  onToggleShowArchived,
  onAddWorkspace,
  onRemoveWorkspace,
  onReorderWorkspaces,
}) => {
  const [expandedProjects, setExpandedProjects] = React.useState<Record<string, boolean>>({});
  const [collapsedProjects, setCollapsedProjects] = React.useState<Record<string, boolean>>(() => {
    try {
      const r = localStorage.getItem("ho_collapsed_projects_v1");
      return r ? JSON.parse(r) : {};
    } catch {
      return {};
    }
  });
  const [draggedWs, setDraggedWs] = React.useState<string | null>(null);
  const [dragOverWs, setDragOverWs] = React.useState<string | null>(null);
  const [rowMenuState, setRowMenuState] = React.useState<{ id: string; x: number; y: number } | null>(null);
  const [projMenuState, setProjMenuState] = React.useState<{ cwd: string; x: number; y: number } | null>(null);
  const [hoverPreview, setHoverPreview] = React.useState<{ session: AgentSession; x: number; y: number } | null>(null);
  const hoverTimerRef = React.useRef<number | null>(null);
  const rowMenuRef = React.useRef<HTMLDivElement>(null);
  const projMenuRef = React.useRef<HTMLDivElement>(null);

  const clearHoverPreview = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverPreview(null);
  };

  const scheduleHoverPreview = (session: AgentSession, el: HTMLElement) => {
    clearHoverPreview();
    if (rowMenuState || projMenuState || renamingId) return;
    hoverTimerRef.current = window.setTimeout(() => {
      const z = getCurrentZoom() || 1;
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth / z;
      const vh = window.innerHeight / z;
      const cardW = 264;
      const cardH = 128;
      const x = Math.min(Math.max(8, r.right / z + 12), vw - cardW - 8);
      const y = Math.min(Math.max(8, r.top / z - 8), vh - cardH - 12);
      setHoverPreview({ session, x, y });
    }, 380);
  };
  const [filterMenuOpen, setFilterMenuOpen] = React.useState(false);
  const [onlyStarred, setOnlyStarred] = React.useState(false);
  const filterMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!rowMenuState && !projMenuState) return;
    const onDown = (e: MouseEvent) => {
      if (rowMenuState && rowMenuRef.current && !rowMenuRef.current.contains(e.target as Node)) {
        setRowMenuState(null);
      }
      if (projMenuState && projMenuRef.current && !projMenuRef.current.contains(e.target as Node)) {
        setProjMenuState(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setRowMenuState(null);
        setProjMenuState(null);
      }
    };
    const onScroll = () => {
      setRowMenuState(null);
      setProjMenuState(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [rowMenuState, projMenuState]);

  const openRowMenuAt = (id: string, rect: DOMRect) => {
    const z = getCurrentZoom() || 1;
    const vw = window.innerWidth / z;
    const vh = window.innerHeight / z;
    const menuW = 160;
    const menuH = 195;
    const x = Math.min(Math.max(8, rect.right / z - menuW), vw - menuW - 8);
    const below = rect.bottom / z + 4;
    const y = below + menuH > vh - 8 ? Math.max(8, rect.top / z - menuH - 4) : below;
    setProjMenuState(null);
    setRowMenuState({ id, x, y });
  };

  const openProjMenuAt = (cwd: string, rect: DOMRect) => {
    const z = getCurrentZoom() || 1;
    const vw = window.innerWidth / z;
    const vh = window.innerHeight / z;
    const menuW = 176;
    const menuH = 185;
    const x = Math.min(Math.max(8, rect.right / z - menuW), vw - menuW - 8);
    const below = rect.bottom / z + 4;
    const y = below + menuH > vh - 8 ? Math.max(8, rect.top / z - menuH - 4) : below;
    setRowMenuState(null);
    setProjMenuState({ cwd, x, y });
  };

  React.useEffect(() => {
    try {
      localStorage.setItem("ho_collapsed_projects_v1", JSON.stringify(collapsedProjects));
    } catch {
      /* ignore */
    }
  }, [collapsedProjects]);

  React.useEffect(() => {
    if (!filterMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filterMenuRef.current && !filterMenuRef.current.contains(e.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [filterMenuOpen]);
  const renderRow = (s: AgentSession) => {
    const isActive = s.id === activeId;
    const isRenaming = renamingId === s.id;
    return (
      <div
        key={s.id}
        role="button"
        tabIndex={isRenaming ? -1 : 0}
        aria-current={isActive ? "true" : undefined}
        onClick={() => {
          clearHoverPreview();
          onSelectSession(s.id);
        }}
        onMouseEnter={(e) => scheduleHoverPreview(s, e.currentTarget)}
        onMouseLeave={clearHoverPreview}
        onKeyDown={(e) => {
          if (isRenaming) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectSession(s.id);
          }
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onRenameStart(s.id, s.title);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const z = getCurrentZoom() || 1;
          const vw = window.innerWidth / z;
          const vh = window.innerHeight / z;
          const x = Math.min(e.clientX / z, vw - 168);
          const y = e.clientY / z + 195 > vh ? Math.max(8, e.clientY / z - 195) : e.clientY / z;
          setProjMenuState(null);
          setRowMenuState({ id: s.id, x, y });
        }}
        className={`group flex h-[30px] cursor-pointer items-center gap-2 rounded-lg px-2 text-[11.5px] transition-colors ${
          isActive
            ? "bg-zinc-800 text-zinc-100"
            : "text-zinc-400 hover:bg-zinc-800/45 hover:text-zinc-200"
        }`}
      >
        {s.status === "running" ? (
          <Loader2
            size={12}
            className="shrink-0 animate-spin text-accent-400"
            aria-label="Running"
          />
        ) : s.status === "error" ? (
          <AlertCircle
            size={12}
            className="shrink-0 text-rose-400"
            aria-label="Needs attention"
          />
        ) : s.queue.length > 0 ? (
          <Clock
            size={12}
            className="shrink-0 animate-pulse text-amber-400"
            aria-label="Queued"
          />
        ) : s.messages.length > 0 ? (
          <CheckCircle2
            size={12}
            className={`shrink-0 ${isActive ? "text-emerald-400" : "text-zinc-500"}`}
            aria-label="Completed"
          />
        ) : (
          <MessageSquare
            size={11}
            className="shrink-0 text-zinc-600"
            aria-label="New chat"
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
        {s.pinned && !isRenaming && (
          <Star
            size={10}
            className="shrink-0 fill-amber-400 text-amber-400 group-hover:hidden group-focus-within:hidden"
            aria-label="Starred"
          />
        )}
        {s.queue.length > 0 && !isRenaming && (
          <span className="shrink-0 rounded bg-amber-500/20 px-1 font-mono text-[9px] text-amber-300">
            {s.queue.length}
          </span>
        )}
        {!isRenaming && (
          <span className="shrink-0 font-mono text-[11px] text-zinc-500 group-hover:hidden group-focus-within:hidden">
            {relativeTime(s.updatedAt ?? s.createdAt)}
          </span>
        )}
        {!isRenaming && onTogglePin && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(s.id);
            }}
            aria-label={s.pinned ? "Unstar chat" : "Star chat"}
            title={s.pinned ? "Unstar chat (Ctrl+D)" : "Star chat (Ctrl+D)"}
            className={`hidden h-5 w-5 shrink-0 items-center justify-center rounded transition-colors hover:bg-zinc-700/70 group-hover:flex group-focus-within:flex ${
              s.pinned ? "text-amber-400" : "text-zinc-500 hover:text-amber-300"
            }`}
          >
            <Star size={11} className={s.pinned ? "fill-amber-400" : ""} />
          </button>
        )}
        {!isRenaming && (
          <div
            className={`relative h-5 w-5 shrink-0 items-center justify-center ${
              rowMenuState?.id === s.id ? "flex" : "hidden group-hover:flex group-focus-within:flex"
            }`}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (rowMenuState?.id === s.id) {
                  setRowMenuState(null);
                } else {
                  openRowMenuAt(s.id, e.currentTarget.getBoundingClientRect());
                }
              }}
              className={`flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-zinc-700/70 hover:text-zinc-100 ${
                rowMenuState?.id === s.id ? "bg-zinc-700/70 text-zinc-100" : ""
              }`}
              aria-label="Session options"
            >
              <MoreHorizontal size={13} />
            </button>
          </div>
        )}
      </div>
    );
  };

  const [sidebarWidth, setSidebarWidth] = React.useState<number>(() => {
    try {
      const n = parseInt(localStorage.getItem("ho_sidebar_w_v1") || String(DEFAULT_SIDEBAR_W), 10);
      return Number.isFinite(n)
        ? Math.min(MAX_SIDEBAR_W, Math.max(MIN_SIDEBAR_W, n))
        : DEFAULT_SIDEBAR_W;
    } catch {
      return DEFAULT_SIDEBAR_W;
    }
  });
  const effectiveSidebarW = Math.min(maxAllowedWidth, Math.max(MIN_SIDEBAR_W, sidebarWidth));
  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const z = getCurrentZoom() || 1;
    const startX = e.clientX;
    const startW = effectiveSidebarW;
    let latest = startW;
    const onMove = (ev: MouseEvent) => {
      const delta = (ev.clientX - startX) / z;
      latest = Math.min(maxAllowedWidth, Math.max(MIN_SIDEBAR_W, Math.round(startW + delta)));
      setSidebarWidth(latest);
      onWidthChange?.(latest);
    };
    const onUp = () => {
      try {
        localStorage.setItem("ho_sidebar_w_v1", String(latest));
      } catch {
        /* ignore */
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const resetSidebarWidth = () => {
    const next = Math.min(maxAllowedWidth, DEFAULT_SIDEBAR_W);
    setSidebarWidth(next);
    onWidthChange?.(next);
    try {
      localStorage.setItem("ho_sidebar_w_v1", String(next));
    } catch {
      /* ignore */
    }
  };

  return (
    <aside
      style={{ width: effectiveSidebarW }}
      className={`@container flex h-full shrink-0 flex-col border-r border-zinc-800/70 select-none ${
        isOverlayDrawer
          ? "fixed inset-y-0 left-0 z-[60] bg-zinc-950/98 shadow-2xl backdrop-blur-sm"
          : "relative bg-zinc-900/35"
      }`}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar (double-click to reset)"
        title="Drag to resize · Double-click to reset"
        onMouseDown={startSidebarResize}
        onDoubleClick={resetSidebarWidth}
        className="group/sbres absolute inset-y-0 -right-1 z-20 flex w-2 cursor-col-resize items-center justify-center"
      >
        <span className="h-full w-[1px] bg-transparent transition-colors group-hover/sbres:w-[2px] group-hover/sbres:bg-zinc-500/70" />
      </div>
      {/* Prominent New Session + Search + Group toggle */}
      <div className="space-y-2 p-2.5">
        <button
          onClick={() => onNewSession(activeSession?.provider ?? "claude")}
          title="New session (Ctrl+Shift+N)"
          className="group/new flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-zinc-100 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 transition hover:opacity-90"
        >
          <Plus size={13} strokeWidth={2.5} className="shrink-0" />
          <span className="whitespace-nowrap">New session</span>
          <kbd className="ml-auto hidden rounded bg-zinc-950/15 px-1 py-0.5 font-mono text-[9px] font-medium text-zinc-950/70 @[250px]:inline-flex">
            ^⇧N
          </kbd>
        </button>

        {/* Search + group toggle */}
        <div className="flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/90 px-2.5 py-1.5 transition focus-within:border-zinc-500 focus-within:ring-1 focus-within:ring-zinc-500/35">
          <Search size={12} className="shrink-0 text-zinc-500" />
          <input
            value={sessionQuery}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Filter sessions…"
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-200 outline-none focus:outline-none focus-visible:outline-none placeholder:text-zinc-500"
          />
          {sessionQuery && (
            <button
              type="button"
              onClick={() => onQueryChange("")}
              aria-label="Clear filter"
              className="text-zinc-500 hover:text-zinc-200"
            >
              <X size={10} />
            </button>
          )}
        </div>

        <div className="flex rounded-lg border border-zinc-800 bg-zinc-950/80 p-0.5 text-[11px]">
          {(["status", "project"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onModeChange(mode)}
              className={`flex-1 rounded-md py-1.5 font-medium transition ${
                sidebarMode === mode
                  ? "bg-zinc-700/90 text-zinc-100 shadow-sm ring-1 ring-zinc-600/50"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {mode === "status" ? "Activity" : "Workspaces"}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setOnlyStarred((v) => !v)}
            aria-pressed={onlyStarred}
            title="Show starred chats only"
            className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
              onlyStarred
                ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Star size={11} className={onlyStarred ? "fill-amber-400" : ""} />
          </button>
        </div>
      </div>

      {/* Session list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {onlyStarred ? (
          <div className="space-y-0.5">
            <div className="px-2 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-amber-400/90">
              Starred
            </div>
            {groupedSessions.flatMap(([, list]) => list).filter((x) => x.pinned).length === 0 ? (
              <div className="px-2 py-4 text-center text-[11px] text-zinc-500">
                No starred chats yet. Click the star icon or press Ctrl+D.
              </div>
            ) : (
              groupedSessions
                .flatMap(([, list]) => list)
                .filter((x) => x.pinned)
                .map(renderRow)
            )}
          </div>
        ) : sidebarMode === "status" ? (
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
          <div className="space-y-2">
            {/* Clean Projects header with Add Project & Filter menu */}
            <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
              <span className="text-[11px] font-semibold text-zinc-400">Projects</span>
              <div ref={filterMenuRef} className="relative flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={onAddWorkspace}
                  className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                  title="Add project / folder"
                  aria-label="Add project"
                >
                  <FolderPlus size={13} />
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMenuOpen((v) => !v)}
                  className={`rounded-md p-1 transition ${
                    filterMenuOpen
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  }`}
                  aria-label="Project options"
                >
                  <SlidersHorizontal size={12} />
                </button>
                {filterMenuOpen && (
                  <div className="absolute right-0 top-full z-[90] mt-1 w-44 rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[11px] shadow-2xl">
                    <button
                      type="button"
                      onClick={() => {
                        onModeChange("status");
                        setFilterMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                    >
                      <span>Group by Activity</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const allCwds = new Set<string>(workspaces);
                        for (const [cwd] of groupedSessions) allCwds.add(cwd);
                        const next: Record<string, boolean> = {};
                        for (const c of allCwds) next[c] = true;
                        setCollapsedProjects(next);
                        setFilterMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                    >
                      <span>Collapse all</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCollapsedProjects({});
                        setFilterMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                    >
                      <span>Expand all</span>
                    </button>
                    {onToggleShowArchived && (
                      <>
                        <div className="my-1 border-t border-zinc-800" />
                        <button
                          type="button"
                          onClick={() => {
                            onToggleShowArchived();
                            setFilterMenuOpen(false);
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                        >
                          <span>{showArchived ? "Hide archived" : "Show archived"}</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {(() => {
              const allCwdsSet = new Set<string>(workspaces);
              for (const [cwd] of groupedSessions) allCwdsSet.add(cwd);
              const latestByCwd = new Map<string, number>();
              for (const [cwd, list] of groupedSessions) {
                let latest = 0;
                for (const s of list) {
                  const ts = s.updatedAt ?? s.createdAt;
                  if (ts > latest) latest = ts;
                }
                latestByCwd.set(cwd, latest);
              }
              const orderedCwds = Array.from(allCwdsSet).sort((a, b) => {
                const ta = latestByCwd.get(a) ?? 0;
                const tb = latestByCwd.get(b) ?? 0;
                if (ta !== tb) return tb - ta;
                return 0;
              });

              const handleDropOn = (targetCwd: string) => {
                if (!draggedWs || draggedWs === targetCwd) {
                  setDraggedWs(null);
                  setDragOverWs(null);
                  return;
                }
                const next = orderedCwds.filter((c) => c !== draggedWs);
                const idx = next.indexOf(targetCwd);
                if (idx >= 0) next.splice(idx, 0, draggedWs);
                else next.push(draggedWs);
                onReorderWorkspaces(next);
                setDraggedWs(null);
                setDragOverWs(null);
              };

              return orderedCwds.map((cwd) => {
                const match = groupedSessions.find(([k]) => k === cwd);
                const list = match ? match[1] : [];
                const isCollapsed = Boolean(collapsedProjects[cwd]) && !sessionQuery.trim();
                const isDragOver = dragOverWs === cwd && draggedWs !== cwd;
                return (
                  <div
                    key={cwd}
                    draggable
                    onDragStart={(e) => {
                      setDraggedWs(cwd);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      if (!draggedWs) return;
                      e.preventDefault();
                      if (dragOverWs !== cwd) setDragOverWs(cwd);
                    }}
                    onDragLeave={() => {
                      if (dragOverWs === cwd) setDragOverWs(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      handleDropOn(cwd);
                    }}
                    onDragEnd={() => {
                      setDraggedWs(null);
                      setDragOverWs(null);
                    }}
                    className={`space-y-0.5 rounded-lg transition ${
                      isDragOver ? "ring-1 ring-accent-500/70 bg-accent-500/5" : ""
                    } ${draggedWs === cwd ? "opacity-50" : ""}`}
                  >
                    <div
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const z = getCurrentZoom() || 1;
                        const vw = window.innerWidth / z;
                        const vh = window.innerHeight / z;
                        const x = Math.min(e.clientX / z, vw - 184);
                        const y = e.clientY / z + 185 > vh ? Math.max(8, e.clientY / z - 185) : e.clientY / z;
                        setRowMenuState(null);
                        setProjMenuState({ cwd, x, y });
                      }}
                      className="group/hdr flex h-[28px] cursor-pointer items-center justify-between gap-1 rounded-md px-1.5 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-zinc-800/40 hover:text-zinc-200"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setCollapsedProjects((p) => ({ ...p, [cwd]: !p[cwd] }))
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <ChevronRight
                          size={11}
                          className={`shrink-0 text-zinc-500 transition-transform ${
                            isCollapsed ? "" : "rotate-90"
                          }`}
                        />
                        {isCollapsed ? (
                          <Folder size={12} className="shrink-0 text-zinc-500" />
                        ) : (
                          <FolderOpen size={12} className="shrink-0 text-zinc-400" />
                        )}
                        <span className="truncate">{folderLabel(cwd)}</span>
                        {list.length > 0 && isCollapsed && (
                          <span className="ml-1 shrink-0 font-mono text-[10px] text-zinc-600">
                            {list.length}
                          </span>
                        )}
                      </button>
                      <div className="flex h-5 shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/hdr:opacity-100">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openProjMenuAt(cwd, e.currentTarget.getBoundingClientRect());
                          }}
                          className="flex h-5 w-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-700/70 hover:text-zinc-100"
                          aria-label="Project options"
                        >
                          <MoreHorizontal size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onNewSession(activeSession?.provider ?? "agy", cwd);
                          }}
                          className="flex h-5 w-5 items-center justify-center rounded text-zinc-400 hover:bg-zinc-700/70 hover:text-zinc-100"
                          aria-label={`New session in ${folderLabel(cwd)}`}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                    </div>
                    {!isCollapsed &&
                      (() => {
                        if (list.length === 0) {
                          return (
                            <div className="px-6 py-1 text-[10.5px] text-zinc-600">
                              No sessions yet
                            </div>
                          );
                        }
                        const LIMIT = 5;
                        const isExpanded =
                          Boolean(expandedProjects[cwd]) || Boolean(sessionQuery.trim());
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
        {sidebarMode === "status" && statusBuckets.length === 0 && (
          <div className="px-3 py-8 text-center text-[11px] text-zinc-500">
            No matching sessions
          </div>
        )}
      </div>

      {/* Rich Chat Thread Hover Preview Card */}
      {hoverPreview && !rowMenuState && !projMenuState && (
        <div
          style={{
            left: Math.min(
              Math.max(8, hoverPreview.x),
              Math.max(8, window.innerWidth / (getCurrentZoom() || 1) - 276)
            ),
            top: Math.min(
              Math.max(8, hoverPreview.y),
              Math.max(8, window.innerHeight / (getCurrentZoom() || 1) - 180)
            ),
          }}
          className="pointer-events-none fixed z-[115] w-[264px] max-w-[calc(100%-16px)] rounded-xl border border-zinc-700/80 bg-zinc-900/95 p-3 shadow-2xl backdrop-blur-sm"
        >
          <div className="line-clamp-2 text-[12.5px] font-medium leading-snug text-zinc-100">
            {hoverPreview.session.title}
          </div>
          <div className="mt-2 space-y-1 text-[11px] text-zinc-400">
            <div className="flex items-center gap-2">
              <Folder size={11} className="shrink-0 text-zinc-500" />
              <span className="truncate">{folderLabel(hoverPreview.session.cwd)}</span>
            </div>
            <div className="flex items-center gap-2">
              <Clock size={11} className="shrink-0 text-zinc-500" />
              <span>
                Updated{" "}
                {new Date(
                  hoverPreview.session.updatedAt ?? hoverPreview.session.createdAt
                ).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  hoverPreview.session.status === "running"
                    ? "animate-pulse bg-accent-400"
                    : hoverPreview.session.status === "error"
                      ? "bg-rose-400"
                      : getProviderMeta(hoverPreview.session.provider).dot
                }`}
              />
              <span className="truncate">
                {hoverPreview.session.status === "running"
                  ? "Running…"
                  : hoverPreview.session.status === "error"
                    ? "Needs attention"
                    : `${getProviderMeta(hoverPreview.session.provider).label} · ${hoverPreview.session.messages.length} msg${hoverPreview.session.messages.length === 1 ? "" : "s"}`}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Fixed-position Session Context Menu (never clips/scrolls sidebar) */}
      {rowMenuState && (() => {
        const all = [...statusBuckets.flatMap((b) => b.items), ...groupedSessions.flatMap(([, l]) => l)];
        const s = all.find((x) => x.id === rowMenuState.id);
        if (!s) return null;
        return (
          <div
            ref={rowMenuRef}
            style={{ left: rowMenuState.x, top: rowMenuState.y }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[120] w-40 rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[11.5px] shadow-2xl"
          >
            <button
              type="button"
              onClick={() => {
                setRowMenuState(null);
                onRenameStart(s.id, s.title);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              <Pencil size={12} className="text-zinc-400" /> Rename
            </button>
            {onTogglePin && (
              <button
                type="button"
                onClick={() => {
                  setRowMenuState(null);
                  onTogglePin(s.id);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
              >
                <Pin size={12} className="text-zinc-400" /> {s.pinned ? "Unpin" : "Pin"}
              </button>
            )}
            {onForkSession && (
              <button
                type="button"
                onClick={() => {
                  setRowMenuState(null);
                  onForkSession(s);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
              >
                <Split size={12} className="text-zinc-400" /> Fork
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setRowMenuState(null);
                if (onArchiveSession) {
                  onArchiveSession(s.id);
                } else {
                  invoke("stop_session", { sessionId: s.id }).catch(() => {});
                  onCloseSession(s.id);
                }
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              <Archive size={12} className="text-zinc-400" /> {s.archived ? "Unarchive" : "Archive"}
            </button>
            <div className="my-1 border-t border-zinc-800" />
            <button
              type="button"
              onClick={() => {
                setRowMenuState(null);
                invoke("stop_session", { sessionId: s.id }).catch(() => {});
                onCloseSession(s.id);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-rose-400 hover:bg-zinc-800"
            >
              <Trash2 size={12} /> Delete
            </button>
          </div>
        );
      })()}

      {/* Fixed-position Project Context Menu */}
      {projMenuState && (
        <div
          ref={projMenuRef}
          style={{ left: projMenuState.x, top: projMenuState.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-[120] w-44 rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[11.5px] shadow-2xl"
        >
          <button
            type="button"
            onClick={() => {
              const target = projMenuState.cwd;
              setProjMenuState(null);
              onNewSession(activeSession?.provider ?? "agy", target);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Plus size={12} className="text-zinc-400" /> New session
          </button>
          <button
            type="button"
            onClick={() => {
              const target = projMenuState.cwd;
              setProjMenuState(null);
              setCollapsedProjects((p) => ({ ...p, [target]: !p[target] }));
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <FolderOpen size={12} className="text-zinc-400" />{" "}
            {collapsedProjects[projMenuState.cwd] ? "Expand" : "Collapse"}
          </button>
          <button
            type="button"
            onClick={() => {
              const target = projMenuState.cwd;
              setProjMenuState(null);
              invoke("open_target", { target, kind: "explorer" }).catch(() => {});
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Folder size={12} className="text-zinc-400" /> Reveal in Explorer
          </button>
          <button
            type="button"
            onClick={() => {
              const target = projMenuState.cwd;
              setProjMenuState(null);
              invoke("open_target", { target, kind: "terminal" }).catch(() => {});
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <ChevronRight size={12} className="text-zinc-400" /> Open Terminal
          </button>
          {onRemoveWorkspace && (
            <>
              <div className="my-1 border-t border-zinc-800" />
              <button
                type="button"
                onClick={() => {
                  const target = projMenuState.cwd;
                  setProjMenuState(null);
                  onRemoveWorkspace(target);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-rose-400 hover:bg-zinc-800"
              >
                <Trash2 size={12} /> Remove project
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
});
