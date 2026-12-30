import React, { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Blocks,
  FileText,
  FolderOpen,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { CustomSelect } from "./CustomSelect";
import { ConfirmButton, Toggle } from "./ui";
import type { ExtensionsSnapshot } from "../types";

type ExtTab = "mcp" | "skills" | "plugins" | "rules";

interface Props {
  workspaceCwd: string;
  onOpenFile: (path: string) => void;
  onClose: () => void;
  notify: (msg: string) => void;
  embedded?: boolean;
}

export const ExtensionsView: React.FC<Props> = ({
  workspaceCwd,
  onOpenFile,
  onClose,
  notify,
  embedded = false,
}) => {
  const [tab, setTab] = useState<ExtTab>("mcp");
  const [data, setData] = useState<ExtensionsSnapshot>({
    mcp_servers: [],
    skills: [],
    plugins: [],
    rule_files: [],
  });
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  // Add MCP form
  const [showAdd, setShowAdd] = useState(false);
  const [mcpSource, setMcpSource] = useState<"claude" | "opencode" | "codex" | "workspace">("claude");
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "remote">("stdio");
  const [mcpTarget, setMcpTarget] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");
  const [pingMap, setPingMap] = useState<Record<string, { ok: boolean; detail: string }>>({});
  const [pingingId, setPingingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await invoke<ExtensionsSnapshot>("scan_extensions", {
        workspaceCwd: workspaceCwd || null,
      });
      setData(snap);
    } catch (e) {
      notify(`Scan failed: ${String(e)}`);
    } finally {
      setLoading(false);
    }
  }, [workspaceCwd, notify]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const q = query.trim().toLowerCase();

  const filteredMcp = useMemo(
    () =>
      data.mcp_servers.filter(
        (m) =>
          !q ||
          m.name.toLowerCase().includes(q) ||
          m.source.toLowerCase().includes(q) ||
          m.target.toLowerCase().includes(q)
      ),
    [data.mcp_servers, q]
  );

  const filteredSkills = useMemo(
    () =>
      data.skills.filter(
        (s) =>
          !q ||
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          s.source.toLowerCase().includes(q)
      ),
    [data.skills, q]
  );

  const filteredPlugins = useMemo(
    () =>
      data.plugins.filter(
        (p) => !q || p.name.toLowerCase().includes(q) || p.source.toLowerCase().includes(q)
      ),
    [data.plugins, q]
  );

  const handleAddMcp = async () => {
    if (!mcpName.trim() || !mcpTarget.trim()) return;
    try {
      const parsedArgs = mcpArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await invoke("upsert_mcp_server", {
        source: mcpSource,
        workspaceCwd: workspaceCwd || null,
        name: mcpName.trim(),
        transport: mcpTransport,
        target: mcpTarget.trim(),
        args: parsedArgs,
      });
      notify(`Saved MCP "${mcpName.trim()}" to ${mcpSource} (.bak backup created)`);
      setMcpName("");
      setMcpTarget("");
      setMcpArgs("");
      setShowAdd(false);
      refresh();
    } catch (e) {
      notify(String(e));
    }
  };

  return (
    <div
      className={
        embedded
          ? "flex flex-col text-xs"
          : "fixed inset-x-0 top-[48px] bottom-[24px] z-40 flex flex-col overflow-y-auto bg-zinc-950 p-6 text-xs"
      }
    >
      <div className={embedded ? "w-full space-y-5" : "mx-auto w-full max-w-5xl space-y-5"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {!embedded && (
              <button
                onClick={onClose}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
              >
                <ArrowLeft size={13} /> Back
              </button>
            )}
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight text-zinc-100">
                <Blocks size={16} className="text-accent-400" /> MCP, Skills & Plugins
              </h2>
              <p className="mt-0.5 text-[11.5px] text-zinc-400">
                Unified read/write manager synced directly with your real CLI configs (
                <code className="rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[10.5px] text-zinc-200">
                  .bak
                </code>{" "}
                backup on every write).
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {tab === "mcp" && (
              <>
                <button
                  onClick={async () => {
                    try {
                      await invoke("upsert_mcp_server", {
                        source: mcpSource,
                        workspaceCwd: workspaceCwd || null,
                        name: "context7",
                        transport: "stdio",
                        target: "npx",
                        args: ["-y", "@upstash/context7-mcp"],
                      });
                      notify(`Added Context7 Docs MCP to ${mcpSource} (.bak backup created)`);
                      refresh();
                    } catch (e) {
                      notify(String(e));
                    }
                  }}
                  title="Install Context7 MCP for up-to-date version-pinned library documentation"
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  <Sparkles size={12} className="text-accent-400" /> + Context7 Docs
                </button>
                <button
                  onClick={() => setShowAdd((v) => !v)}
                  className="flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-accent-500"
                >
                  <Plus size={12} /> Add MCP Server
                </button>
              </>
            )}
            <button
              onClick={refresh}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} /> Refresh
            </button>
          </div>
        </div>

        {/* Tabs + Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/60 p-0.5 text-[11.5px]">
            {(
              [
                ["mcp", `MCP Servers (${data.mcp_servers.length})`, Server],
                ["skills", `Skills (${data.skills.length})`, Sparkles],
                ["plugins", `Plugins (${data.plugins.length})`, Puzzle],
                ["rules", `Rules (${data.rule_files.filter((r) => r.exists).length})`, FileText],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition ${
                  tab === id
                    ? "bg-zinc-800 text-zinc-100 shadow-sm"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon size={12} className={tab === id ? "text-accent-400" : "text-zinc-500"} />
                {label}
              </button>
            ))}
          </div>

          <div className="flex w-64 items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-1.5">
            <Search size={12} className="shrink-0 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter extensions…"
              className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-100 outline-none placeholder:text-zinc-500"
            />
            {query && (
              <button onClick={() => setQuery("")} className="text-zinc-500 hover:text-zinc-200">
                <X size={11} />
              </button>
            )}
          </div>
        </div>

        {/* Add MCP Form */}
        {tab === "mcp" && showAdd && (
          <div className="grid grid-cols-1 gap-2 rounded-xl border border-accent-500/30 bg-zinc-900/70 p-4 sm:grid-cols-12">
            <div className="sm:col-span-2">
              <CustomSelect
                ariaLabel="Target config"
                value={mcpSource}
                onChange={(v) =>
                  setMcpSource(v as "claude" | "opencode" | "codex" | "workspace")
                }
                className="w-full rounded-md border border-zinc-700 bg-zinc-950"
                options={[
                  { value: "claude", label: "Claude" },
                  { value: "opencode", label: "OpenCode" },
                  { value: "codex", label: "Codex" },
                  { value: "workspace", label: "Workspace" },
                ]}
              />
            </div>
            <div className="sm:col-span-2">
              <CustomSelect
                ariaLabel="Transport"
                value={mcpTransport}
                onChange={(v) => setMcpTransport(v as "stdio" | "remote")}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950"
                options={[
                  { value: "stdio", label: "stdio" },
                  { value: "remote", label: "remote HTTP" },
                ]}
              />
            </div>
            <input
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Server name (e.g. context7)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11.5px] outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <input
              value={mcpTarget}
              onChange={(e) => setMcpTarget(e.target.value)}
              placeholder={mcpTransport === "remote" ? "https://..." : "npx"}
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <input
              value={mcpArgs}
              onChange={(e) => setMcpArgs(e.target.value)}
              disabled={mcpTransport === "remote"}
              placeholder="Args (e.g. -y @upstash/context7-mcp)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500 disabled:opacity-40 sm:col-span-2"
            />
            <button
              disabled={!mcpName.trim() || !mcpTarget.trim()}
              onClick={handleAddMcp}
              className="rounded-md bg-accent-600 px-3 py-1.5 font-medium text-white hover:bg-accent-500 disabled:opacity-40 sm:col-span-2"
            >
              Save Server
            </button>
          </div>
        )}

        {/* MCP Servers Tab */}
        {tab === "mcp" && (
          <div className="space-y-2">
            {filteredMcp.length === 0 ? (
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-zinc-500">
                No MCP servers found matching your filter.
              </div>
            ) : (
              filteredMcp.map((m) => (
                <div
                  key={m.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12.5px] font-semibold text-zinc-100">
                        {m.name}
                      </span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-300">
                        {m.source}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                          m.transport === "remote"
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-emerald-500/15 text-emerald-300"
                        }`}
                      >
                        {m.transport}
                      </span>
                      {!m.enabled && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9.5px] text-amber-300">
                          disabled
                        </span>
                      )}
                      {pingMap[m.id] && (
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                            pingMap[m.id].ok
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-rose-500/15 text-rose-300"
                          }`}
                        >
                          {pingMap[m.id].detail}
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-zinc-400">
                      {m.target} {m.args.join(" ")}
                    </div>
                    <div className="truncate font-mono text-[9.5px] text-zinc-600">
                      {m.config_path}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={pingingId === m.id}
                      onClick={async () => {
                        setPingingId(m.id);
                        try {
                          const res = await invoke<{ ok: boolean; detail: string }>(
                            "ping_mcp_server",
                            { transport: m.transport, target: m.target }
                          );
                          setPingMap((p) => ({ ...p, [m.id]: res }));
                        } catch (e) {
                          setPingMap((p) => ({
                            ...p,
                            [m.id]: { ok: false, detail: String(e) },
                          }));
                        } finally {
                          setPingingId(null);
                        }
                      }}
                      className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10.5px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-50"
                    >
                      {pingingId === m.id ? "Pinging…" : "Ping"}
                    </button>
                    <Toggle
                      checked={m.enabled}
                      label={`${m.enabled ? "Disable" : "Enable"} MCP server ${m.name}`}
                      onChange={async () => {
                        try {
                          await invoke("toggle_mcp_server", {
                            source: m.source,
                            configPath: m.config_path,
                            name: m.name,
                            enabled: !m.enabled,
                          });
                          notify(`${!m.enabled ? "Enabled" : "Disabled"} MCP "${m.name}" (.bak saved)`);
                          refresh();
                        } catch (e) {
                          notify(String(e));
                        }
                      }}
                    />
                    <button
                      onClick={() => onOpenFile(m.config_path)}
                      className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10.5px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      Edit
                    </button>
                    {(m.source === "claude" || m.source === "opencode" || m.source === "codex" || m.source === "workspace") && (
                      <button
                        onClick={async () => {
                          try {
                            await invoke("remove_mcp_server", {
                              source: m.source,
                              configPath: m.config_path,
                              name: m.name,
                            });
                            notify(`Removed MCP "${m.name}" (.bak saved)`);
                            refresh();
                          } catch (e) {
                            notify(String(e));
                          }
                        }}
                        className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                        title="Remove MCP server"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Skills Tab */}
        {tab === "skills" && (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {filteredSkills.length === 0 ? (
              <div className="col-span-full rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-zinc-500">
                No{" "}
                <code className="rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                  SKILL.md
                </code>{" "}
                files found.
              </div>
            ) : (
              filteredSkills.map((s) => (
                <div
                  key={s.path}
                  className="flex flex-col justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-3.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[12px] font-semibold text-zinc-100">
                        {s.name}
                      </span>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-400">
                        {s.source}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-zinc-400">
                      {s.description || "No description in frontmatter."}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="truncate font-mono text-[9.5px] text-zinc-600">{s.path}</span>
                    <button
                      onClick={() => onOpenFile(s.path)}
                      className="shrink-0 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10.5px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      Open SKILL.md
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Plugins Tab */}
        {tab === "plugins" && (
          <div className="space-y-2">
            {filteredPlugins.length === 0 ? (
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/30 p-8 text-center text-zinc-500">
                No installed plugins found in{" "}
                <code className="rounded bg-zinc-800/80 px-1 py-0.5 font-mono text-[11px] text-zinc-300">
                  ~/.claude/plugins/installed_plugins.json
                </code>
                .
              </div>
            ) : (
              filteredPlugins.map((p) => (
                <div
                  key={p.name}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[12px] font-semibold text-zinc-100">
                        {p.name}
                      </span>
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-300">
                        v{p.version}
                      </span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-400">
                        {p.source}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-500">
                      {p.path}
                    </div>
                  </div>
                  {p.path && (
                    <button
                      onClick={() =>
                        invoke("open_target", { target: p.path, kind: "explorer" }).catch(() => {})
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10.5px] text-zinc-300 hover:bg-zinc-800"
                    >
                      <FolderOpen size={11} /> Reveal
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Workspace Rules Tab */}
        {tab === "rules" && (
          <div className="space-y-2">
            <p className="text-[11px] text-zinc-400">
              Active workspace: <code className="font-mono text-zinc-200">{workspaceCwd}</code>
            </p>
            {data.rule_files.map((r) => (
              <div
                key={r.path}
                className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/40 px-4 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12px] font-semibold text-zinc-100">
                      {r.name}
                    </span>
                    {r.exists ? (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-300">
                        {(r.size / 1024).toFixed(1)} KB
                      </span>
                    ) : (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[9.5px] text-zinc-500">
                        Not created
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-zinc-600">
                    {r.path}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {r.exists && ["AGENTS.md", "CLAUDE.md", "GEMINI.md"].includes(r.name) && (
                    <ConfirmButton
                      confirmLabel="Overwrite all"
                      confirmClassName="rounded-md bg-accent-600 px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-accent-500"
                      onConfirm={async () => {
                        try {
                          const updated = await invoke<string[]>("sync_rules_files", {
                            workspaceCwd,
                            sourceName: r.name,
                          });
                          notify(`Synced ${r.name} → ${updated.join(", ")} (.bak saved)`);
                          refresh();
                        } catch (e) {
                          notify(String(e));
                        }
                      }}
                      className="rounded-md border border-accent-500/40 bg-accent-500/10 px-2.5 py-1 text-[10.5px] font-medium text-accent-300 hover:bg-accent-500/20"
                    >
                      Sync to all
                    </ConfirmButton>
                  )}
                  <button
                    onClick={() => onOpenFile(r.path)}
                    className="rounded-md border border-zinc-700 bg-zinc-950 px-3 py-1 text-[10.5px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    {r.exists ? "Edit" : "Open"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
