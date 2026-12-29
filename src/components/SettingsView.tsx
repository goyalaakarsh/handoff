import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  BarChart3,
  Blocks,
  BookOpen,
  Check,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  Info,
  Keyboard,
  Moon,
  Palette,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { CustomSelect } from "./CustomSelect";
import { AccountsView } from "./AccountsView";
import { ExtensionsView } from "./ExtensionsView";
import { GuideView } from "./GuideView";
import { UsageView, type AgyQuotaItem } from "./UsageView";
import { applyZoom } from "../zoom";
import type { AgentSession, AgentStatus, HandoffConfig } from "../types";

const ACCENTS = [
  { key: "emerald", label: "Emerald", hex: "#05a864" },
  { key: "cobalt", label: "Cobalt", hex: "#3b82f6" },
  { key: "violet", label: "Violet", hex: "#8b5cf6" },
  { key: "amber", label: "Amber", hex: "#f59e0b" },
  { key: "rose", label: "Rose", hex: "#f43f5e" },
  { key: "cyan", label: "Cyan", hex: "#06b6d4" },
] as const;

export type SettingsTab =
  | "general"
  | "appearance"
  | "shortcuts"
  | "usage"
  | "providers"
  | "extensions"
  | "guide"
  | "agent"
  | "workspaces"
  | "about";

export interface AppPreferences {
  spellcheck: boolean;
  wrapDiffs: boolean;
  showTelemetry: boolean;
  reduceMotion: boolean;
}

interface Props {
  cfg: HandoffConfig;
  onSaveConfig: (next: HandoffConfig) => void;
  theme: "dark" | "light";
  onThemeChange: (t: "dark" | "light") => void;
  accent: string;
  onAccentChange: (a: string) => void;
  zoom: number;
  sendKey: "enter" | "ctrl+enter";
  onSendKeyChange: (k: "enter" | "ctrl+enter") => void;
  queueBehavior: "queue" | "immediate";
  onQueueBehaviorChange: (b: "queue" | "immediate") => void;
  sidebarMode: "status" | "project";
  onSidebarModeChange: (m: "status" | "project") => void;
  prefs: AppPreferences;
  onPrefsChange: (next: AppPreferences) => void;
  sessions: AgentSession[];
  agents: AgentStatus[];
  agyQuota: AgyQuotaItem[];
  onRefreshQuota: () => void;
  onRedetect: () => void;
  workspaceCwd: string;
  onOpenFile: (path: string) => void;
  onUsePrompt: (text: string) => void;
  initialTab?: SettingsTab;
  onOpenOverlayTab?: (target: "accounts" | "extensions" | "guide") => void;
  onClearSessions: () => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

const NAV_GROUPS: {
  heading: string;
  items: {
    id: SettingsTab;
    label: string;
    keywords: string;
    icon: React.FC<{ size?: number; className?: string }>;
  }[];
}[] = [
  {
    heading: "Preferences",
    items: [
      { id: "general", label: "General", keywords: "send enter queue steer spellcheck diff wrap telemetry sidebar", icon: SlidersHorizontal },
      { id: "appearance", label: "Appearance", keywords: "theme dark light accent color zoom font motion", icon: Palette },
      { id: "shortcuts", label: "Keyboard Shortcuts", keywords: "keys hotkeys ctrl shift alt", icon: Keyboard },
    ],
  },
  {
    heading: "Providers & Hub",
    items: [
      { id: "providers", label: "Providers & Auth", keywords: "accounts login install byok ollama api keys", icon: Users },
      { id: "extensions", label: "MCP & Skills", keywords: "mcp servers plugins skills rules hooks", icon: Blocks },
      { id: "usage", label: "Usage & Quotas", keywords: "tokens cost spend quota limit antigravity", icon: BarChart3 },
      { id: "guide", label: "Prompts & Guide", keywords: "templates prompts shortcuts help", icon: BookOpen },
    ],
  },
  {
    heading: "Agent",
    items: [
      { id: "agent", label: "Defaults & Binaries", keywords: "provider model effort permission cli path override", icon: Sparkles },
      { id: "workspaces", label: "Workspaces", keywords: "projects folders directories add remove", icon: FolderOpen },
    ],
  },
  {
    heading: "System",
    items: [
      { id: "about", label: "About & Backups", keywords: "version logs config backup clear reset sessions", icon: Info },
    ],
  },
];

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={`rounded-md px-3 py-1 text-[11px] font-medium transition ${
              active ? "bg-zinc-800 text-zinc-100 shadow-sm" : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
        checked
          ? "border-accent-500 bg-accent-600"
          : "border-zinc-700 bg-zinc-900 hover:border-zinc-600"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/70 px-4 py-3.5 last:border-b-0">
      <div className="min-w-[200px] flex-1">
        <div className="text-[12.5px] font-medium text-zinc-100">{title}</div>
        <div className="mt-0.5 text-[11px] text-zinc-500">{description}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export const SettingsView: React.FC<Props> = ({
  cfg,
  onSaveConfig,
  theme,
  onThemeChange,
  accent,
  onAccentChange,
  zoom,
  sendKey,
  onSendKeyChange,
  queueBehavior,
  onQueueBehaviorChange,
  sidebarMode,
  onSidebarModeChange,
  prefs,
  onPrefsChange,
  sessions,
  agents,
  agyQuota,
  onRefreshQuota,
  onRedetect,
  workspaceCwd,
  onOpenFile,
  onUsePrompt,
  initialTab = "general",
  onClearSessions,
  onClose,
  notify,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [search, setSearch] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return NAV_GROUPS;
    return NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          it.keywords.toLowerCase().includes(q)
      ),
    })).filter((g) => g.items.length > 0);
  }, [search]);

  return (
    <div className="fixed inset-0 z-40 flex overflow-hidden bg-zinc-950 text-xs">
      {/* Left Navigation Rail (OpenCode + Antigravity inspired) */}
      <aside className="flex w-[236px] shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/35 p-3">
        <button
          onClick={onClose}
          className="mb-3 flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
        >
          <ArrowLeft size={13} /> Back to app
        </button>

        <div className="mb-3 flex items-center gap-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950 px-2.5 py-1.5">
          <Search size={11} className="shrink-0 text-zinc-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search settings…"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none placeholder:text-zinc-600"
          />
          {search && (
            <button onClick={() => setSearch("")} className="text-zinc-500 hover:text-zinc-200">
              <X size={10} />
            </button>
          )}
        </div>

        <nav className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {filteredGroups.map((group) => (
            <div key={group.heading} className="space-y-0.5">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {group.heading}
              </div>
              {group.items.map((it) => {
                const Icon = it.icon;
                const active = tab === it.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => setTab(it.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] font-medium transition ${
                      active
                        ? "bg-zinc-800 text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                    }`}
                  >
                    <Icon size={13} className={active ? "text-accent-400" : "text-zinc-500"} />
                    {it.label}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>

