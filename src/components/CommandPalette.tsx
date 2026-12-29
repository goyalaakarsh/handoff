import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Blocks,
  GitBranch,
  MessageSquare,
  Search,
  Settings,
  Swords,
  Users,
  X,
} from "lucide-react";
import { PROVIDER_META } from "./Sidebar";
import type { AgentSession, ProviderId } from "../types";

interface FtsHit {
  id: string;
  title: string;
  provider: string;
  cwd: string;
  snippet: string;
}

interface Props {
  sessions: AgentSession[];
  onSelectSession: (id: string) => void;
  onAction: (action: "arena" | "extensions" | "accounts" | "settings" | "worktree") => void;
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const actions = [
    { id: "arena" as const, label: "Launch Parallel Arena Mode", icon: Swords },
    { id: "extensions" as const, label: "Open MCP, Skills & Plugins Hub", icon: Blocks },
    { id: "worktree" as const, label: "Isolate Session in Git Worktree", icon: GitBranch },
    { id: "accounts" as const, label: "Open Accounts & Auth", icon: Users },
    { id: "settings" as const, label: "Open Settings", icon: Settings },
  ].filter(
    (a) => !query.trim() || a.label.toLowerCase().includes(query.trim().toLowerCase())
  );

  const displaySessions = query.trim()
    ? hits
    : sessions.slice(0, 8).map((s) => ({
        id: s.id,
        title: s.title,
        provider: s.provider,
        cwd: s.cwd,
        snippet: "",
      }));

  return (
    <div
      className="fixed inset-0 z-[110] flex items-start justify-center bg-black/60 pt-20 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl">
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
          <Search size={14} className="shrink-0 text-zinc-500" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations (SQLite FTS5) or run a command…"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-zinc-100 outline-none placeholder:text-zinc-500"
          />
          <button
            onClick={onClose}
            className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={13} />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto p-2 text-xs">
          {actions.length > 0 && (
            <div className="mb-2">
              <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Actions
              </div>
              {actions.map((a) => {
                const Icon = a.icon;
                return (
                  <button
                    key={a.id}
                    onClick={() => {
                      onAction(a.id);
                      onClose();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-zinc-200 transition hover:bg-zinc-900"
                  >
                    <Icon size={13} className="text-accent-400" />
                    <span className="font-medium">{a.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div>
            <div className="px-2.5 py-1 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
              {query.trim() ? `Search Matches (${displaySessions.length})` : "Recent Sessions"}
            </div>
            {displaySessions.length === 0 ? (
              <div className="px-3 py-5 text-center text-zinc-500">No matching sessions</div>
            ) : (
              displaySessions.map((s) => {
                const meta = PROVIDER_META[s.provider as ProviderId];
                return (
                  <button
                    key={s.id}
                    onClick={() => {
                      onSelectSession(s.id);
                      onClose();
                    }}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-zinc-900"
                  >
                    <MessageSquare size={12} className="mt-0.5 shrink-0 text-zinc-500" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-zinc-100">{s.title}</span>
                        {meta && (
                          <span className="shrink-0 rounded bg-zinc-900 px-1.5 py-0.5 text-[9.5px] text-zinc-400">
                            {meta.label}
                          </span>
                        )}
                      </div>
                      {s.snippet && (
                        <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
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
