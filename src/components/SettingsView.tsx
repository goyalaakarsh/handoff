import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  BarChart3,
  Bell,
  Blocks,
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  Globe,
  Info,
  Keyboard,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Upload,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { CustomSelect } from "./CustomSelect";
import type { AgyQuotaItem } from "./UsageView";
import type { ShellProfile } from "./TerminalPanel";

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

const UI_FONT_PRESETS = ["Instrument Sans", "Segoe UI", "Inter", "Geist", "System UI"];
const CODE_FONT_PRESETS = [
  "Geist Mono",
  "JetBrains Mono",
  "Cascadia Code",
  "Fira Code",
  "Consolas",
];

export type SettingsTab =
  | "general"
  | "appearance"
  | "terminal"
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
  // Personalization & Density
  uiDensity?: "compact" | "comfortable" | "spacious";
  chatFontSize?: number;
  // Terminal personalization
  terminalShell?: string;
  terminalFontSize?: number;
  terminalCursorStyle?: "bar" | "block" | "underline";
  terminalCursorBlink?: boolean;
  terminalScrollback?: number;
  terminalLineHeight?: number;
  terminalCopyOnSelect?: boolean;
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
  onResetPrefs?: () => void;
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
      { id: "general", label: "General", keywords: "send enter queue steer spellcheck diff wrap telemetry sidebar title presets hints timeline", icon: SlidersHorizontal },
      { id: "appearance", label: "Appearance", keywords: "theme dark light accent color zoom font density motion width steps quota size", icon: Palette },
      { id: "terminal", label: "Terminal", keywords: "shell pwsh powershell bash cmd wsl cursor scrollback font copy select height", icon: Terminal },
      { id: "notifications", label: "Notifications", keywords: "alerts sound volume chime desktop permissions errors test", icon: Bell },
      { id: "shortcuts", label: "Keyboard Shortcuts", keywords: "keys hotkeys ctrl shift alt", icon: Keyboard },
    ],
  },
  {
    heading: "Providers & Hub",
    items: [
      { id: "providers", label: "Providers & Auth", keywords: "accounts login install byok ollama api keys", icon: Users },
      { id: "extensions", label: "MCP & Skills", keywords: "mcp servers plugins skills rules hooks", icon: Blocks },
      { id: "usage", label: "Usage & Quotas", keywords: "tokens cost spend quota limit antigravity budget", icon: BarChart3 },
    ],
  },
  {
    heading: "Agent",
    items: [
      { id: "agent", label: "Defaults & Binaries", keywords: "provider model effort permission cli path override detect", icon: Sparkles },
      { id: "workspaces", label: "Workspaces", keywords: "projects folders directories add remove open terminal explorer", icon: FolderOpen },
    ],
  },
  {
    heading: "System",
    items: [
      { id: "about", label: "About & Backups", keywords: "version logs config backup export import clear reset sessions diagnostics", icon: Info },
    ],
  },
];

