import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Blocks,
  GitBranch,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { getProviderMeta } from "./Sidebar";
import type { AgentSession } from "../types";

interface FtsHit {
  id: string;
  title: string;
  provider: string;
  cwd: string;
  snippet: string;
}

type PaletteAction =
  | "new-session"
  | "terminal"
  | "extensions"
  | "accounts"
  | "settings"
  | "worktree";

interface Props {
  sessions: AgentSession[];
  onSelectSession: (id: string) => void;
  onAction: (action: PaletteAction) => void;
  onClose: () => void;
}

export const CommandPalette: React.FC<Props> = ({
  sessions,
  onSelectSession,
  onAction,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<FtsHit[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      return;
    }
    const t = window.setTimeout(() => {
      invoke<FtsHit[]>("db_search_sessions", { query: q, limit: 15 })
        .then(setHits)
        .catch(() => setHits([]));
    }, 100);
    return () => window.clearTimeout(t);
  }, [query]);

  const actions = useMemo(
    () =>
      [
        { id: "new-session" as const, label: "New session", icon: Plus },
        { id: "terminal" as const, label: "Toggle integrated terminal", icon: Terminal },
        { id: "extensions" as const, label: "Open MCP, Skills & Plugins Hub", icon: Blocks },
        { id: "worktree" as const, label: "Isolate Session in Git Worktree", icon: GitBranch },
        { id: "accounts" as const, label: "Open Accounts & Auth", icon: Users },
        { id: "settings" as const, label: "Open Settings", icon: Settings },
      ].filter(
        (a) => !query.trim() || a.label.toLowerCase().includes(query.trim().toLowerCase())
      ),
    [query]
  );

  const displaySessions = useMemo(
    () =>
      query.trim()
        ? hits
        : sessions.slice(0, 8).map((s) => ({
            id: s.id,
            title: s.title,
            provider: s.provider,
            cwd: s.cwd,
            snippet: "",
          })),
    [query, hits, sessions]
  );

  const totalItems = actions.length + displaySessions.length;

  useEffect(() => {
    setActiveIdx(0);
  }, [query, hits.length]);

  useEffect(() => {
    itemRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (totalItems > 0) setActiveIdx((i) => (i + 1) % totalItems);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (totalItems > 0) setActiveIdx((i) => (i - 1 + totalItems) % totalItems);
      } else if (e.key === "Enter" && totalItems > 0) {
        e.preventDefault();
        if (activeIdx < actions.length) {
          onAction(actions[activeIdx].id);
          onClose();
        } else {
          const hit = displaySessions[activeIdx - actions.length];
          if (hit) {
            onSelectSession(hit.id);
            onClose();
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, totalItems, activeIdx, actions, displaySessions, onAction, onSelectSession]);

  return (
    <div
      className="fixed inset-0 z-[110] flex items-start justify-center bg-black/60 pt-20 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
          <Search size={14} className="shrink-0 text-zinc-500" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations (SQLite FTS5) or run a command…"
            aria-label="Search conversations or commands"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={13} />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2 text-xs">
          {actions.length > 0 && (
            <div className="mb-2">
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                Actions
              </div>
              {actions.map((a, idx) => {
                const Icon = a.icon;
                const isActive = idx === activeIdx;
                return (
                  <button
                    key={a.id}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      onAction(a.id);
                      onClose();
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-zinc-200 transition ${
                      isActive ? "bg-zinc-800 text-zinc-100" : "hover:bg-zinc-900"
                    }`}
                  >
                    <Icon size={13} className="text-accent-400" />
                    <span className="font-medium">{a.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div>
            <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              {query.trim() ? `Search Matches (${displaySessions.length})` : "Recent Sessions"}
            </div>
            {displaySessions.length === 0 ? (
              <div className="px-3 py-5 text-center text-zinc-500">No matching sessions</div>
            ) : (
              displaySessions.map((s, sIdx) => {
                const flatIdx = actions.length + sIdx;
                const isActive = flatIdx === activeIdx;
                const meta = getProviderMeta(s.provider);
                return (
                  <button
                    key={s.id}
                    ref={(el) => {
                      itemRefs.current[flatIdx] = el;
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIdx(flatIdx)}
                    onClick={() => {
                      onSelectSession(s.id);
                      onClose();
                    }}
                    className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition ${
                      isActive ? "bg-zinc-800" : "hover:bg-zinc-900"
                    }`}
                  >
                    <MessageSquare size={12} className="mt-0.5 shrink-0 text-zinc-500" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-zinc-100">{s.title}</span>
                        <span className="shrink-0 rounded-md bg-zinc-900 px-1.5 py-0.5 text-[11px] text-zinc-400">
                          {meta.label}
                        </span>
                      </div>
                      {s.snippet && (
                        <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                          {s.snippet}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
