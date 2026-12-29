import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import type { AgentStatus, ProviderId } from "../types";

export function formatModelName(raw: string): string {
  const name = raw.includes("/") ? raw.split("/").slice(1).join("/") : raw;
  return name
    .replace(/[-_]+/g, " ")
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\bGpt\b/g, "GPT")
    .replace(/\bOss\b/g, "OSS")
    .replace(/\bVl\b/g, "VL")
    .replace(/\bGlm\b/g, "GLM");
}

export function getModelGroup(agentId: ProviderId, agentName: string, raw: string): string {
  if (agentId === "opencode" && raw.includes("/")) {
    const prefix = raw.split("/")[0];
    const map: Record<string, string> = {
      "opencode-go": "OpenCode Go",
      "opencode-console": "OpenCode Console",
      opencode: "OpenCode",
      openrouter: "OpenRouter",
      groq: "Groq",
      nvidia: "NVIDIA",
      openai: "OpenAI",
      anthropic: "Anthropic",
      google: "Google",
      deepseek: "DeepSeek",
      xai: "xAI",
      mistral: "Mistral",
    };
    return map[prefix.toLowerCase()] ?? prefix.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return agentName;
}

export function inferBadges(raw: string): string[] {
  const l = raw.toLowerCase();
  const out: string[] = [];
  if (l.includes("reason") || l.includes("thinking") || l.includes("r1") || l.includes("o3") || l.includes("o4") || l.includes("opus")) {
    out.push("Reasoning");
  }
  if (l.includes("flash") || l.includes("fast") || l.includes("haiku") || l.includes("mini") || l.includes("nano") || l.includes("bolt") || l.includes("lightning")) {
    out.push("Fast");
  }
  if (l.includes("vl") || l.includes("vision") || l.includes("omni")) {
    out.push("Vision");
  }
  if (l.includes("guard") || l.includes("safety")) {
    out.push("Safety");
  }
  if (l.includes("codex") || l.includes("coder")) {
    out.push("Code");
  }
  return out;
}

interface Props {
  agents: AgentStatus[];
  hiddenModels: string[];
  hiddenProviders: string[];
  onToggleModel: (modelKey: string) => void;
  onToggleProvider: (groupKey: string) => void;
  onReset: () => void;
  onClose: () => void;
}

interface GroupBucket {
  key: string;
  label: string;
  agentName: string;
  installed: boolean;
  models: { key: string; raw: string; label: string; badges: string[]; locked?: boolean }[];
}

const KNOWN_CATALOG_MODELS: Partial<Record<ProviderId, string[]>> = {
  agy: ["Gemini Helium", "Gemini Hydrogen", "Gemini Neon", "Gemini Carbon"],
  claude: ["sonnet", "opus", "haiku"],
};

export const ManageModelsModal: React.FC<Props> = ({
  agents,
  hiddenModels,
  hiddenProviders,
  onToggleModel,
  onToggleProvider,
  onReset,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const groups = useMemo<GroupBucket[]>(() => {
    const map = new Map<string, GroupBucket>();
    const q = query.trim().toLowerCase();

    for (const a of agents) {
      const liveSet = new Set(a.models.map((m) => m.toLowerCase()));
      const extraCatalog = (KNOWN_CATALOG_MODELS[a.id] ?? []).filter(
        (km) => !liveSet.has(km.toLowerCase())
      );
      const combined = [
        ...a.models.map((raw) => ({ raw, locked: false })),
        ...extraCatalog.map((raw) => ({ raw, locked: true })),
      ];
      for (const { raw, locked } of combined) {
        const gLabel = getModelGroup(a.id, a.name, raw);
        const gKey = `${a.id}::${gLabel}`;
        const mLabel = formatModelName(raw);
        if (
          q &&
          !mLabel.toLowerCase().includes(q) &&
          !raw.toLowerCase().includes(q) &&
          !gLabel.toLowerCase().includes(q)
        ) {
          continue;
        }
        let bucket = map.get(gKey);
        if (!bucket) {
          bucket = {
            key: gKey,
            label: gLabel,
            agentName: a.name,
            installed: a.installed,
            models: [],
          };
          map.set(gKey, bucket);
        }
        bucket.models.push({
          key: `${a.id}::${raw}`,
          raw,
          label: mLabel,
          badges: inferBadges(raw),
          locked,
        });
      }
    }
    return Array.from(map.values());
  }, [agents, query]);

  const hiddenCount = hiddenModels.length + hiddenProviders.length;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Manage models"
        className="flex max-h-[82vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-800/80 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <SlidersHorizontal size={14} className="text-accent-400" />
              <h2 className="text-[14px] font-semibold text-zinc-100">Manage models</h2>
            </div>
            <p className="mt-0.5 text-[11.5px] text-zinc-400">
              Customize which providers and models appear in the selector.
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            aria-label="Close"
          >
            <X size={15} />
          </button>
        </div>

        {/* Search */}
        <div className="border-b border-zinc-800/80 px-4 py-2.5">
          <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5">
            <Search size={13} className="shrink-0 text-zinc-500" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models or providers…"
              className="w-full bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500"
            />
            {query && (
              <button onClick={() => setQuery("")} className="text-zinc-500 hover:text-zinc-200">
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {/* Grouped Provider & Model List */}
        <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-zinc-800/60">
          {groups.map((g) => {
            const isOpen = !collapsed[g.key] || Boolean(query.trim());
            const groupVisible = !hiddenProviders.includes(g.key);
            return (
              <div key={g.key}>
                <div className="flex items-center justify-between gap-2 bg-zinc-900/40 px-4 py-2.5 hover:bg-zinc-900/80">
                  <button
                    onClick={() => setCollapsed((p) => ({ ...p, [g.key]: !p[g.key] }))}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {isOpen ? (
                      <ChevronDown size={13} className="shrink-0 text-zinc-500" />
                    ) : (
                      <ChevronRight size={13} className="shrink-0 text-zinc-500" />
                    )}
                    <span className="truncate text-[12.5px] font-semibold text-zinc-100">
                      {g.label}
                    </span>
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-400">
                      {g.models.length}
                    </span>
                    {!g.installed && (
                      <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9.5px] text-zinc-500 ring-1 ring-zinc-800">
                        Not installed
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={groupVisible}
                    onClick={() => onToggleProvider(g.key)}
                    className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                      groupVisible ? "bg-accent-600" : "bg-zinc-700"
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${
                        groupVisible ? "left-[18px]" : "left-0.5"
                      }`}
                    />
                  </button>
                </div>

                {isOpen && (
                  <div className="divide-y divide-zinc-800/40 bg-zinc-950">
                    {g.models.map((m) => {
                      const visible = groupVisible && !hiddenModels.includes(m.key);
                      return (
                        <div
                          key={m.key}
                          className="flex items-center justify-between gap-3 py-2 pl-9 pr-4 hover:bg-zinc-900/40"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`truncate text-[12px] ${
                                  m.locked ? "text-zinc-500" : visible ? "text-zinc-200" : "text-zinc-500"
                                }`}
                              >
                                {m.label}
                              </span>
                              {m.locked && (
                                <span
                                  className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-medium text-amber-300 ring-1 ring-amber-500/25"
                                  title="Not returned for your current account plan"
                                >
                                  Plan locked
                                </span>
                              )}
                              {m.badges.map((b) => (
                                <span
                                  key={b}
                                  className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9px] font-medium text-zinc-400 ring-1 ring-zinc-800"
                                >
                                  {b}
                                </span>
                              ))}
                            </div>
                            <div className="truncate font-mono text-[10px] text-zinc-600">
                              {m.raw}
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={visible}
                            disabled={!groupVisible}
                            onClick={() => onToggleModel(m.key)}
                            className={`relative h-4 w-7 shrink-0 rounded-full transition disabled:opacity-35 ${
                              visible ? "bg-accent-600" : "bg-zinc-700"
                            }`}
                          >
                            <span
                              className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-transform ${
                                visible ? "left-[14px]" : "left-0.5"
                              }`}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {groups.length === 0 && (
            <div className="px-4 py-10 text-center text-xs text-zinc-500">
              No matching models or providers.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-900/30 px-4 py-2.5 text-[11px]">
          <span className="text-zinc-500">
            {hiddenCount === 0
              ? "All providers & models visible"
              : `${hiddenCount} hidden item${hiddenCount === 1 ? "" : "s"}`}
          </span>
          <div className="flex items-center gap-2">
            {hiddenCount > 0 && (
              <button
                onClick={onReset}
                className="flex items-center gap-1 rounded-md px-2.5 py-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <RotateCcw size={11} /> Reset all
              </button>
            )}
            <button
              onClick={onClose}
              className="rounded-md bg-zinc-800 px-3 py-1 font-medium text-zinc-100 hover:bg-zinc-700"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