// Flat setting index for instant global search jumps
const SEARCH_INDEX: Array<{ tab: SettingsTab; tabLabel: string; title: string; desc: string }> = [
  { tab: "general", tabLabel: "General", title: "Send message shortcut", desc: "Enter or Ctrl+Enter" },
  { tab: "general", tabLabel: "General", title: "Follow-up behavior", desc: "Queue or send immediately while running" },
  { tab: "general", tabLabel: "General", title: "Sidebar grouping", desc: "Activity status or project workspaces" },
  { tab: "general", tabLabel: "General", title: "Spellcheck in composer", desc: "Underline misspelled words" },
  { tab: "general", tabLabel: "General", title: "Wrap diff lines", desc: "Inspector diff viewer wrapping" },
  { tab: "general", tabLabel: "General", title: "Per-message telemetry", desc: "Duration, tokens, cache %, model" },
  { tab: "general", tabLabel: "General", title: "Auto-generate chat titles", desc: "Auto BYOK or active CLI" },
  { tab: "general", tabLabel: "General", title: "Prompt presets & doc links", desc: "Manage saved prompts and cached links" },
  { tab: "general", tabLabel: "General", title: "Timeline detail", desc: "Minimal, Balanced, Detailed, Full" },
  { tab: "appearance", tabLabel: "Appearance", title: "Color scheme (Theme)", desc: "Dark or Light mode" },
  { tab: "appearance", tabLabel: "Appearance", title: "Accent color", desc: "Emerald, Cobalt, Violet, Amber, Rose, Cyan" },
  { tab: "appearance", tabLabel: "Appearance", title: "Interface zoom", desc: "80% to 140% scaling" },
  { tab: "appearance", tabLabel: "Appearance", title: "UI & Code fonts", desc: "Instrument Sans, Geist Mono, JetBrains Mono" },
  { tab: "appearance", tabLabel: "Appearance", title: "UI density & chat font size", desc: "Compact, comfortable, spacious spacing" },
  { tab: "appearance", tabLabel: "Appearance", title: "Conversation width", desc: "Narrow, default, wide, fill" },
  { tab: "appearance", tabLabel: "Appearance", title: "Reduce motion", desc: "Disable animations" },
  { tab: "terminal", tabLabel: "Terminal", title: "Default shell profile", desc: "PowerShell 7, PS 5.1, cmd, Git Bash, WSL" },
  { tab: "terminal", tabLabel: "Terminal", title: "Terminal font size", desc: "10px to 20px" },
  { tab: "terminal", tabLabel: "Terminal", title: "Cursor style & blink", desc: "Bar, block, or underline cursor" },
  { tab: "terminal", tabLabel: "Terminal", title: "Scrollback buffer", desc: "2,000 to 25,000 lines" },
  { tab: "terminal", tabLabel: "Terminal", title: "Copy on select", desc: "Automatically copy highlighted text" },
  { tab: "notifications", tabLabel: "Notifications", title: "Agent finished alerts", desc: "Desktop notification on completion" },
  { tab: "notifications", tabLabel: "Notifications", title: "Permissions & questions alerts", desc: "Notify when input needed" },
  { tab: "notifications", tabLabel: "Notifications", title: "Error alerts", desc: "Notify when an agent fails" },
  { tab: "notifications", tabLabel: "Notifications", title: "Chime sound & volume", desc: "Preview notification audio" },
  { tab: "agent", tabLabel: "Defaults & Binaries", title: "Default provider & effort", desc: "Fresh session defaults" },
  { tab: "agent", tabLabel: "Defaults & Binaries", title: "Custom binary paths", desc: "Override CLI executables" },
  { tab: "workspaces", tabLabel: "Workspaces", title: "Project folders", desc: "Add, search, open in terminal/explorer" },
  { tab: "about", tabLabel: "About & Backups", title: "Backup SQLite database", desc: "Snapshot handoff.sqlite" },
  { tab: "about", tabLabel: "About & Backups", title: "Export / Import settings JSON", desc: "Back up or restore preferences" },
  { tab: "about", tabLabel: "About & Backups", title: "Reset preferences", desc: "Restore default settings" },
  { tab: "about", tabLabel: "About & Backups", title: "Clear saved sessions", desc: "Delete local conversation history" },
];

function SectionCard({
  title,
  description,
  children,
}: {
  title?: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      {(title || description) && (
        <div className="px-0.5">
          {title && (
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              {title}
            </div>
          )}
          {description && (
            <div className="mt-0.5 text-[11px] text-zinc-500">{description}</div>
          )}
        </div>
      )}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40">{children}</div>
    </div>
  );
}

function playPreviewChime(volumePct: number, freq = 660) {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.value = Math.max(0.01, (volumePct / 100) * 0.14);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    /* ignore */
  }
}

