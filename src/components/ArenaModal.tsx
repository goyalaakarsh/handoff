import React, { useState } from "react";
import { GitBranch, Play, Swords, X } from "lucide-react";
import { PROVIDER_META } from "./Sidebar";
import type { AgentStatus, ProviderId } from "../types";

interface Props {
  agents: AgentStatus[];
  cwd: string;
  onLaunch: (providers: ProviderId[], prompt: string, isolateWorktrees: boolean) => void;
  onClose: () => void;
}

export const ArenaModal: React.FC<Props> = ({ agents, cwd, onLaunch, onClose }) => {
  const installedIds = agents.filter((a) => a.installed).map((a) => a.id);
  const defaults = installedIds.length >= 2 ? installedIds.slice(0, 2) : (["claude", "codex"] as ProviderId[]);
  const [selected, setSelected] = useState<ProviderId[]>(defaults);
  const [prompt, setPrompt] = useState("");
  const [isolate, setIsolate] = useState(true);

  const toggle = (pid: ProviderId) => {
    setSelected((prev) =>
      prev.includes(pid) ? prev.filter((x) => x !== pid) : prev.length < 4 ? [...prev, pid] : prev
    );
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <Swords size={15} className="text-accent-400" /> Parallel Arena Mode
            </h2>
            <p className="mt-0.5 text-[11.5px] text-zinc-400">
              Broadcast one prompt simultaneously to multiple agents side by side in{" "}
              <code className="font-mono text-zinc-300">{cwd.split(/[\\/]/).pop()}</code>.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X size={15} />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <div>
            <div className="mb-2 text-[11px] font-medium text-zinc-300">
              Select agents (2–4 recommended):
            </div>
            <div className="flex flex-wrap gap-1.5">
              {agents.map((a) => {
                const active = selected.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => toggle(a.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-medium transition ${
                      active
                        ? "border-accent-500 bg-accent-500/15 text-zinc-100"
                        : "border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${PROVIDER_META[a.id].dot}`} />
                    {a.name}
                    {!a.installed && <span className="text-[9.5px] text-zinc-500">(missing)</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-zinc-300">
              Shared prompt
            </label>
            <textarea
              autoFocus
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the task for all selected agents to solve in parallel…"
              className="w-full resize-none rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 text-[12.5px] text-zinc-100 outline-none focus:border-accent-500 placeholder:text-zinc-500"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-3 py-2 text-[11.5px] text-zinc-300">
            <input
              type="checkbox"
              checked={isolate}
              onChange={(e) => setIsolate(e.target.checked)}
              className="accent-emerald-500"
            />
            <GitBranch size={12} className="text-accent-400" />
            Auto-create an isolated git worktree per agent (recommended for edits)
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 bg-zinc-900/30 px-5 py-3">
          <button
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-[11.5px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            Cancel
          </button>
          <button
            disabled={selected.length === 0 || !prompt.trim()}
            onClick={() => {
              onLaunch(selected, prompt.trim(), isolate);
              onClose();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-4 py-1.5 text-[11.5px] font-semibold text-white hover:bg-accent-500 disabled:opacity-40"
          >
            <Play size={12} /> Launch {selected.length} Agent{selected.length === 1 ? "" : "s"}
          </button>
        </div>
      </div>
    </div>
  );
};
