import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  BarChart3,
  Bell,
  Blocks,
  Check,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  Globe,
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
import type { AgyQuotaItem } from "./UsageView";

const AccountsView = lazy(() =>
  import("./AccountsView").then((m) => ({ default: m.AccountsView }))
);
const ExtensionsView = lazy(() =>
  import("./ExtensionsView").then((m) => ({ default: m.ExtensionsView }))
);
const UsageView = lazy(() =>
  import("./UsageView").then((m) => ({ default: m.UsageView }))
);

const TabFallback = () => (
  <div className="flex h-40 items-center justify-center text-xs text-zinc-500">Loading…</div>
);
import logoUrl from "../assets/logo.png";
import { applyZoom } from "../zoom";
import { getShortcuts } from "../shortcuts";
import { Segmented, SettingRow, Toggle } from "./ui";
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
  | "notifications"
  | "usage"
  | "providers"
  | "extensions"
  | "agent"
  | "workspaces"
  | "about";

export interface AppPreferences {
  spellcheck: boolean;
  wrapDiffs: boolean;
  showTelemetry: boolean;
  reduceMotion: boolean;
  conversationWidth: "narrow" | "default" | "wide" | "fill";
  conversationSteps: "default" | "verbose";
  showQuotaRing: boolean;
  notificationsEnabled: boolean;
  notifyPermissions: boolean;
  notifyQuestions: boolean;
  notifyErrors: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  timelineDetail: number;
  showThinking: boolean;
  showTools: boolean;
  showChangedFilesBar: boolean;
  uiFont: string;
  codeFont: string;
  autoTitleMode: string;
  showComposerHints?: boolean;
  autoOfferUrlAttach?: boolean;
  showPresetStarters?: boolean;
  monthlyBudgetUsd?: number;
  quotaWarnPct?: number;
  providerBudgets?: Record<string, number>;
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
  onOpenPresets?: (tab?: "prompts" | "links") => void;
  onOpenSession?: (sessionId: string) => void;
  promptsCount?: number;
  savedLinksCount?: number;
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
      { id: "appearance", label: "Appearance", keywords: "theme dark light accent color zoom font motion width steps quota", icon: Palette },
      { id: "shortcuts", label: "Keyboard Shortcuts", keywords: "keys hotkeys ctrl shift alt", icon: Keyboard },
      { id: "notifications", label: "Notifications", keywords: "alerts sound volume desktop notifications", icon: Bell },
    ],
  },
  {
    heading: "Providers & Hub",
    items: [
      { id: "providers", label: "Providers & Auth", keywords: "accounts login install byok ollama api keys", icon: Users },
      { id: "extensions", label: "MCP & Skills", keywords: "mcp servers plugins skills rules hooks", icon: Blocks },
      { id: "usage", label: "Usage & Quotas", keywords: "tokens cost spend quota limit antigravity", icon: BarChart3 },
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
  onOpenPresets,
  onOpenSession,
  promptsCount = 0,
  savedLinksCount = 0,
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
  const [wsSearch, setWsSearch] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [byokProviders, setByokProviders] = useState<
    Array<{ id: string; label: string; default_model: string; enabled: boolean }>
  >([]);

  useEffect(() => {
    let cancelled = false;
    invoke<Array<{ id: string; label: string; default_model: string; enabled: boolean }>>(
      "load_byok_providers"
    )
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setByokProviders(list.filter((p) => p.enabled && p.default_model?.trim()));
        }
      })
      .catch(() => {
        /* ignore */
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
    <div className="@container fixed inset-0 z-40 overflow-hidden bg-zinc-950 text-xs">
      <div className="flex h-full w-full flex-col overflow-hidden @[720px]:flex-row">
      {/* Compact Top Bar for narrow / high-zoom viewports */}
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-zinc-800/80 bg-zinc-900/50 px-3 py-2 @[720px]:hidden">
        <button
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800"
        >
          <ArrowLeft size={12} /> Back
        </button>
        {filteredGroups.flatMap((g) => g.items).map((it) => {
          const Icon = it.icon;
          const active = tab === it.id;
          return (
            <button
              key={it.id}
              type="button"
              onClick={() => setTab(it.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                active ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              <Icon size={12} className="shrink-0" />
              <span>{it.label}</span>
            </button>
          );
        })}
      </div>

      {/* Left Navigation Rail (full mode on wide viewports) */}
      <aside className="hidden w-[224px] shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/35 p-3 @[720px]:flex">
        <button
          onClick={onClose}
          className="mb-3 flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
        >
          <ArrowLeft size={13} /> Back to app
        </button>

        <div className="mb-3 flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/90 px-2.5 py-1.5 transition focus-within:border-zinc-500 focus-within:ring-1 focus-within:ring-zinc-500/35">
          <Search size={11} className="shrink-0 text-zinc-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search settings…"
            className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none focus:outline-none focus-visible:outline-none placeholder:text-zinc-500"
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

      {/* Main Settings Content (uniform width across all tabs) */}
      <div className="min-w-0 flex-1 overflow-y-auto p-6 sm:p-8">
        <div className="mx-auto w-full max-w-4xl space-y-6">
          {tab === "providers" && (
            <Suspense fallback={<TabFallback />}>
              <AccountsView
                embedded
                agents={agents}
                cfg={cfg}
                onSaveConfig={onSaveConfig}
                onRedetect={onRedetect}
                onClose={onClose}
                notify={notify}
              />
            </Suspense>
          )}

          {tab === "extensions" && (
            <Suspense fallback={<TabFallback />}>
              <ExtensionsView
                embedded
                workspaceCwd={workspaceCwd}
                onOpenFile={onOpenFile}
                onClose={onClose}
                notify={notify}
              />
            </Suspense>
          )}

          {tab === "usage" && (
            <Suspense fallback={<TabFallback />}>
              <UsageView
                sessions={sessions}
                agents={agents}
                agyQuota={agyQuota}
                budgets={{
                  monthlyBudgetUsd: prefs.monthlyBudgetUsd ?? 0,
                  quotaWarnPct: prefs.quotaWarnPct ?? 20,
                  providerBudgets: prefs.providerBudgets ?? {},
                }}
                onBudgetsChange={(next) =>
                  onPrefsChange({
                    ...prefs,
                    monthlyBudgetUsd: next.monthlyBudgetUsd,
                    quotaWarnPct: next.quotaWarnPct,
                    providerBudgets: next.providerBudgets,
                  })
                }
                onRefreshQuota={onRefreshQuota}
                onOpenSession={(sid) => {
                  onOpenSession?.(sid);
                  onClose();
                }}
                onOpenProviders={() => setTab("providers")}
                notify={notify}
              />
            </Suspense>
          )}

          {tab === "general" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">General</h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Configure composer input, follow-up queueing, sidebar grouping, and diff defaults.
                </p>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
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

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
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
                <SettingRow
                  title="Auto-generate chat titles"
                  description="Summarize each chat once after the first reply. Auto prefers BYOK/local models before using the active CLI."
                >
                  <CustomSelect
                    value={prefs.autoTitleMode || "auto"}
                    onChange={(autoTitleMode) => onPrefsChange({ ...prefs, autoTitleMode })}
                    ariaLabel="Auto-generate chat titles"
                    className="w-52"
                    options={[
                      { value: "auto", label: "Auto (BYOK / Active CLI)" },
                      ...byokProviders.map((p) => ({
                        value: `byok:${p.id}`,
                        label: `${p.label} (${p.default_model})`,
                      })),
                      { value: "off", label: "Off (first prompt snippet)" },
                    ]}
                  />
                </SettingRow>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Composer, Presets &amp; Context
                </div>
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                  <SettingRow
                    title="Prompt presets & saved doc links"
                    description={`${promptsCount} saved prompt preset${promptsCount === 1 ? "" : "s"} · ${savedLinksCount} cached doc link${savedLinksCount === 1 ? "" : "s"}. Supports Parrot import and {var} templates.`}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onOpenPresets?.("prompts")}
                        className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        Manage Presets
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenPresets?.("links")}
                        className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                      >
                        Doc Links
                      </button>
                    </div>
                  </SettingRow>
                  <SettingRow
                    title="Show `/` & `@` hint strip"
                    description="Display the subtle keyboard shortcut hint directly beneath the composer."
                  >
                    <Toggle
                      checked={prefs.showComposerHints !== false}
                      onChange={(showComposerHints) => onPrefsChange({ ...prefs, showComposerHints })}
                      label="Show composer hint strip"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Show pinned starters on empty chats"
                    description="Display pinned prompt presets as quick-launch chips under the centered composer."
                  >
                    <Toggle
                      checked={prefs.showPresetStarters !== false}
                      onChange={(showPresetStarters) => onPrefsChange({ ...prefs, showPresetStarters })}
                      label="Show pinned preset starters"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Offer URL-to-Markdown on paste"
                    description="Show a subtle one-click Attach bar when you paste a bare http(s) URL into the composer."
                  >
                    <Toggle
                      checked={prefs.autoOfferUrlAttach !== false}
                      onChange={(autoOfferUrlAttach) => onPrefsChange({ ...prefs, autoOfferUrlAttach })}
                      label="Offer URL-to-Markdown on paste"
                    />
                  </SettingRow>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Timeline
                </div>
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                  <div className="space-y-2.5 border-b border-zinc-800/70 px-4 py-3.5">
                    <div>
                      <div className="text-[12.5px] font-medium text-zinc-100">Timeline detail</div>
                      <div className="text-[11px] text-zinc-400">
                        Choose how much detail appears in the session timeline.
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={1}
                      value={prefs.timelineDetail}
                      onChange={(e) => {
                        const v = parseInt(e.target.value, 10) || 0;
                        onPrefsChange({
                          ...prefs,
                          timelineDetail: v,
                          showThinking: v >= 2,
                          showTools: v >= 1,
                          showTelemetry: v >= 1,
                          conversationSteps: v >= 3 ? "verbose" : "default",
                        });
                      }}
                      className="w-full accent-[var(--color-accent-500)]"
                    />
                    <div className="flex justify-between font-mono text-[10px] text-zinc-500">
                      {["Minimal", "Balanced", "Detailed", "Full"].map((lbl, idx) => (
                        <span
                          key={lbl}
                          className={prefs.timelineDetail === idx ? "font-semibold text-zinc-200" : ""}
                        >
                          {lbl}
                        </span>
                      ))}
                    </div>
                  </div>
                  <SettingRow
                    title="Thinking blocks"
                    description="Display model reasoning blocks inside replies."
                  >
                    <Toggle
                      checked={prefs.showThinking}
                      onChange={(showThinking) => onPrefsChange({ ...prefs, showThinking })}
                      label="Thinking blocks"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Tool calls"
                    description="Display shell commands, edits, and tool cards inline."
                  >
                    <Toggle
                      checked={prefs.showTools}
                      onChange={(showTools) => onPrefsChange({ ...prefs, showTools })}
                      label="Tool calls"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Changed files bar"
                    description="Show the summary list of modified files above the composer."
                  >
                    <Toggle
                      checked={prefs.showChangedFilesBar}
                      onChange={(showChangedFilesBar) =>
                        onPrefsChange({ ...prefs, showChangedFilesBar })
                      }
                      label="Changed files bar"
                    />
                  </SettingRow>
                </div>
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

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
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
                          aria-label={`Accent color: ${a.label}`}
                          aria-pressed={active}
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
                  title="UI Font"
                  description="Font family used throughout the interface (default: Instrument Sans)."
                >
                  <input
                    value={prefs.uiFont}
                    onChange={(e) => onPrefsChange({ ...prefs, uiFont: e.target.value })}
                    placeholder="Instrument Sans"
                    className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-100 focus:border-zinc-500"
                  />
                </SettingRow>
                <SettingRow
                  title="Code Font"
                  description="Monospace font used in code blocks, diffs, and telemetry."
                >
                  <input
                    value={prefs.codeFont}
                    onChange={(e) => onPrefsChange({ ...prefs, codeFont: e.target.value })}
                    placeholder="Geist Mono"
                    className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 focus:border-zinc-500"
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

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Chat Layout
                </div>
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                  <SettingRow
                    title="Conversation width"
                    description="Maximum reading width for the chat column and composer."
                  >
                    <Segmented
                      value={prefs.conversationWidth}
                      onChange={(conversationWidth) =>
                        onPrefsChange({ ...prefs, conversationWidth })
                      }
                      options={[
                        { value: "narrow", label: "Narrow" },
                        { value: "default", label: "Default" },
                        { value: "wide", label: "Wide" },
                        { value: "fill", label: "Fill" },
                      ]}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Conversation steps"
                    description="Choose whether thinking and tool steps start collapsed or expanded."
                  >
                    <Segmented
                      value={prefs.conversationSteps}
                      onChange={(conversationSteps) =>
                        onPrefsChange({ ...prefs, conversationSteps })
                      }
                      options={[
                        { value: "default", label: "Default" },
                        { value: "verbose", label: "Verbose" },
                      ]}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Context and quota indicator"
                    description="Show circular context/quota ring next to the send button in composer."
                  >
                    <Toggle
                      checked={prefs.showQuotaRing}
                      onChange={(showQuotaRing) => onPrefsChange({ ...prefs, showQuotaRing })}
                      label="Context and quota indicator"
                    />
                  </SettingRow>
                </div>
              </div>
            </>
          )}

          {tab === "notifications" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  Notifications
                </h2>
                <p className="mt-0.5 text-[11.5px] text-zinc-400">
                  Manage system notification and sound preferences when an agent finishes or hits an error.
                </p>
              </div>
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    Desktop Notifications
                  </div>
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                    <SettingRow
                      title="Agent finished"
                      description="Show a system notification when a background agent completes."
                    >
                      <Toggle
                        checked={prefs.notificationsEnabled}
                        onChange={(notificationsEnabled) =>
                          onPrefsChange({ ...prefs, notificationsEnabled })
                        }
                        label="Agent finished"
                      />
                    </SettingRow>
                    <SettingRow
                      title="Permissions required"
                      description="Show a system notification when approval is required."
                    >
                      <Toggle
                        checked={prefs.notifyPermissions}
                        onChange={(notifyPermissions) =>
                          onPrefsChange({ ...prefs, notifyPermissions })
                        }
                        label="Permissions required"
                      />
                    </SettingRow>
                    <SettingRow
                      title="Questions asked"
                      description="Show a system notification when the agent asks a question."
                    >
                      <Toggle
                        checked={prefs.notifyQuestions}
                        onChange={(notifyQuestions) =>
                          onPrefsChange({ ...prefs, notifyQuestions })
                        }
                        label="Questions asked"
                      />
                    </SettingRow>
                    <SettingRow
                      title="Errors"
                      description="Show a system notification when an error occurs."
                    >
                      <Toggle
                        checked={prefs.notifyErrors}
                        onChange={(notifyErrors) =>
                          onPrefsChange({ ...prefs, notifyErrors })
                        }
                        label="Errors"
                      />
                    </SettingRow>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                    Sound
                  </div>
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                    <SettingRow
                      title="Enable sounds for agent"
                      description="Play a subtle chime when a task completes or requires attention."
                    >
                      <Toggle
                        checked={prefs.soundEnabled}
                        onChange={(soundEnabled) => onPrefsChange({ ...prefs, soundEnabled })}
                        label="Enable sounds for agent"
                      />
                    </SettingRow>
                    <SettingRow
                      title="Volume"
                      description="Adjust the volume of agent notification chimes."
                    >
                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={prefs.soundVolume}
                          disabled={!prefs.soundEnabled}
                          onChange={(e) =>
                            onPrefsChange({
                              ...prefs,
                              soundVolume: parseInt(e.target.value, 10) || 0,
                            })
                          }
                          className="w-32 accent-[var(--color-accent-500)] disabled:opacity-40"
                        />
                        <span className="w-9 text-right font-mono text-[11px] text-zinc-300">
                          {prefs.soundVolume}%
                        </span>
                      </div>
                    </SettingRow>
                  </div>
                </div>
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

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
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
                        className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[10.5px] text-zinc-200 outline-none focus:border-zinc-500"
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

          {tab === "workspaces" && (() => {
            const q = wsSearch.trim().toLowerCase();
            const list = q
              ? cfg.workspaces.filter((ws) => ws.toLowerCase().includes(q))
              : cfg.workspaces;
            return (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Projects</h2>
                    <p className="mt-0.5 text-[11.5px] text-zinc-400">
                      Manage saved project folders displayed in the sidebar and switcher.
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
                    className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-zinc-800"
                  >
                    <Plus size={13} /> Add project
                  </button>
                </div>

                <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 focus-within:border-zinc-600">
                  <Search size={12} className="shrink-0 text-zinc-500" />
                  <input
                    value={wsSearch}
                    onChange={(e) => setWsSearch(e.target.value)}
                    placeholder="Search projects…"
                    className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-200 placeholder:text-zinc-500"
                  />
                  {wsSearch && (
                    <button type="button" onClick={() => setWsSearch("")} className="text-zinc-500 hover:text-zinc-200">
                      <X size={11} />
                    </button>
                  )}
                </div>

                <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                  {list.length === 0 ? (
                    <div className="p-6 text-center text-[11.5px] text-zinc-500">
                      {q ? "No matching projects." : "No saved projects yet."}
                    </div>
                  ) : (
                    list.map((ws) => {
                      const name = ws.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || ws;
                      const initial = (name[0] || "P").toUpperCase();
                      return (
                        <div
                          key={ws}
                          className="flex items-center justify-between gap-2 border-b border-zinc-800/70 px-4 py-2.5 last:border-b-0"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[10.5px] font-semibold text-zinc-300">
                              {initial}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-[12px] font-medium text-zinc-100">{name}</div>
                              <div className="truncate font-mono text-[10px] text-zinc-500">{ws}</div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                invoke("open_target", { target: ws, kind: "explorer" }).catch(() => {})
                              }
                              className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                              aria-label="Open in Explorer"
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
                              aria-label="Remove project"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            );
          })()}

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
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
                {getShortcuts(sendKey).map(({ label, keys }) => (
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
            <div className="space-y-8">
              <div className="flex flex-col items-center py-6 text-center">
                <img
                  src={logoUrl}
                  alt="Handoff"
                  className="h-12 w-12 rounded-2xl border border-zinc-800 object-cover shadow-lg"
                />
                <div className="mt-3 text-2xl font-semibold tracking-tight text-zinc-100">
                  Handoff
                </div>
                <div className="mt-1 font-mono text-[11px] text-zinc-500">Version 0.1.0</div>
                <div className="mt-4 max-w-md space-y-1.5 text-[12px] leading-relaxed text-zinc-400">
                  <p>
                    Written &amp; designed by{" "}
                    <span className="font-semibold text-zinc-200">Aakarsh Goyal</span> (
                    <span className="font-mono text-zinc-300">goyalaakarsh</span>)
                  </p>
                  <p className="text-[11px] text-zinc-500">
                    Tauri v2 · Rust async backend · React 19 · Tailwind v4 · Instrument Sans &amp; Geist Mono
                  </p>
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      invoke("open_target", {
                        target: "https://aakarshgoyal.in",
                        kind: "browser",
                      }).catch(() => {})
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-950 transition hover:opacity-90"
                  >
                    <Globe size={12} /> aakarshgoyal.in
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      invoke("open_target", {
                        target: "https://github.com/goyalaakarsh",
                        kind: "browser",
                      }).catch(() => {})
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-zinc-800"
                  >
                    <ExternalLink size={12} /> github.com/goyalaakarsh
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">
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
            </div>
          )}
        </div>
      </div>
      </div>
    </div>
  );
};