function categorizeShortcut(label: string): string {
  const l = label.toLowerCase();
  if (l.includes("terminal")) return "Terminal";
  if (l.includes("prompt") || l.includes("paste") || l.includes("conversation") || l.includes("chat")) return "Chat & Composer";
  if (l.includes("diff") || l.includes("editor") || l.includes("save") || l.includes("file") || l.includes("worktree")) return "Editor & Git";
  if (l.includes("zoom") || l.includes("sidebar") || l.includes("panel") || l.includes("settings") || l.includes("overlay") || l.includes("browser")) return "View & Windows";
  return "Navigation";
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
  onResetPrefs,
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
  const [shortcutSearch, setShortcutSearch] = useState("");
  const [wsSearch, setWsSearch] = useState("");
  const [manualWsPath, setManualWsPath] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmResetPrefs, setConfirmResetPrefs] = useState(false);
  const [shells, setShells] = useState<ShellProfile[]>([]);
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported"
  );
  const [byokProviders, setByokProviders] = useState<
    Array<{ id: string; label: string; default_model: string; enabled: boolean }>
  >([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Escape clears search first before closing Settings
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (search) {
          e.stopPropagation();
          setSearch("");
          return;
        }
        onClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [search, onClose]);

  // Refresh BYOK list whenever visiting General tab (fixes stale dropdown!)
  useEffect(() => {
    if (tab !== "general") return;
    let cancelled = false;
    invoke<Array<{ id: string; label: string; default_model: string; enabled: boolean }>>(
      "load_byok_providers"
    )
      .then((list) => {
        if (!cancelled && Array.isArray(list)) {
          setByokProviders(list.filter((p) => p.enabled && p.default_model?.trim()));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab]);

  // Load shell profiles when visiting Terminal or About tab
  useEffect(() => {
    if (tab !== "terminal" && tab !== "about") return;
    let cancelled = false;
    invoke<ShellProfile[]>("pty_list_shells")
      .then((list) => {
        if (!cancelled && Array.isArray(list)) setShells(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tab]);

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

  const settingHits = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];
    return SEARCH_INDEX.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.desc.toLowerCase().includes(q) ||
        item.tabLabel.toLowerCase().includes(q)
    ).slice(0, 6);
  }, [search]);

  const handleExportSettings = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      theme,
      accent,
      zoom,
      sendKey,
      queueBehavior,
      sidebarMode,
      prefs,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `handoff-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify("Exported settings JSON");
  };

  const handleImportSettings = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        if (parsed.theme === "dark" || parsed.theme === "light") onThemeChange(parsed.theme);
        if (typeof parsed.accent === "string") onAccentChange(parsed.accent);
        if (typeof parsed.zoom === "number" && parsed.zoom >= 0.7 && parsed.zoom <= 1.6) {
          applyZoom(parsed.zoom);
        }
        if (parsed.sendKey === "enter" || parsed.sendKey === "ctrl+enter") {
          onSendKeyChange(parsed.sendKey);
        }
        if (parsed.queueBehavior === "queue" || parsed.queueBehavior === "immediate") {
          onQueueBehaviorChange(parsed.queueBehavior);
        }
        if (parsed.sidebarMode === "status" || parsed.sidebarMode === "project") {
          onSidebarModeChange(parsed.sidebarMode);
        }
        if (parsed.prefs && typeof parsed.prefs === "object") {
          onPrefsChange({ ...prefs, ...parsed.prefs });
        }
        notify("Imported settings successfully");
      } catch {
        notify("Invalid settings JSON file");
      }
    };
    reader.readAsText(file);
  };

  const installedAgentsCount = agents.filter((a) => a.installed).length;
  const activeShellLabel =
    shells.find((s) => s.id === prefs.terminalShell)?.label ||
    shells[0]?.label ||
    "Auto-detect";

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

        {/* Left Navigation Rail */}
        <aside className="hidden w-[232px] shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/35 p-3 @[720px]:flex">
          <div className="mb-3 flex items-center justify-between">
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
            >
              <ArrowLeft size={13} /> Back to app
            </button>
            <kbd className="rounded border border-zinc-800 bg-zinc-950 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-500">
              Esc
            </kbd>
          </div>

          <div className="mb-3 flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-950/90 px-2.5 py-1.5 transition focus-within:border-zinc-500 focus-within:ring-1 focus-within:ring-zinc-500/35">
            <Search size={11} className="shrink-0 text-zinc-500" />
            <input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search settings…"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-200 outline-none placeholder:text-zinc-500"
            />
            {search && (
              <button onClick={() => setSearch("")} className="text-zinc-500 hover:text-zinc-200">
                <X size={10} />
              </button>
            )}
          </div>

          {/* Instant setting jump results when searching */}
          {settingHits.length > 0 && (
            <div className="mb-3 space-y-1 rounded-lg border border-zinc-800 bg-zinc-950/90 p-1.5">
              <div className="px-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Jump to setting
              </div>
              {settingHits.map((h) => (
                <button
                  key={`${h.tab}-${h.title}`}
                  type="button"
                  onClick={() => {
                    setTab(h.tab);
                    setSearch("");
                  }}
                  className="flex w-full flex-col rounded-md px-2 py-1 text-left transition hover:bg-zinc-800/80"
                >
                  <span className="text-[11px] font-medium text-zinc-200">{h.title}</span>
                  <span className="text-[10px] text-zinc-500">
                    {h.tabLabel} · {h.desc}
                  </span>
                </button>
              ))}
            </div>
          )}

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

          {/* Compact footer metadata */}
          <div className="mt-3 border-t border-zinc-800/70 pt-2.5 text-[10px] text-zinc-500">
            <div className="flex items-center justify-between px-1">
              <span>Handoff v0.1.0</span>
              <span className="font-mono text-zinc-400">{Math.round(zoom * 100)}%</span>
            </div>
          </div>
        </aside>

        {/* Main Settings Content */}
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

                <SectionCard title="Behavior & Navigation">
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
                </SectionCard>

                <SectionCard title="Editor, Diff & Chat">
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
                      className="w-56"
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
                </SectionCard>

                <SectionCard title="Composer, Presets & Context">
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
                </SectionCard>

                <SectionCard title="Timeline Detail">
                  <div className="space-y-2.5 border-b border-zinc-800/70 px-4 py-3.5">
                    <div>
                      <div className="text-[12.5px] font-medium text-zinc-100">Timeline preset</div>
                      <div className="text-[11px] text-zinc-400">
                        Quickly adjust how much reasoning and tool activity appears inline.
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
                          className={prefs.timelineDetail === idx ? "font-semibold text-accent-400" : ""}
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
                </SectionCard>
              </>
            )}

            {tab === "appearance" && (
              <>
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Appearance</h2>
                  <p className="mt-0.5 text-[11.5px] text-zinc-400">
                    Customize theme, accent color, fonts, density, zoom, and chat layout.
                  </p>
                </div>

                {/* Live Theme & Accent Preview */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(["dark", "light"] as const).map((mode) => {
                    const active = theme === mode;
                    const isDark = mode === "dark";
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onThemeChange(mode)}
                        className={`group rounded-xl border p-3 text-left transition ${
                          active
                            ? "border-accent-500 ring-1 ring-accent-500/40"
                            : "border-zinc-800 hover:border-zinc-700"
                        } ${isDark ? "bg-[#141416]" : "bg-[#f7f7f8]"}`}
                      >
                        <div className="mb-2.5 flex items-center justify-between">
                          <span
                            className={`inline-flex items-center gap-1.5 text-[11.5px] font-semibold capitalize ${
                              isDark ? "text-zinc-100" : "text-zinc-900"
                            }`}
                          >
                            {isDark ? <Moon size={12} /> : <Sun size={12} />}
                            {mode} Mode
                          </span>
                          {active && (
                            <span className="rounded-full bg-accent-500/20 px-2 py-0.5 text-[9.5px] font-semibold text-accent-400">
                              Active
                            </span>
                          )}
                        </div>
                        <div className={`space-y-1.5 rounded-lg p-2.5 ${isDark ? "bg-[#1c1c20]" : "bg-[#eeeeef]"}`}>
                          <div className="flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-accent-500" />
                            <div className={`h-2 w-24 rounded-full ${isDark ? "bg-zinc-600" : "bg-zinc-400"}`} />
                          </div>
                          <div className={`h-1.5 w-3/4 rounded-full ${isDark ? "bg-zinc-700" : "bg-zinc-300"}`} />
                          <div className="h-1.5 w-1/2 rounded-full bg-accent-500/50" />
                        </div>
                      </button>
                    );
                  })}
                </div>

                <SectionCard title="Color & Scaling">
                  <SettingRow
                    title="Accent color"
                    description="Applied to active indicators, highlights, terminal selection, and primary controls."
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {ACCENTS.map((a) => {
                        const active = accent === a.key;
                        return (
                          <button
                            key={a.key}
                            type="button"
                            aria-label={`Accent color: ${a.label}`}
                            aria-pressed={active}
                            onClick={() => onAccentChange(a.key)}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10.5px] font-medium transition ${
                              active
                                ? "border-zinc-200 bg-zinc-800 text-zinc-100"
                                : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                            }`}
                          >
                            <span
                              className="flex h-3.5 w-3.5 items-center justify-center rounded-full"
                              style={{ backgroundColor: a.hex }}
                            >
                              {active && <Check size={9} className="text-white" />}
                            </span>
                            {a.label}
                          </button>
                        );
                      })}
                    </div>
                  </SettingRow>
                  <SettingRow
                    title="Interface zoom"
                    description="Scale text and controls across Handoff (also Ctrl +/-/0 or Ctrl+Wheel)."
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
                    title="UI density"
                    description="Adjust vertical padding and compactness across the interface."
                  >
                    <Segmented
                      value={prefs.uiDensity || "comfortable"}
                      onChange={(uiDensity) => onPrefsChange({ ...prefs, uiDensity })}
                      options={[
                        { value: "compact", label: "Compact" },
                        { value: "comfortable", label: "Comfortable" },
                        { value: "spacious", label: "Spacious" },
                      ]}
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
                </SectionCard>

                <SectionCard title="Typography">
                  <div className="space-y-2 border-b border-zinc-800/70 px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[12.5px] font-medium text-zinc-100">UI Font</div>
                        <div className="text-[11px] text-zinc-400">
                          Default offline font is Instrument Sans.
                        </div>
                      </div>
                      <input
                        value={prefs.uiFont}
                        onChange={(e) => onPrefsChange({ ...prefs, uiFont: e.target.value })}
                        placeholder="Instrument Sans"
                        className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-100 focus:border-zinc-500"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {UI_FONT_PRESETS.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onPrefsChange({ ...prefs, uiFont: f })}
                          className={`rounded-md border px-2 py-0.5 text-[10.5px] transition ${
                            (prefs.uiFont || "Instrument Sans") === f
                              ? "border-accent-500/60 bg-accent-500/15 text-accent-300"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2 border-b border-zinc-800/70 px-4 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[12.5px] font-medium text-zinc-100">Code &amp; Terminal Font</div>
                        <div className="text-[11px] text-zinc-400">
                          Default offline font is Geist Mono.
                        </div>
                      </div>
                      <input
                        value={prefs.codeFont}
                        onChange={(e) => onPrefsChange({ ...prefs, codeFont: e.target.value })}
                        placeholder="Geist Mono"
                        className="w-48 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 focus:border-zinc-500"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {CODE_FONT_PRESETS.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onPrefsChange({ ...prefs, codeFont: f })}
                          className={`rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                            (prefs.codeFont || "Geist Mono") === f
                              ? "border-accent-500/60 bg-accent-500/15 text-accent-300"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* Live typography sample */}
                  <div className="space-y-1 bg-zinc-950/50 px-4 py-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                      Live Preview
                    </div>
                    <div
                      className="text-zinc-100"
                      style={{
                        fontFamily: `"${prefs.uiFont || "Instrument Sans"}", system-ui, sans-serif`,
                        fontSize: `${prefs.chatFontSize || 13}px`,
                      }}
                    >
                      The quick brown fox jumps over the lazy dog — 0123456789
                    </div>
                    <div
                      className="text-accent-400"
                      style={{
                        fontFamily: `"${prefs.codeFont || "Geist Mono"}", monospace`,
                        fontSize: `${Math.max(10, (prefs.chatFontSize || 13) - 1)}px`,
                      }}
                    >
                      const handoff = (agent: &quot;agy&quot; | &quot;claude&quot;) =&gt; `ready → ${"{agent}"}`;
                    </div>
                  </div>
                </SectionCard>

                <SectionCard title="Chat Layout">
                  <SettingRow
                    title="Chat font size"
                    description="Base reading size for conversation messages."
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={12}
                        max={16}
                        step={0.5}
                        value={prefs.chatFontSize || 13}
                        onChange={(e) =>
                          onPrefsChange({ ...prefs, chatFontSize: parseFloat(e.target.value) })
                        }
                        className="w-28 accent-[var(--color-accent-500)]"
                      />
                      <span className="w-10 text-right font-mono text-[11px] text-zinc-300">
                        {prefs.chatFontSize || 13}px
                      </span>
                    </div>
                  </SettingRow>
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
                </SectionCard>
              </>
            )}

            {tab === "terminal" && (
              <>
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Terminal</h2>
                  <p className="mt-0.5 text-[11.5px] text-zinc-400">
                    Customize the integrated ConPTY terminal shell, cursor, scrollback, and behavior.
                  </p>
                </div>

                <SectionCard title="Shell & Profile">
                  <SettingRow
                    title="Default shell profile"
                    description="Auto-detect prefers PowerShell 7 → Windows PowerShell → cmd → Git Bash → WSL."
                  >
                    <CustomSelect
                      ariaLabel="Default shell profile"
                      value={prefs.terminalShell || ""}
                      onChange={(terminalShell) => {
                        onPrefsChange({ ...prefs, terminalShell });
                        try {
                          if (terminalShell) localStorage.setItem("ho_terminal_shell_v1", terminalShell);
                          else localStorage.removeItem("ho_terminal_shell_v1");
                        } catch {
                          /* ignore */
                        }
                      }}
                      className="w-56"
                      options={[
                        { value: "", label: "Auto-detect (Recommended)" },
                        ...shells.map((s) => ({
                          value: s.id,
                          label: `${s.label}${s.is_posix ? " (POSIX)" : ""}`,
                        })),
                      ]}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Font size"
                    description="Terminal monospace text size (also adjustable with A- / A+ in terminal header)."
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="range"
                        min={10}
                        max={20}
                        step={0.5}
                        value={prefs.terminalFontSize ?? 12.5}
                        onChange={(e) =>
                          onPrefsChange({
                            ...prefs,
                            terminalFontSize: parseFloat(e.target.value),
                          })
                        }
                        className="w-28 accent-[var(--color-accent-500)]"
                      />
                      <span className="w-11 text-right font-mono text-[11px] text-zinc-300">
                        {prefs.terminalFontSize ?? 12.5}px
                      </span>
                    </div>
                  </SettingRow>
                  <SettingRow
                    title="Line height"
                    description="Vertical spacing multiplier between terminal lines."
                  >
                    <Segmented
                      value={String(prefs.terminalLineHeight ?? 1.4)}
                      onChange={(v) =>
                        onPrefsChange({ ...prefs, terminalLineHeight: parseFloat(v) })
                      }
                      options={[
                        { value: "1.2", label: "1.2" },
                        { value: "1.3", label: "1.3" },
                        { value: "1.4", label: "1.4" },
                        { value: "1.5", label: "1.5" },
                      ]}
                    />
                  </SettingRow>
                </SectionCard>

                <SectionCard title="Cursor & Buffer">
                  <SettingRow
                    title="Cursor style"
                    description="Shape of the active input cursor inside xterm."
                  >
                    <Segmented
                      value={prefs.terminalCursorStyle || "bar"}
                      onChange={(terminalCursorStyle) =>
                        onPrefsChange({ ...prefs, terminalCursorStyle })
                      }
                      options={[
                        { value: "bar", label: "Bar" },
                        { value: "block", label: "Block" },
                        { value: "underline", label: "Underline" },
                      ]}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Cursor blink"
                    description="Animate the terminal cursor when focused."
                  >
                    <Toggle
                      checked={prefs.terminalCursorBlink !== false}
                      onChange={(terminalCursorBlink) =>
                        onPrefsChange({ ...prefs, terminalCursorBlink })
                      }
                      label="Cursor blink"
                    />
                  </SettingRow>
                  <SettingRow
                    title="Scrollback buffer"
                    description="Maximum lines retained in memory per terminal tab."
                  >
                    <CustomSelect
                      ariaLabel="Scrollback buffer"
                      value={String(prefs.terminalScrollback ?? 10000)}
                      onChange={(v) =>
                        onPrefsChange({ ...prefs, terminalScrollback: parseInt(v, 10) })
                      }
                      menuClassName="min-w-[140px]"
                      options={[
                        { value: "2000", label: "2,000 lines" },
                        { value: "5000", label: "5,000 lines" },
                        { value: "10000", label: "10,000 lines" },
                        { value: "25000", label: "25,000 lines" },
                      ]}
                    />
                  </SettingRow>
                  <SettingRow
                    title="Copy on select"
                    description="Automatically copy selected terminal text to clipboard when you release the mouse."
                  >
                    <Toggle
                      checked={Boolean(prefs.terminalCopyOnSelect)}
                      onChange={(terminalCopyOnSelect) =>
                        onPrefsChange({ ...prefs, terminalCopyOnSelect })
                      }
                      label="Copy on select"
                    />
                  </SettingRow>
                </SectionCard>

                {/* Live terminal preview */}
                <div className="overflow-hidden rounded-xl border border-zinc-800 bg-[#141416] p-3.5 font-mono text-zinc-200">
                  <div className="mb-2 flex items-center justify-between text-[10px] text-zinc-500">
                    <span>Preview · {activeShellLabel}</span>
                    <span>UTF-8 · {prefs.terminalFontSize ?? 12.5}px</span>
                  </div>
                  <div
                    style={{
                      fontFamily: `"${prefs.codeFont || "Geist Mono"}", monospace`,
                      fontSize: `${prefs.terminalFontSize ?? 12.5}px`,
                      lineHeight: prefs.terminalLineHeight ?? 1.4,
                    }}
                  >
                    <div>
                      <span className="text-emerald-400">PS E:\Projects\handoff&gt;</span>{" "}
                      cargo test --lib pty::tests
                    </div>
                    <div className="text-zinc-400">
                      test result: <span className="text-emerald-400">ok</span>. 4 passed; 0 failed; finished in 0.03s
                    </div>
                    <div className="mt-0.5 flex items-center">
                      <span className="text-emerald-400">PS E:\Projects\handoff&gt;</span>&nbsp;
                      <span
                        className={`inline-block bg-accent-400 ${
                          (prefs.terminalCursorStyle || "bar") === "block"
                            ? "h-4 w-2 opacity-80"
                            : (prefs.terminalCursorStyle || "bar") === "underline"
                            ? "mt-3 h-0.5 w-2"
                            : "h-4 w-0.5"
                        }`}
                      />
                    </div>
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
                    Manage desktop alerts and chime sounds when an agent finishes, asks input, or hits an error.
                  </p>
                </div>

                <SectionCard title="Desktop Notifications">
                  <SettingRow
                    title="System permission status"
                    description="Windows/WebView2 notification access for background alerts."
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${
                          notifPerm === "granted"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : notifPerm === "denied"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-zinc-800 text-zinc-300"
                        }`}
                      >
                        {notifPerm}
                      </span>
                      {notifPerm !== "granted" && typeof Notification !== "undefined" && (
                        <button
                          type="button"
                          onClick={() => {
                            Notification.requestPermission()
                              .then((res) => setNotifPerm(res))
                              .catch(() => {});
                          }}
                          className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[10.5px] text-zinc-200 hover:bg-zinc-800"
                        >
                          Request
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          notify("Test notification from Handoff");
                          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                            try {
                              new Notification("Handoff", { body: "Notifications are working properly!" });
                            } catch {
                              /* ignore */
                            }
                          }
                        }}
                        className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[10.5px] text-zinc-200 hover:bg-zinc-800"
                      >
                        Test
                      </button>
                    </div>
                  </SettingRow>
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
                </SectionCard>

                <SectionCard title="Sound">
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
                      <button
                        type="button"
                        onClick={() => playPreviewChime(prefs.soundVolume || 40)}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[10.5px] text-zinc-200 hover:bg-zinc-800"
                        title="Preview chime sound"
                      >
                        <Volume2 size={11} /> Preview
                      </button>
                    </div>
                  </SettingRow>
                </SectionCard>
              </>
            )}

            {tab === "agent" && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                      Defaults &amp; Binaries
                    </h2>
                    <p className="mt-0.5 text-[11.5px] text-zinc-400">
                      Set default agent options for new sessions and override CLI executable paths.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onRedetect();
                      notify("Re-detecting installed agent binaries…");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <RefreshCw size={12} /> Re-detect all
                  </button>
                </div>

                <SectionCard title="New Session Defaults">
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
                </SectionCard>

                <SectionCard
                  title="Custom Binary Paths"
                  description="Leave empty to use auto-detection (PATH, npm, .local/bin, Codex bundle)."
                >
                  <div className="divide-y divide-zinc-800/70">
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
                    ).map(([id, label]) => {
                      const status = agents.find((a) => a.id === id);
                      return (
                        <div key={id} className="space-y-1 px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <span className="w-32 shrink-0 text-[11px] font-medium text-zinc-200">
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
                              placeholder={status?.resolved_path || "Auto-detect"}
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
                          <div className="flex items-center gap-2 pl-34 text-[10px]">
                            {status?.installed ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                Detected{status.version ? ` · ${status.version}` : ""}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-zinc-500">
                                <span className="h-1.5 w-1.5 rounded-full bg-zinc-600" />
                                Not detected
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </SectionCard>
              </>
            )}

            {tab === "workspaces" && (() => {
              const q = wsSearch.trim().toLowerCase();
              const list = q
                ? cfg.workspaces.filter((ws) => ws.toLowerCase().includes(q))
                : cfg.workspaces;
              const addManual = () => {
                const p = manualWsPath.trim();
                if (!p) return;
                if (!cfg.workspaces.includes(p)) {
                  onSaveConfig({ ...cfg, workspaces: [p, ...cfg.workspaces] });
                  notify(`Added workspace: ${p}`);
                }
                setManualWsPath("");
              };
              return (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Workspaces</h2>
                      <p className="mt-0.5 text-[11.5px] text-zinc-400">
                        Manage saved project folders displayed in the sidebar and quick switcher.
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
                      className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-100 transition hover:bg-zinc-800"
                    >
                      <Plus size={13} /> Browse folder
                    </button>
                  </div>

                  {/* Add manually + Search row */}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 focus-within:border-zinc-600">
                      <Search size={12} className="shrink-0 text-zinc-500" />
                      <input
                        value={wsSearch}
                        onChange={(e) => setWsSearch(e.target.value)}
                        placeholder="Filter saved projects…"
                        className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-200 placeholder:text-zinc-500"
                      />
                      {wsSearch && (
                        <button type="button" onClick={() => setWsSearch("")} className="text-zinc-500 hover:text-zinc-200">
                          <X size={11} />
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-1.5 focus-within:border-zinc-600">
                      <input
                        value={manualWsPath}
                        onChange={(e) => setManualWsPath(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && addManual()}
                        placeholder="Paste path (e.g. E:\Projects\app)"
                        className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-zinc-200 placeholder:text-zinc-500"
                      />
                      <button
                        type="button"
                        onClick={addManual}
                        disabled={!manualWsPath.trim()}
                        className="rounded bg-zinc-800 px-2 py-0.5 text-[10.5px] font-medium text-zinc-200 hover:bg-zinc-700 disabled:opacity-40"
                      >
                        Add
                      </button>
                    </div>
                  </div>

                  <SectionCard>
                    {list.length === 0 ? (
                      <div className="p-6 text-center text-[11.5px] text-zinc-500">
                        {q ? "No matching projects." : "No saved projects yet."}
                      </div>
                    ) : (
                      list.map((ws) => {
                        const name = ws.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || ws;
                        const initial = (name[0] || "P").toUpperCase();
                        const sessCount = sessions.filter(
                          (s) => s.cwd.toLowerCase() === ws.toLowerCase()
                        ).length;
                        return (
                          <div
                            key={ws}
                            className="flex items-center justify-between gap-2 border-b border-zinc-800/70 px-4 py-2.5 last:border-b-0"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-zinc-800 text-[11px] font-semibold text-zinc-200">
                                {initial}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="truncate text-[12px] font-medium text-zinc-100">{name}</span>
                                  {sessCount > 0 && (
                                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-400">
                                      {sessCount} chat{sessCount === 1 ? "" : "s"}
                                    </span>
                                  )}
                                </div>
                                <div className="truncate font-mono text-[10px] text-zinc-500">{ws}</div>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  invoke("open_target", { target: ws, kind: "terminal" }).catch(() => {})
                                }
                                className="rounded p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                title="Open in external terminal"
                              >
                                <Terminal size={12} />
                              </button>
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
                                title="Remove project"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </SectionCard>
                </>
              );
            })()}

            {tab === "shortcuts" && (() => {
              const all = getShortcuts(sendKey);
              const q = shortcutSearch.trim().toLowerCase();
              const filtered = q
                ? all.filter(
                    (s) =>
                      s.label.toLowerCase().includes(q) ||
                      s.keys.toLowerCase().includes(q)
                  )
                : all;
              const groups = new Map<string, typeof all>();
              for (const item of filtered) {
                const cat = categorizeShortcut(item.label);
                const list = groups.get(cat) ?? [];
                list.push(item);
                groups.set(cat, list);
              }
              return (
                <>
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                      Keyboard Shortcuts
                    </h2>
                    <p className="mt-0.5 text-[11.5px] text-zinc-400">
                      Fast keyboard navigation across sessions, terminal, diffs, and suite apps.
                    </p>
                  </div>

                  <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2 focus-within:border-zinc-600">
                    <Search size={12} className="shrink-0 text-zinc-500" />
                    <input
                      value={shortcutSearch}
                      onChange={(e) => setShortcutSearch(e.target.value)}
                      placeholder="Filter shortcuts…"
                      className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-200 placeholder:text-zinc-500"
                    />
                    {shortcutSearch && (
                      <button type="button" onClick={() => setShortcutSearch("")} className="text-zinc-500 hover:text-zinc-200">
                        <X size={11} />
                      </button>
                    )}
                  </div>

                  {Array.from(groups.entries()).length === 0 ? (
                    <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-6 text-center text-[11.5px] text-zinc-500">
                      No matching shortcuts.
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {Array.from(groups.entries()).map(([cat, items]) => (
                        <SectionCard key={cat} title={cat}>
                          {items.map(({ label, keys }) => (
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
                        </SectionCard>
                      ))}
                    </div>
                  )}
                </>
              );
            })()}

            {tab === "about" && (
              <div className="space-y-6">
                <div className="flex flex-col items-center py-4 text-center">
                  <img
                    src={logoUrl}
                    alt="Handoff"
                    className="h-12 w-12 rounded-2xl border border-zinc-800 object-cover shadow-lg"
                  />
                  <div className="mt-3 text-2xl font-semibold tracking-tight text-zinc-100">
                    Handoff
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-zinc-500">Version 0.1.0</div>
                  <div className="mt-3 max-w-md space-y-1 text-[12px] leading-relaxed text-zinc-400">
                    <p>
                      Written &amp; designed by{" "}
                      <span className="font-semibold text-zinc-200">Aakarsh Goyal</span> (
                      <span className="font-mono text-zinc-300">goyalaakarsh</span>)
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      Tauri v2 · Rust async backend · React 19 · Tailwind v4 · ConPTY / xterm v6
                    </p>
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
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

                {/* Live Environment Diagnostics Grid */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {[
                    { label: "Detected Agents", value: `${installedAgentsCount} / ${agents.length}` },
                    { label: "Saved Sessions", value: String(sessions.length) },
                    { label: "Workspaces", value: String(cfg.workspaces.length) },
                    { label: "Default Shell", value: activeShellLabel },
                  ].map((stat) => (
                    <div
                      key={stat.label}
                      className="rounded-xl border border-zinc-800 bg-zinc-900/40 px-3.5 py-2.5"
                    >
                      <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                        {stat.label}
                      </div>
                      <div className="mt-1 truncate font-mono text-[13px] font-semibold text-zinc-100">
                        {stat.value}
                      </div>
                    </div>
                  ))}
                </div>

                <SectionCard title="Data, Backups & Preferences">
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
                    title="Export / Import Settings"
                    description="Save or restore your theme, accent, fonts, terminal, and app preferences as JSON."
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleExportSettings}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        <Download size={11} /> Export
                      </button>
                      <button
                        type="button"
                        onClick={() => importFileRef.current?.click()}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                      >
                        <Upload size={11} /> Import
                      </button>
                      <input
                        ref={importFileRef}
                        type="file"
                        accept="application/json"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleImportSettings(f);
                          e.target.value = "";
                        }}
                      />
                    </div>
                  </SettingRow>
                  {onResetPrefs && (
                    <SettingRow
                      title="Reset preferences"
                      description="Restore all UI, font, notification, and terminal preferences back to defaults."
                    >
                      {confirmResetPrefs ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              onResetPrefs();
                              setConfirmResetPrefs(false);
                              notify("Preferences reset to defaults");
                            }}
                            className="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-amber-500"
                          >
                            Confirm Reset
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmResetPrefs(false)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmResetPrefs(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                        >
                          <RotateCcw size={11} /> Reset Defaults…
                        </button>
                      )}
                    </SettingRow>
                  )}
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
                </SectionCard>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