      {/* Main Settings Content */}
      <div className="min-w-0 flex-1 overflow-y-auto p-6 sm:p-8">
        <div
          className={`mx-auto space-y-6 ${
            tab === "providers" || tab === "extensions" || tab === "usage" || tab === "guide"
              ? "max-w-5xl"
              : "max-w-3xl"
          }`}
        >
          {tab === "providers" && (
            <AccountsView
              embedded
              agents={agents}
              cfg={cfg}
              onSaveConfig={onSaveConfig}
              onRedetect={onRedetect}
              onClose={onClose}
              notify={notify}
            />
          )}

          {tab === "extensions" && (
            <ExtensionsView
              embedded
              workspaceCwd={workspaceCwd}
              onOpenFile={onOpenFile}
              onClose={onClose}
              notify={notify}
            />
          )}

          {tab === "guide" && (
            <GuideView
              embedded
              onUsePrompt={onUsePrompt}
              onClose={onClose}
              notify={notify}
            />
          )}

          {tab === "usage" && (
            <UsageView
              sessions={sessions}
              agyQuota={agyQuota}
              onRefreshQuota={onRefreshQuota}
            />
          )}

          {tab === "general" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">General</h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Configure composer input, follow-up queueing, sidebar grouping, and diff defaults.
                </p>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <SettingRow
                  title="Send message"
                  description="Choose which keyboard shortcut sends your prompt."
                >
                  <Segmented
                    value={sendKey}
                    onChange={onSendKeyChange}
                    options={[
                      { value: "enter", label: "Enter" },
                      { value: "ctrl+enter", label: "Ctrl+Enter" },
                    ]}
                  />
                </SettingRow>
                <SettingRow
                  title="Follow-up behavior"
                  description="Choose whether prompts sent during a running turn are queued or steer immediately."
                >
                  <Segmented
                    value={queueBehavior}
                    onChange={onQueueBehaviorChange}
                    options={[
                      { value: "queue", label: "Queue" },
                      { value: "immediate", label: "Send Immediately" },
                    ]}
                  />
                </SettingRow>
                <SettingRow
                  title="Default sidebar grouping"
                  description="Group sessions by live activity status or persistent project folders."
                >
                  <Segmented
                    value={sidebarMode}
                    onChange={onSidebarModeChange}
                    options={[
                      { value: "status", label: "Activity" },
                      { value: "project", label: "Workspaces" },
                    ]}
                  />
                </SettingRow>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <SettingRow
                  title="Spellcheck in composer"
                  description="Underline misspelled words while typing prompts."
                >
                  <Toggle
                    checked={prefs.spellcheck}
                    onChange={(spellcheck) => onPrefsChange({ ...prefs, spellcheck })}
                    label="Spellcheck in composer"
                  />
                </SettingRow>
                <SettingRow
                  title="Wrap diff lines"
                  description="Wrap long lines inside the Inspector diff viewer instead of horizontal scrolling."
                >
                  <Toggle
                    checked={prefs.wrapDiffs}
                    onChange={(wrapDiffs) => onPrefsChange({ ...prefs, wrapDiffs })}
                    label="Wrap diff lines"
                  />
                </SettingRow>
                <SettingRow
                  title="Show per-message telemetry"
                  description="Display duration, token delta, cache %, thinking count, and model under each reply."
                >
                  <Toggle
                    checked={prefs.showTelemetry}
                    onChange={(showTelemetry) => onPrefsChange({ ...prefs, showTelemetry })}
                    label="Show per-message telemetry"
                  />
                </SettingRow>
              </div>
            </>
          )}

          {tab === "appearance" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Appearance</h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Customize theme, accent color, interface zoom, and motion preferences.
                </p>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <SettingRow
                  title="Color scheme"
                  description="Switch between Minimal Emerald Dark and crisp Light mode."
                >
                  <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
                    {(["dark", "light"] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onThemeChange(mode)}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-[11px] font-medium capitalize transition ${
                          theme === mode
                            ? "bg-zinc-800 text-zinc-100 shadow-sm"
                            : "text-zinc-400 hover:text-zinc-200"
                        }`}
                      >
                        {mode === "dark" ? <Moon size={11} /> : <Sun size={11} />}
                        {mode}
                      </button>
                    ))}
                  </div>
                </SettingRow>
                <SettingRow
                  title="Accent color"
                  description="Applied to active indicators, highlights, and primary controls."
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ACCENTS.map((a) => {
                      const active = accent === a.key;
                      return (
                        <button
                          key={a.key}
                          type="button"
                          onClick={() => onAccentChange(a.key)}
                          title={a.label}
                          className={`flex h-7 w-7 items-center justify-center rounded-full border transition ${
                            active
                              ? "scale-105 border-zinc-100 ring-2 ring-zinc-500/40"
                              : "border-zinc-700 hover:scale-105"
                          }`}
                          style={{ backgroundColor: a.hex }}
                        >
                          {active && <Check size={12} className="text-white drop-shadow" />}
                        </button>
                      );
                    })}
                  </div>
                </SettingRow>
                <SettingRow
                  title="Interface zoom"
                  description="Scale text and controls across Handoff (also Ctrl +/-/0)."
                >
                  <CustomSelect
                    ariaLabel="Interface zoom"
                    value={String(Math.round(zoom * 100))}
                    onChange={(v) => applyZoom(parseInt(v, 10) / 100)}
                    menuClassName="min-w-[120px]"
                    options={["80", "90", "100", "110", "125", "140"].map((pct) => ({
                      value: pct,
                      label: `${pct}%`,
                    }))}
                  />
                </SettingRow>
                <SettingRow
                  title="Reduce motion"
                  description="Disable spinner and transition animations across the UI."
                >
                  <Toggle
                    checked={prefs.reduceMotion}
                    onChange={(reduceMotion) => onPrefsChange({ ...prefs, reduceMotion })}
                    label="Reduce motion"
                  />
                </SettingRow>
              </div>
            </>
          )}

          {tab === "agent" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  Defaults & Binaries
                </h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Set default agent options for new sessions and override CLI executable paths.
                </p>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <SettingRow
                  title="Default provider"
                  description="Used when creating a fresh session on first launch."
                >
                  <CustomSelect
                    ariaLabel="Default provider"
                    value={cfg.default_provider}
                    onChange={(v) => onSaveConfig({ ...cfg, default_provider: v })}
                    menuClassName="min-w-[160px]"
                    options={[
                      { value: "agy", label: "Antigravity" },
                      { value: "claude", label: "Claude Code" },
                      { value: "codex", label: "Codex CLI" },
                      { value: "opencode", label: "OpenCode" },
                      { value: "gemini", label: "Gemini CLI" },
                      { value: "aider", label: "Aider" },
                      { value: "cursor", label: "Cursor" },
                      { value: "copilot", label: "GitHub Copilot" },
                      { value: "kiro", label: "Kiro" },
                    ]}
                  />
                </SettingRow>
                <SettingRow
                  title="Default effort"
                  description="Fallback thinking effort when a provider has no remembered preference."
                >
                  <CustomSelect
                    ariaLabel="Default effort"
                    value={cfg.default_effort}
                    onChange={(v) => onSaveConfig({ ...cfg, default_effort: v })}
                    menuClassName="min-w-[150px]"
                    options={[
                      { value: "low", label: "Low" },
                      { value: "medium", label: "Medium" },
                      { value: "high", label: "High" },
                      { value: "xhigh", label: "Extra High" },
                      { value: "max", label: "Max" },
                    ]}
                  />
                </SettingRow>
                <SettingRow
                  title="Default permission mode"
                  description="Initial permission policy for newly created sessions."
                >
                  <CustomSelect
                    ariaLabel="Default permission mode"
                    value={cfg.default_permission}
                    onChange={(v) => onSaveConfig({ ...cfg, default_permission: v })}
                    menuClassName="min-w-[160px]"
                    options={[
                      { value: "ask", label: "Ask" },
                      { value: "auto-edit", label: "Auto-Edit" },
                      { value: "full-auto", label: "Full Auto" },
                    ]}
                  />
                </SettingRow>
              </div>

              <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
                <div className="text-[12.5px] font-medium text-zinc-100">Custom Binary Paths</div>
                <p className="text-[11px] text-zinc-500">
                  Leave empty to use auto-detection (checks PATH, npm, .local/bin, and Codex Desktop bundle).
                </p>
                <div className="mt-2 space-y-2">
                  {(
                    [
                      ["agy", "Antigravity (agy)"],
                      ["claude", "Claude Code"],
                      ["codex", "Codex CLI"],
                      ["opencode", "OpenCode"],
                      ["gemini", "Gemini CLI"],
                      ["aider", "Aider"],
                      ["cursor", "Cursor (agent)"],
                      ["copilot", "GitHub Copilot"],
                      ["kiro", "Kiro (kiro-cli)"],
                    ] as const
                  ).map(([id, label]) => (
                    <div key={id} className="flex items-center gap-2">
                      <span className="w-32 shrink-0 text-[11px] font-medium text-zinc-300">
                        {label}
                      </span>
                      <input
                        value={cfg.binary_overrides[id] ?? ""}
                        onChange={(e) =>
                          onSaveConfig({
                            ...cfg,
                            binary_overrides: { ...cfg.binary_overrides, [id]: e.target.value },
                          })
                        }
                        placeholder="Auto-detect"
                        className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[10.5px] text-zinc-200 outline-none focus:border-accent-500"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const picked = await invoke<string | null>("pick_binary_file", {
                            title: `Locate ${label} binary`,
                          });
                          if (picked) {
                            onSaveConfig({
                              ...cfg,
                              binary_overrides: { ...cfg.binary_overrides, [id]: picked },
                            });
                            notify(`Saved binary path for ${label}`);
                          }
                        }}
                        className="rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[10.5px] text-zinc-300 hover:bg-zinc-800"
                        title="Browse…"
                      >
                        <FolderSearch size={12} />
                      </button>
                      {cfg.binary_overrides[id] && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = { ...cfg.binary_overrides };
                            delete next[id];
                            onSaveConfig({ ...cfg, binary_overrides: next });
                            notify(`Cleared override for ${label}`);
                          }}
                          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                          title="Clear override"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "workspaces" && (
            <>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Workspaces</h2>
                  <p className="mt-0.5 text-[11.5px] text-zinc-400">
                    Saved project folders displayed permanently in the sidebar and switcher.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const picked = await invoke<string | null>("pick_folder", {
                      title: "Add Project / Workspace Folder",
                    });
                    if (picked && !cfg.workspaces.includes(picked)) {
                      onSaveConfig({ ...cfg, workspaces: [picked, ...cfg.workspaces] });
                      notify(`Added workspace: ${picked}`);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-[11.5px] font-medium text-white hover:bg-accent-500"
                >
                  <Plus size={12} /> Add folder
                </button>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                {cfg.workspaces.length === 0 ? (
                  <div className="p-6 text-center text-[11.5px] text-zinc-500">
                    No saved workspaces yet. Click <strong>Add folder</strong> above.
                  </div>
                ) : (
                  cfg.workspaces.map((ws) => (
                    <div
                      key={ws}
                      className="flex items-center justify-between gap-2 border-b border-zinc-800/70 px-4 py-2.5 last:border-b-0"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FolderOpen size={13} className="shrink-0 text-accent-400/80" />
                        <span className="truncate font-mono text-[11px] text-zinc-200">{ws}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            invoke("open_target", { target: ws, kind: "explorer" }).catch(() => {})
                          }
                          className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          title="Open in Explorer"
                        >
                          <ExternalLink size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onSaveConfig({
                              ...cfg,
                              workspaces: cfg.workspaces.filter((x) => x !== ws),
                            })
                          }
                          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                          title="Remove from list"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {tab === "shortcuts" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  Keyboard Shortcuts
                </h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Fast keyboard navigation across sessions, diffs, and suite apps.
                </p>
              </div>
              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                {[
                  ["New session", "Ctrl + Shift + N"],
                  ["Send prompt", sendKey === "enter" ? "Enter" : "Ctrl + Enter"],
                  ["Paste image / file", "Ctrl + V"],
                  ["Save in inline editor", "Ctrl + S"],
                  ["Open workspace in PushPull", "Ctrl + Alt + R"],
                  ["Open Terminal in workspace", "Ctrl + Alt + T"],
                  ["Isolate in new Git worktree", "Ctrl + Alt + W"],
                  ["Zoom in / out / reset", "Ctrl + / - / 0"],
                  ["Close overlay / modal", "Esc"],
                ].map(([label, keys]) => (
                  <div
                    key={label}
                    className="flex items-center justify-between border-b border-zinc-800/70 px-4 py-2.5 last:border-b-0"
                  >
                    <span className="text-[12px] text-zinc-200">{label}</span>
                    <kbd className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "about" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  About & Diagnostics
                </h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Handoff multi-agent command center — lightweight native Windows build.
                </p>
              </div>
              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <SettingRow
                  title="Handoff v0.1"
                  description="Tauri v2 · Rust async backend · React 19 · Tailwind v4 · Instrument Sans & Geist Mono"
                >
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                    Local
                  </span>
                </SettingRow>
                <SettingRow
                  title="Config & Diagnostic Logs"
                  description="Inspect config.json, pasted files, and last_<provider>_stdout.log files."
                >
                  <button
                    type="button"
                    onClick={() => {
                      invoke("open_app_data_dir").catch(() =>
                        notify("Check %APPDATA%\\Handoff in Explorer")
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <FolderOpen size={12} /> Open Folder
                  </button>
                </SettingRow>
                <SettingRow
                  title="Backup SQLite Database"
                  description="Create a timestamped snapshot copy of handoff.sqlite in %APPDATA%\\Handoff."
                >
                  <button
                    type="button"
                    onClick={() => {
                      invoke<string>("export_db_backup")
                        .then((p) => notify(`Backup saved: ${p}`))
                        .catch((e) => notify(`Backup failed: ${String(e)}`));
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-accent-500/40 bg-accent-500/10 px-3 py-1.5 text-[11px] font-medium text-accent-300 hover:bg-accent-500/20"
                  >
                    Backup DB
                  </button>
                </SettingRow>
                <SettingRow
                  title="Clear saved sessions"
                  description="Remove all local conversation history from Handoff (does not delete CLI logs)."
                >
                  {confirmClear ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onClearSessions();
                          setConfirmClear(false);
                          notify("Cleared all saved sessions");
                        }}
                        className="rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-rose-500"
                      >
                        Confirm Clear
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmClear(true)}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      Clear sessions…
                    </button>
                  )}
                </SettingRow>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
