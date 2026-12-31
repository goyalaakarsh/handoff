import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Folder,
  FolderSearch,
  FolderTree,
  GitBranch,
  Link2,
  ListChecks,
  Loader2,
  LogIn,
  MessageSquare,
  Moon,
  MoreVertical,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  Split,
  Square,
  Sun,
  Terminal,
  Trash2,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import { AppMenu } from "./components/AppMenu";
import { AskQuestionCard, type AskQuestionPayload } from "./components/AskQuestionCard";
import { AttachmentChip } from "./components/AttachmentChip";
import { ContextChipBadge } from "./components/ContextChipBadge";
import {
  AttachContextPopover,
  MentionMenu,
  QuickPresetsPopover,
  SlashMenu,
  type MentionMenuItem,
  type SlashMenuItem,
} from "./components/ComposerMenus";
import { VariableFillModal } from "./components/VariableFillModal";
import type { PresetsModalTab } from "./components/PromptPresetsModal";
import {
  evaluatePromptTemplate,
  extractTemplateVariables,
  serializeContextBlocks,
} from "./utils/promptTemplates";
import { copyText } from "./clipboard";
import { CustomSelect } from "./components/CustomSelect";
import { GlobalContextMenu } from "./components/GlobalContextMenu";
import { PromptDotsNav } from "./components/PromptDotsNav";
import logoUrl from "./assets/logo.png";
import { estimateCostUsd, formatUsd } from "./cost";
import { formatDurationMs, formatTokens } from "./format";
import { Inspector, type InspectorTab } from "./components/Inspector";
import { formatModelName, getModelGroup } from "./components/ManageModelsModal";
import { MarkdownView } from "./components/MarkdownView";
import { PermissionCard, type PermissionRequestPayload } from "./components/PermissionCard";
import { QueueBar } from "./components/QueueBar";
import type { AppPreferences, SettingsTab } from "./components/SettingsView";
import { getProviderMeta, PROVIDER_META, Sidebar } from "./components/Sidebar";
import { ActivityGroup, groupMessageBlocks } from "./components/ActivityGroup";
import { ToolCard } from "./components/ToolCard";
import { TooltipHost } from "./components/TooltipHost";

const CommandPalette = lazy(() =>
  import("./components/CommandPalette").then((m) => ({ default: m.CommandPalette }))
);
const FileEditorModal = lazy(() =>
  import("./components/FileEditorModal").then((m) => ({ default: m.FileEditorModal }))
);
const WorkspaceViewer = lazy(() =>
  import("./components/WorkspaceViewer").then((m) => ({ default: m.WorkspaceViewer }))
);
import type { WorkspaceTab } from "./components/WorkspaceViewer";
const SettingsView = lazy(() =>
  import("./components/SettingsView").then((m) => ({ default: m.SettingsView }))
);
const TerminalPanel = lazy(() =>
  import("./components/TerminalPanel").then((m) => ({ default: m.TerminalPanel }))
);
const ManageModelsModal = lazy(() =>
  import("./components/ManageModelsModal").then((m) => ({ default: m.ManageModelsModal }))
);
const PromptPresetsModal = lazy(() =>
  import("./components/PromptPresetsModal").then((m) => ({ default: m.PromptPresetsModal }))
);
import { getCurrentZoom, resetZoom } from "./zoom";
import {
  DEFAULT_INSPECTOR_W,
  DEFAULT_SIDEBAR_W,
  useLayoutBudget,
} from "./hooks/useLayoutBudget";
import type {
  AgentSession,
  AgentStatus,
  AgentStreamEvent,
  ContextChip,
  ContextSnippetResult,
  EffortLevel,
  HandoffConfig,
  PermissionMode,
  PromptPreset,
  ProviderId,
  SavedLink,
  WorkspaceFileHit,
} from "./types";

type OverlayView = "none" | "accounts" | "extensions" | "guide" | "settings";

function makeSession(
  provider: ProviderId,
  cwd: string,
  agents: AgentStatus[],
  accountId: string | null,
  effort: EffortLevel,
  permission: PermissionMode
): AgentSession {
  const status = agents.find((a) => a.id === provider);
  return {
    id: `${provider}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: "New conversation",
    provider,
    providerSessionId: null,
    model: status?.models[0] ?? "default",
    effort,
    permission,
    accountId,
    cwd,
    status: "idle",
    messages: [],
    queue: [],
    inputTokens: 0,
    outputTokens: 0,
    lastDurationMs: 0,
    createdAt: Date.now(),
  };
}

function folderLabel(p: string): string {
  const clean = p.replace(/[\\/]+$/, "");
  return clean.split(/[\\/]/).pop() || clean;
}

const SESSIONS_KEY = "ho_sessions_v1";
const PROVIDER_PREFS_KEY = "ho_provider_prefs_v1";
const APP_PREFS_KEY = "ho_app_prefs_v1";

const DEFAULT_APP_PREFS: AppPreferences = {
  spellcheck: true,
  wrapDiffs: true,
  showTelemetry: true,
  reduceMotion: false,
  conversationWidth: "default",
  conversationSteps: "default",
  showQuotaRing: true,
  notificationsEnabled: true,
  notifyPermissions: true,
  notifyQuestions: true,
  notifyErrors: true,
  soundEnabled: false,
  soundVolume: 40,
  timelineDetail: 2,
  showThinking: true,
  showTools: true,
  showChangedFilesBar: true,
  uiFont: "Instrument Sans",
  codeFont: "Geist Mono",
  autoTitleMode: "auto",
};

function loadAppPrefs(): AppPreferences {
  try {
    const raw = localStorage.getItem(APP_PREFS_KEY);
    return raw ? { ...DEFAULT_APP_PREFS, ...JSON.parse(raw) } : DEFAULT_APP_PREFS;
  } catch {
    return DEFAULT_APP_PREFS;
  }
}

type ProviderPrefsMap = Partial<
  Record<
    ProviderId,
    {
      model?: string;
      effort?: EffortLevel;
      permission?: PermissionMode;
      accountId?: string | null;
    }
  >
>;

function loadProviderPrefs(): ProviderPrefsMap {
  try {
    const raw = localStorage.getItem(PROVIDER_PREFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function loadSavedSessions(): AgentSession[] {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 50).map((s: AgentSession) => ({
      ...s,
      status: s.status === "running" ? "idle" : s.status,
      queue: Array.isArray(s.queue) ? s.queue : [],
      messages: Array.isArray(s.messages) ? s.messages : [],
    }));
  } catch {
    return [];
  }
}

function formatReadableError(raw: string): string {
  const txt = raw.trim();
  const jsonStart = txt.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(txt.slice(jsonStart));
      const msg =
        parsed?.error?.message ??
        parsed?.message ??
        (typeof parsed?.error === "string" ? parsed.error : null);
      if (typeof msg === "string" && msg.trim()) return msg.trim();
    } catch {
      /* fall back to raw */
    }
  }
  return txt;
}

function smartTitle(existing: string, nextPrompt: string): string {
  const trivial = new Set(["new conversation", "hi", "hello", "hey", "test", "yo", "sup"]);
  const cur = existing.trim().toLowerCase();
  if (cur && !trivial.has(cur)) return existing;
  const cleaned = nextPrompt
    .replace(/[#`*_\[\]()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return existing;
  return cleaned.length > 48 ? `${cleaned.slice(0, 48).trim()}…` : cleaned;
}

interface ComposerHistoryEntry {
  text: string;
  attachments: string[];
}

interface ComposerHistoryState {
  index: number;
  draftText: string;
  draftAttachments: string[];
  loadedText: string;
  loadedAttachments: string[];
}

function sameAttachmentList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function collectPromptHistory(
  messages: { role: string; text: string; attachments?: string[] }[],
  out: ComposerHistoryEntry[]
) {
  for (const m of messages) {
    if (m.role !== "user") continue;
    const attachments = Array.isArray(m.attachments) ? m.attachments : [];
    if (!m.text.trim() && attachments.length === 0) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.text === m.text &&
      sameAttachmentList(prev.attachments, attachments)
    ) {
      continue;
    }
    out.push({ text: m.text, attachments: [...attachments] });
  }
}

function buildComposerHistory(
  active: AgentSession | null,
  allSessions: AgentSession[]
): ComposerHistoryEntry[] {
  if (!active) return [];
  const activeHistory: ComposerHistoryEntry[] = [];
  collectPromptHistory(active.messages, activeHistory);
  if (activeHistory.length > 0) return activeHistory;

  const cwdKey = active.cwd.replace(/[\\/]+$/, "").toLowerCase();
  if (!cwdKey) return [];
  const siblingSessions = allSessions
    .filter(
      (s) =>
        s.id !== active.id &&
        s.cwd.replace(/[\\/]+$/, "").toLowerCase() === cwdKey
    )
    .sort((a, b) => (a.updatedAt ?? a.createdAt) - (b.updatedAt ?? b.createdAt));

  const fallback: ComposerHistoryEntry[] = [];
  for (const s of siblingSessions) {
    collectPromptHistory(s.messages, fallback);
  }
  return fallback.length > 50 ? fallback.slice(-50) : fallback;
}

function buildContextCarryover(
  provider: string,
  messages: { role: string; text: string; error?: boolean; provider?: string }[],
  hasPriorProviderSession: boolean,
  lastSeenCount: number
): string | null {
  const valid = messages.filter(
    (m) => (m.role === "user" || m.role === "assistant") && m.text.trim() && !m.error
  );
  if (valid.length === 0) return null;
  // If provider has no session yet, share full recent history; otherwise share only missed turns!
  const slice = hasPriorProviderSession
    ? messages
        .slice(Math.max(0, lastSeenCount))
        .filter((m) => (m.role === "user" || m.role === "assistant") && m.text.trim() && !m.error)
    : valid.slice(-16);
  if (slice.length === 0) return null;
  // Skip carryover if the provider already saw the most recent non-error turn
  if (hasPriorProviderSession && lastSeenCount >= messages.length) return null;
  const lines = slice
    .map((m) => `${m.role === "user" ? "User" : `Assistant (${m.provider ?? "prior"})`}: ${m.text.trim().slice(0, 2000)}`)
    .join("\n\n");
  return `<conversation_context note="Earlier turns from this same chat (for seamless continuity across ${provider} and other providers)">\n${lines}\n</conversation_context>\n\n`;
}

function countDiffLines(diff: string): { added: number; deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) deleted++;
  }
  return { added, deleted };
}

function lineCount(str: unknown): number {
  if (typeof str !== "string" || str.length === 0) return 0;
  return str.split(/\r?\n/).length;
}

function extractEditedFileStats(
  tools: { name: string; input: string; status?: string; diff?: string }[] | undefined,
  normCwd: string
): Map<string, { added: number; deleted: number }> {
  const out = new Map<string, { added: number; deleted: number }>();
  if (!tools || tools.length === 0) return out;
  const toKey = (raw: string) => {
    let n = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (normCwd && n.toLowerCase().startsWith(normCwd + "/")) {
      n = n.slice(normCwd.length + 1);
    }
    return n.toLowerCase();
  };
  const add = (rawPath: string | null | undefined, a: number, d: number) => {
    if (!rawPath || (a === 0 && d === 0)) return;
    const k = toKey(rawPath);
    const cur = out.get(k) ?? { added: 0, deleted: 0 };
    cur.added += a;
    cur.deleted += d;
    out.set(k, cur);
  };
  const findPath = (obj: Record<string, unknown> | null | undefined): string | null => {
    if (!obj || typeof obj !== "object") return null;
    for (const k of ["file_path", "path", "Path", "TargetFile", "target_file", "filename"]) {
      const val = obj[k];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
    if (obj.input && typeof obj.input === "object") return findPath(obj.input as Record<string, unknown>);
    if (obj.args && typeof obj.args === "object") return findPath(obj.args as Record<string, unknown>);
    return null;
  };
  for (const t of tools) {
    let parsed: Record<string, unknown> | null = null;
    try {
      const v = JSON.parse(t.input || "{}");
      if (v && typeof v === "object") parsed = v as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const p = findPath(parsed);
    if (t.diff && t.diff.trim()) {
      const c = countDiffLines(t.diff);
      if (c.added > 0 || c.deleted > 0) {
        add(p, c.added, c.deleted);
        continue;
      }
    }
    if (!parsed || !p) continue;
    const body =
      parsed.input && typeof parsed.input === "object"
        ? (parsed.input as Record<string, unknown>)
        : parsed.args && typeof parsed.args === "object"
          ? (parsed.args as Record<string, unknown>)
          : parsed;
    const editsArr = Array.isArray(body.Edits) ? body.Edits : Array.isArray(body.edits) ? body.edits : null;
    if (editsArr) {
      let a = 0;
      let d = 0;
      for (const item of editsArr) {
        if (!item || typeof item !== "object") continue;
        const e = item as Record<string, unknown>;
        d += lineCount(e.Target ?? e.TargetContent ?? e.old_string ?? e.old);
        a += lineCount(e.Replacement ?? e.ReplacementContent ?? e.new_string ?? e.new);
      }
      add(p, a, d);
    } else if ("Replacement" in body || "Target" in body || "ReplacementContent" in body || "TargetContent" in body || "new_string" in body || "old_string" in body) {
      const d = lineCount(body.Target ?? body.TargetContent ?? body.old_string);
      const a = lineCount(body.Replacement ?? body.ReplacementContent ?? body.new_string);
      add(p, a, d);
    } else if ("Content" in body || "content" in body || "CodeContent" in body) {
      const a = lineCount(body.Content ?? body.content ?? body.CodeContent);
      add(p, a, 0);
    }
  }
  return out;
}

function extractEditedFiles(
  tools: { name: string; input: string; status?: string; diff?: string }[] | undefined
): string[] {
  if (!tools || tools.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const findPath = (obj: Record<string, unknown> | null | undefined): string | null => {
    if (!obj || typeof obj !== "object") return null;
    for (const k of ["file_path", "path", "Path", "TargetFile", "target_file", "filename"]) {
      const val = obj[k];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
    if (obj.input && typeof obj.input === "object") {
      return findPath(obj.input as Record<string, unknown>);
    }
    if (obj.args && typeof obj.args === "object") {
      return findPath(obj.args as Record<string, unknown>);
    }
    return null;
  };
  const hasWritePayload = (obj: Record<string, unknown> | null | undefined): boolean => {
    if (!obj || typeof obj !== "object") return false;
    return [
      "Content",
      "content",
      "CodeContent",
      "Replacement",
      "TargetContent",
      "Edits",
      "edits",
      "Overwrite",
      "Append",
    ].some((k) => k in obj);
  };
  const pushUnique = (raw: string | null) => {
    const clean = raw?.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  for (const t of tools) {
    if (t.status === "error") continue;
    const n = t.name.toLowerCase();
    const isNamedEdit =
      n.includes("write") ||
      n.includes("edit") ||
      n.includes("create") ||
      n.includes("replace") ||
      n.includes("patch") ||
      n.includes("file_change");
    const filePrefixMatch = t.name.match(/^File\s+(.+)$/i);
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(t.input) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const isAgyFileEdit =
      Boolean(filePrefixMatch) && (Boolean(t.diff) || hasWritePayload(parsed));
    if (!isNamedEdit && !isAgyFileEdit) {
      continue;
    }
    pushUnique(findPath(parsed) ?? filePrefixMatch?.[1] ?? null);
  }
  return out;
}

export default function App() {
  const [cfg, setCfg] = useState<HandoffConfig>({
    workspaces: [],
    accounts: [],
    binary_overrides: {},
    default_provider: "claude",
    default_permission: "ask",
    default_effort: "medium",
  });
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const [overlay, setOverlay] = useState<OverlayView>("none");
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const v = localStorage.getItem("ho_sidebar_open_v1");
      return v === null ? true : v === "true";
    } catch {
      return true;
    }
  });
  const [inspectorOpen, setInspectorOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem("ho_inspector_open_v1") === "true";
    } catch {
      return false;
    }
  });
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("files");
  const [filesModeSignal, setFilesModeSignal] = useState<{
    id: number;
    mode: "tree" | "changes";
  } | null>(null);
  const [usagePopoverOpen, setUsagePopoverOpen] = useState(false);
  const usagePopoverRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!usagePopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (usagePopoverRef.current && !usagePopoverRef.current.contains(e.target as Node)) {
        setUsagePopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUsagePopoverOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [usagePopoverOpen]);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [pendingTermCmd, setPendingTermCmd] = useState<{ id: number; command: string } | null>(null);
  const runInTerminal = useCallback((command: string) => {
    setTerminalOpen(true);
    setPendingTermCmd({ id: Date.now(), command });
  }, []);
  const [showArchived, setShowArchived] = useState(false);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [tabCtxMenu, setTabCtxMenu] = useState<{ tid: string; x: number; y: number } | null>(null);
  const tabCtxMenuRef = useRef<HTMLDivElement | null>(null);
  const [openTabIds, setOpenTabIds] = useState<string[]>(() => {
    try {
      const r = localStorage.getItem("ho_open_tabs_v1");
      const parsed = r ? JSON.parse(r) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  });
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const [attachMap, setAttachMap] = useState<Record<string, string[]>>({});
  const [contextMap, setContextMap] = useState<Record<string, ContextChip[]>>({});
  const [prompts, setPrompts] = useState<PromptPreset[]>([]);
  const [savedLinks, setSavedLinks] = useState<SavedLink[]>([]);
  const [presetsModalOpen, setPresetsModalOpen] = useState(false);
  const [presetsModalTab, setPresetsModalTab] = useState<PresetsModalTab>("prompts");
  const [presetDraftInit, setPresetDraftInit] = useState<{ title?: string; text: string } | null>(null);
  const [pendingVarFill, setPendingVarFill] = useState<{
    preset: PromptPreset;
    customVars: string[];
    autoVars: string[];
  } | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [presetsPopoverOpen, setPresetsPopoverOpen] = useState(false);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [urlFetching, setUrlFetching] = useState(false);
  const [pastedUrlOffer, setPastedUrlOffer] = useState<string | null>(null);
  const [slashIdx, setSlashIdx] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [mentionHits, setMentionHits] = useState<WorkspaceFileHit[]>([]);
  const [mentionLoading, setMentionLoading] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [agyQuota, setAgyQuota] = useState<
    { group: string; label: string; remaining_pct: number; resets_at: string }[]
  >([]);
  const draft = activeId ? (draftMap[activeId] ?? "") : "";
  const attachments = activeId ? (attachMap[activeId] ?? []) : [];
  const contextChips = activeId ? (contextMap[activeId] ?? []) : [];
  const setDraft = useCallback((val: string | ((prev: string) => string)) => {
    const id = activeIdRef.current;
    if (!id) return;
    setDraftMap((prev) => {
      const cur = prev[id] ?? "";
      const next = typeof val === "function" ? val(cur) : val;
      return { ...prev, [id]: next };
    });
  }, []);
  const setAttachments = useCallback((val: string[] | ((prev: string[]) => string[])) => {
    const id = activeIdRef.current;
    if (!id) return;
    setAttachMap((prev) => {
      const cur = prev[id] ?? [];
      const next = typeof val === "function" ? val(cur) : val;
      return { ...prev, [id]: next };
    });
  }, []);
  const setContextChips = useCallback(
    (val: ContextChip[] | ((prev: ContextChip[]) => ContextChip[])) => {
      const id = activeIdRef.current;
      if (!id) return;
      setContextMap((prev) => {
        const cur = prev[id] ?? [];
        const next = typeof val === "function" ? val(cur) : val;
        return { ...prev, [id]: next };
      });
    },
    []
  );
  const [changedFiles, setChangedFiles] = useState<string[]>([]);
  const [fileNumStats, setFileNumStats] = useState<
    { path: string; added: number; deleted: number; status: string; staged?: boolean; is_binary?: boolean }[]
  >([]);
  const [sessionFileStats, setSessionFileStats] = useState<
    { path: string; added: number; deleted: number; status: string; staged?: boolean; is_binary?: boolean }[]
  >([]);
  const [sessionGitTick, setSessionGitTick] = useState(0);
  const [workspaceTabs, setWorkspaceTabs] = useState<WorkspaceTab[]>([]);
  const [activeWorkspaceTabId, setActiveWorkspaceTabId] = useState<string>("");
  const [confirmDiscardAll, setConfirmDiscardAll] = useState(false);
  const [discardFileTarget, setDiscardFileTarget] = useState<string | null>(null);
  const [externalDiffFile, setExternalDiffFile] = useState<{ id: number; path: string } | null>(null);
  const [externalPreviewFile, setExternalPreviewFile] = useState<{ id: number; path: string; line?: number } | null>(null);
  const [quotaPopoverOpen, setQuotaPopoverOpen] = useState(false);
  const quotaPopoverRef = useRef<HTMLDivElement | null>(null);
  const [diffStat, setDiffStat] = useState("");
  const [zoom, setZoom] = useState<number>(() => getCurrentZoom());
  const [sidebarPrefW, setSidebarPrefW] = useState<number>(() => {
    try {
      const n = parseInt(localStorage.getItem("ho_sidebar_w_v1") || String(DEFAULT_SIDEBAR_W), 10);
      return Number.isFinite(n) ? n : DEFAULT_SIDEBAR_W;
    } catch {
      return DEFAULT_SIDEBAR_W;
    }
  });
  const [inspectorPrefW, setInspectorPrefW] = useState<number>(() => {
    try {
      const n = parseInt(localStorage.getItem("ho_inspector_w_v1") || String(DEFAULT_INSPECTOR_W), 10);
      return Number.isFinite(n) ? n : DEFAULT_INSPECTOR_W;
    } catch {
      return DEFAULT_INSPECTOR_W;
    }
  });
  const layoutBudget = useLayoutBudget(
    sidebarOpen,
    inspectorOpen,
    sidebarPrefW,
    inspectorPrefW
  );
  // Auto-collapse Files panel when viewport narrows with Chats panel open
  const prevVwRef = useRef<number>(layoutBudget.vw);
  useEffect(() => {
    const prevVw = prevVwRef.current;
    prevVwRef.current = layoutBudget.vw;
    if (prevVw >= 1040 && layoutBudget.vw < 1040 && sidebarOpen && inspectorOpen) {
      setInspectorOpen(false);
    }
  }, [layoutBudget.vw, sidebarOpen, inspectorOpen]);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return localStorage.getItem("ho_theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const [accent, setAccent] = useState<string>(() => {
    try {
      return localStorage.getItem("ho_accent") || "emerald";
    } catch {
      return "emerald";
    }
  });
  const [sendKey, setSendKey] = useState<"enter" | "ctrl+enter">(() => {
    try {
      return localStorage.getItem("ho_send_key") === "ctrl+enter" ? "ctrl+enter" : "enter";
    } catch {
      return "enter";
    }
  });
  const [queueBehavior, setQueueBehavior] = useState<"queue" | "immediate">(() => {
    try {
      return localStorage.getItem("ho_queue_behavior") === "immediate" ? "immediate" : "queue";
    } catch {
      return "queue";
    }
  });
  const [sessionQuery, setSessionQuery] = useState("");
  const [sidebarMode, setSidebarMode] = useState<"status" | "project">(() => {
    try {
      return localStorage.getItem("ho_sidebar_mode") === "project" ? "project" : "status";
    } catch {
      return "status";
    }
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [manageModelsOpen, setManageModelsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [changesExpanded, setChangesExpanded] = useState(false);
  const [dismissedChangesKey, setDismissedChangesKey] = useState("");
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [dismissedStepsKey, setDismissedStepsKey] = useState("");
  const [byokProviders, setByokProviders] = useState<
    { id: string; label: string; default_model: string }[]
  >([]);
  const [discoveredSkills, setDiscoveredSkills] = useState<{ name: string; description: string }[]>([]);
  const [extMcp, setExtMcp] = useState<{ name: string; source?: string }[]>([]);
  const [extPlugins, setExtPlugins] = useState<{ name: string; source?: string }[]>([]);
  const [extSubmenu, setExtSubmenu] = useState<"mcp" | "plugins" | "skills" | null>(null);
  const [headerRenaming, setHeaderRenaming] = useState(false);
  const [headerRenameDraft, setHeaderRenameDraft] = useState("");
  const [slashMapBySession, setSlashMapBySession] = useState<Record<string, string[]>>({});
  const [pendingPerm, setPendingPerm] = useState<PermissionRequestPayload | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<AskQuestionPayload | null>(null);
  const [extOpen, setExtOpen] = useState(false);
  const [extCounts, setExtCounts] = useState<{ mcp: number; plugins: number; skills: number }>({
    mcp: 0,
    plugins: 0,
    skills: 0,
  });
  const [hiddenModels, setHiddenModels] = useState<string[]>(() => {
    try {
      const r = localStorage.getItem("ho_hidden_models_v1");
      return r ? JSON.parse(r) : [];
    } catch {
      return [];
    }
  });
  const [hiddenProviders, setHiddenProviders] = useState<string[]>(() => {
    try {
      const r = localStorage.getItem("ho_hidden_providers_v1");
      return r ? JSON.parse(r) : [];
    } catch {
      return [];
    }
  });
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [redetecting, setRedetecting] = useState(false);
  const [lastDetectMsg, setLastDetectMsg] = useState<string | null>(null);
  const [providerPrefs, setProviderPrefs] = useState<ProviderPrefsMap>(() => loadProviderPrefs());
  const [appPrefs, setAppPrefs] = useState<AppPreferences>(() => loadAppPrefs());
  const appPrefsRef = useRef<AppPreferences>(appPrefs);
  appPrefsRef.current = appPrefs;
  const [draggingFiles, setDraggingFiles] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const extMenuRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerHistoryRef = useRef<Map<string, ComposerHistoryState>>(new Map());
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const closedStackRef = useRef<AgentSession[]>([]);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const isNearBottomRef = useRef(true);
  const [isNearTop, setIsNearTop] = useState(true);
  const [activePromptIdx, setActivePromptIdx] = useState(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [copiedUserMsgId, setCopiedUserMsgId] = useState<string | null>(null);
  const [copiedCwd, setCopiedCwd] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const sessionsRef = useRef<AgentSession[]>([]);
  sessionsRef.current = sessions;
  const promptClipBundleRef = useRef<{ text: string; attachments: string[] } | null>(null);
  const lastSavedSessionsRef = useRef<Map<string, AgentSession>>(new Map());
  const pendingStreamEventsRef = useRef<AgentStreamEvent[]>([]);
  const streamRafRef = useRef<number | null>(null);
  const bootDoneRef = useRef(false);
  const lastScannedExtCwdRef = useRef<string | null>(null);
  const [visibleMsgLimit, setVisibleMsgLimit] = useState(60);

  const notify = useCallback((_msg: string) => {
    // Pill alert popups disabled per user preference
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("ho_sidebar_open_v1", String(sidebarOpen));
      localStorage.setItem("ho_inspector_open_v1", String(inspectorOpen));
      localStorage.setItem("ho_inspector_tab_v1", inspectorTab);
    } catch {
      /* ignore */
    }
  }, [sidebarOpen, inspectorOpen, inspectorTab]);

  useEffect(() => {
    if (overlay === "none") {
      window.setTimeout(() => composerRef.current?.focus(), 20);
    }
  }, [overlay]);

  useEffect(() => {
    if (!activeId) return;
    const el = document.querySelector(`[data-tab-id="${activeId}"]`);
    if (el instanceof HTMLElement) {
      el.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [activeId]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("ho_theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("data-accent", accent);
    try {
      localStorage.setItem("ho_accent", accent);
    } catch {
      /* ignore */
    }
  }, [accent]);

  useEffect(() => {
    document.documentElement.setAttribute(
      "data-reduce-motion",
      appPrefs.reduceMotion ? "true" : "false"
    );
    document.documentElement.setAttribute(
      "data-density",
      appPrefs.uiDensity || "comfortable"
    );
    document.documentElement.style.setProperty(
      "--chat-font-size",
      `${appPrefs.chatFontSize || 13}px`
    );
    const ui = (appPrefs.uiFont || "Instrument Sans").trim();
    const code = (appPrefs.codeFont || "Geist Mono").trim();
    document.documentElement.style.setProperty(
      "--font-sans",
      `"${ui}", "Instrument Sans", "Segoe UI", system-ui, sans-serif`
    );
    document.documentElement.style.setProperty(
      "--font-mono",
      `"${code}", "Geist Mono", ui-monospace, SFMono-Regular, monospace`
    );
    document.body.style.fontFamily = `"${ui}", "Instrument Sans", "Segoe UI", system-ui, sans-serif`;
    try {
      localStorage.setItem(APP_PREFS_KEY, JSON.stringify(appPrefs));
    } catch {
      /* ignore */
    }
  }, [appPrefs]);

  useEffect(() => {
    try {
      localStorage.setItem("ho_send_key", sendKey);
      localStorage.setItem("ho_queue_behavior", queueBehavior);
      localStorage.setItem("ho_sidebar_mode", sidebarMode);
      localStorage.setItem("ho_hidden_models_v1", JSON.stringify(hiddenModels));
      localStorage.setItem("ho_hidden_providers_v1", JSON.stringify(hiddenProviders));
      localStorage.setItem(PROVIDER_PREFS_KEY, JSON.stringify(providerPrefs));
    } catch {
      /* ignore */
    }
  }, [sendKey, queueBehavior, sidebarMode, hiddenModels, hiddenProviders, providerPrefs]);

  const anyRunning = sessions.some((s) => s.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => setTickNow(Date.now()), 250);
    // Crash-safe periodic SQLite flush while streaming (only dirty running sessions)
    const saveId = window.setInterval(() => {
      const savedMap = lastSavedSessionsRef.current;
      for (const s of sessionsRef.current) {
        if (s.status === "running" && savedMap.get(s.id) !== s) {
          savedMap.set(s.id, s);
          invoke("db_save_session", { session: s }).catch(() => {
            savedMap.delete(s.id);
          });
        }
      }
    }, 2500);
    return () => {
      window.clearInterval(id);
      window.clearInterval(saveId);
    };
  }, [anyRunning]);

  useEffect(() => {
    if (sessions.length === 0) return;
    const t = window.setTimeout(() => {
      // Dirty-only SQLite persistence: only write the session(s) whose object reference changed
      const savedMap = lastSavedSessionsRef.current;
      for (const s of sessions.slice(0, 50)) {
        if (savedMap.get(s.id) === s) continue;
        savedMap.set(s.id, s);
        invoke("db_save_session", { session: s }).catch(() => {
          savedMap.delete(s.id);
        });
      }
    }, 350);
    return () => window.clearTimeout(t);
  }, [sessions]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  useEffect(() => {
    const onZoom = (e: Event) => {
      const val = (e as CustomEvent<number>).detail;
      setZoom(Number.isFinite(val) ? val : getCurrentZoom());
    };
    window.addEventListener("handoff-zoom-change", onZoom);
    return () => window.removeEventListener("handoff-zoom-change", onZoom);
  }, []);

  const persistConfig = useCallback(
    (next: HandoffConfig) => {
      setCfg(next);
      invoke("save_config", { cfg: next }).catch((err) => {
        notify(`Failed to save config: ${String(err)}`);
      });
    },
    [notify]
  );

  const redetect = useCallback(async () => {
    setRedetecting(true);
    try {
      const list = await invoke<AgentStatus[]>("detect_agents");
      setAgents(list);
      const ready = list.filter((a) => a.installed).map((a) => a.name);
      const missing = list.filter((a) => !a.installed).map((a) => a.name);
      const summary =
        missing.length > 0
          ? `Found: ${ready.join(", ") || "none"} · Missing: ${missing.join(", ")}`
          : `All CLIs ready: ${ready.join(", ")}`;
      setLastDetectMsg(summary);
      notify(summary);
      return list;
    } catch (e) {
      const msg = `Re-detect failed: ${String(e)}`;
      setLastDetectMsg(msg);
      notify(msg);
      return [] as AgentStatus[];
    } finally {
      setRedetecting(false);
    }
  }, [notify]);

  // Frame-1 instant boot: hydrate config + saved sessions in parallel, show window immediately, then detect CLIs off-thread
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedCfg, dbSessions] = await Promise.all([
          invoke<HandoffConfig>("load_config"),
          invoke<AgentSession[]>("db_list_sessions", { limit: 100 }).catch(
            () => [] as AgentSession[]
          ),
        ]);
        if (cancelled) return;
        setCfg(loadedCfg);
        let saved: AgentSession[] = Array.isArray(dbSessions) ? dbSessions : [];
        if (saved.length === 0) {
          // One-time automatic migration from legacy localStorage key
          const legacy = loadSavedSessions();
          if (legacy.length > 0) {
            saved = legacy;
            for (const ls of legacy) {
              invoke("db_save_session", { session: ls }).catch(() => {});
            }
          }
        }
        if (saved.length > 0) {
          // Seed dirty-tracking map so initial hydration doesn't re-write all 50 sessions to SQLite
          const seedMap = new Map<string, AgentSession>();
          for (const s of saved) seedMap.set(s.id, s);
          lastSavedSessionsRef.current = seedMap;
          setSessions(saved);
          setActiveId(saved[0].id);
        } else {
          const prov = (loadedCfg.default_provider as ProviderId) || "claude";
          const initCwd = loadedCfg.workspaces[0] ?? "E:\\Projects";
          const initAcc = loadedCfg.accounts.find((a) => a.provider === prov)?.id ?? null;
          const s = makeSession(
            prov,
            initCwd,
            [],
            initAcc,
            (loadedCfg.default_effort as EffortLevel) || "medium",
            (loadedCfg.default_permission as PermissionMode) || "ask"
          );
          setSessions([s]);
          setActiveId(s.id);
        }
        bootDoneRef.current = true;
        requestAnimationFrame(() => {
          invoke("show_main_window").catch(() => {});
        });
        window.setTimeout(() => {
          if (cancelled) return;
          invoke<AgentStatus[]>("detect_agents")
            .then((detected) => {
              if (cancelled) return;
              setAgents(detected);
              // Update default model if session still holds placeholder
              setSessions((prev) =>
                prev.map((s) => {
                  if (s.messages.length > 0) return s;
                  const meta = detected.find((a) => a.id === s.provider);
                  if (meta && meta.models.length > 0 && s.model === "default") {
                    return { ...s, model: meta.models[0] };
                  }
                  return s;
                })
              );
            })
            .catch(() => {});
        }, 220);
      } catch (err) {
        bootDoneRef.current = true;
        invoke("show_main_window").catch(() => {});
        notify(String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [notify]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeId) ?? null,
    [sessions, activeId]
  );

  useEffect(() => {
    if (!activeId) return;
    setOpenTabIds((prev) => {
      const next = prev.includes(activeId) ? prev : [...prev, activeId];
      try {
        localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, [activeId]);

  useEffect(() => {
    if (sessions.length === 0) return;
    const valid = new Set(sessions.map((s) => s.id));
    setOpenTabIds((prev) => {
      const filtered = prev.filter((id) => valid.has(id));
      if (filtered.length === prev.length) return prev;
      try {
        localStorage.setItem("ho_open_tabs_v1", JSON.stringify(filtered));
      } catch {
        /* ignore */
      }
      return filtered;
    });
  }, [sessions]);

  const restoreClipBundleIfMatch = useCallback(
    (rawPasted: string) => {
      const norm = (s: string) => s.replace(/\r\n/g, "\n").trim();
      const pastedNorm = norm(rawPasted);
      if (!pastedNorm) return;
      let bundle = promptClipBundleRef.current;
      if (!bundle) {
        try {
          const saved = localStorage.getItem("ho_clip_bundle_v1");
          if (saved) bundle = JSON.parse(saved);
        } catch {
          bundle = null;
        }
      }
      if (bundle && bundle.attachments.length > 0 && pastedNorm === norm(bundle.text)) {
        setAttachments((prev) => Array.from(new Set([...prev, ...bundle.attachments])));
        notify(`Restored ${bundle.attachments.length} attachment${bundle.attachments.length === 1 ? "" : "s"}`);
      }
    },
    [setAttachments, notify]
  );

  useEffect(() => {
    const onCtxPaste = (ev: Event) => {
      const txt = (ev as CustomEvent<string>).detail;
      if (typeof txt === "string") restoreClipBundleIfMatch(txt);
    };
    window.addEventListener("handoff-clipboard-paste", onCtxPaste);
    return () => window.removeEventListener("handoff-clipboard-paste", onCtxPaste);
  }, [restoreClipBundleIfMatch]);

  const handleComposerPaste = useCallback(
    async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      // Restore full prompt bundle (text + attachments) copied from inside Handoff.
      const pastedText = e.clipboardData?.getData("text/plain") ?? "";
      restoreClipBundleIfMatch(pastedText);
      const trimmedPaste = pastedText.trim();
      if (
        appPrefs.autoOfferUrlAttach !== false &&
        /^https?:\/\/\S+$/i.test(trimmedPaste) &&
        !trimmedPaste.includes("\n")
      ) {
        setPastedUrlOffer(trimmedPaste);
      }
      const items = Array.from(e.clipboardData?.items ?? []);
      const files: File[] = [];
      for (const it of items) {
        if (it.kind === "file") {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length === 0) return;
      e.preventDefault();
      const added: string[] = [];
      for (const file of files) {
        try {
          const buf = await file.arrayBuffer();
          const bytes = Array.from(new Uint8Array(buf));
          const isImg = file.type.startsWith("image/");
          const savedPath =
            isImg && !file.name
              ? await invoke<string>("save_pasted_image", {
                  bytes,
                  ext: file.type.split("/")[1] || "png",
                })
              : await invoke<string>("save_pasted_file", {
                  name: file.name || `paste.${file.type.split("/")[1] || "bin"}`,
                  bytes,
                });
          added.push(savedPath);
        } catch (err) {
          notify(`Paste failed: ${String(err)}`);
        }
      }
      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
        notify(`Attached ${added.length} file${added.length === 1 ? "" : "s"}`);
      }
    },
    [notify, appPrefs.autoOfferUrlAttach]
  );

  const handleDropFiles = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDraggingFiles(false);
      const internalPath = e.dataTransfer?.getData("application/x-handoff-file");
      if (internalPath) {
        setAttachments((prev) => (prev.includes(internalPath) ? prev : [...prev, internalPath]));
        composerRef.current?.focus();
        return;
      }
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      const added: string[] = [];
      for (const file of files) {
        try {
          const buf = await file.arrayBuffer();
          const bytes = Array.from(new Uint8Array(buf));
          const savedPath = await invoke<string>("save_pasted_file", {
            name: file.name || "dropped-file",
            bytes,
          });
          added.push(savedPath);
        } catch (err) {
          notify(`Drop failed: ${String(err)}`);
        }
      }
      if (added.length > 0) {
        setAttachments((prev) => [...prev, ...added]);
        notify(`Attached ${added.length} dropped file${added.length === 1 ? "" : "s"}`);
      }
    },
    [notify]
  );

  const openWorkspaceFile = useCallback(
    (rawPath: string, line?: number) => {
      const cwd = activeSession?.cwd || "";
      const isAbs = /^[A-Za-z]:[\\/]/.test(rawPath) || rawPath.startsWith("/");
      const sep = cwd.includes("\\") ? "\\" : "/";
      const full = isAbs
        ? rawPath
        : `${cwd.replace(/[\\/]+$/, "")}${sep}${rawPath.replace(/[\\/]+/g, sep)}`;
      setInspectorTab("files");
      setExternalPreviewFile({ id: Date.now(), path: full, line });
      setInspectorOpen(true);
    },
    [activeSession?.cwd]
  );

  const openWorkspaceDiff = useCallback((relPath: string) => {
    const clean = relPath.replace(/\\/g, "/");
    const now = Date.now();
    setInspectorTab("files");
    setFilesModeSignal({ id: now, mode: "changes" });
    setExternalDiffFile({ id: now, path: clean });
    setInspectorOpen(true);
  }, []);

  const refreshGitInfo = useCallback((cwd: string, includeDiffStat = false) => {
    // Consolidated: derive changedFiles & numStat from the single cached git_file_numstat call
    invoke<{ path: string; added: number; deleted: number; status: string; staged?: boolean; is_binary?: boolean }[]>("git_file_numstat", { cwd })
      .then((list) => {
        const items = Array.isArray(list) ? list : [];
        setFileNumStats(items);
        setChangedFiles(
          items.map((it) => `${it.status === "A" ? "??" : it.status.padEnd(2, " ")} ${it.path}`)
        );
      })
      .catch(() => {
        setFileNumStats([]);
        setChangedFiles([]);
      });
    if (includeDiffStat) {
      invoke<string>("git_diff_summary", { cwd })
        .then(setDiffStat)
        .catch(() => setDiffStat(""));
    }
  }, []);

  useEffect(() => {
    if (!activeSession) return;
    // Defer slightly so Frame-1 boot never competes with git/fs subprocesses
    const delay = bootDoneRef.current ? 40 : 180;
    const t = window.setTimeout(() => {
      refreshGitInfo(activeSession.cwd, inspectorOpen);
      setSessionGitTick((n) => n + 1);
    }, delay);
    return () => window.clearTimeout(t);
  }, [activeSession?.id, activeSession?.cwd, activeSession?.status, inspectorOpen, refreshGitInfo]);

  const activeSessionEditedKey = useMemo(() => {
    if (!activeSession) return "";
    const normCwd = activeSession.cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const toRel = (fp: string) => {
      const n = fp.replace(/\\/g, "/").replace(/^\.\//, "");
      return n.toLowerCase().startsWith(normCwd + "/") ? n.slice(normCwd.length + 1) : n;
    };
    const tools = activeSession.messages.flatMap((m) => m.tools ?? []);
    return Array.from(new Set(extractEditedFiles(tools).map(toRel)))
      .filter(Boolean)
      .join("\n");
  }, [activeSession?.id, activeSession?.cwd, activeSession?.messages]);

  useEffect(() => {
    if (!activeSession || !activeSessionEditedKey) {
      setSessionFileStats([]);
      return;
    }
    const paths = activeSessionEditedKey.split("\n").filter(Boolean);
    let cancelled = false;
    invoke<{ path: string; added: number; deleted: number; status: string; staged?: boolean; is_binary?: boolean }[]>(
      "git_stats_for_files",
      { cwd: activeSession.cwd, paths }
    )
      .then((list) => {
        if (!cancelled) setSessionFileStats(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setSessionFileStats([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.id, activeSession?.cwd, activeSessionEditedKey, sessionGitTick]);

  const dispatchPrompt = useCallback(
    async (
      sessionId: string,
      promptText: string,
      attachList: string[],
      contextList: ContextChip[] = []
    ) => {
      const target = sessionsRef.current.find((s) => s.id === sessionId);
      if (!target) return;
      const acc = cfg.accounts.find((a) => a.id === target.accountId);
      const uniq =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID().slice(0, 8)
          : `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const userMsgId = `u-${uniq}`;
      const botMsgId = `a-${uniq}`;
      const knownResumeId = target.providerSessionIds?.[target.provider] ?? null;
      const lastSeenCount = target.providerLastMsgCount?.[target.provider] ?? 0;
      const carryover = buildContextCarryover(
        target.provider,
        target.messages,
        Boolean(knownResumeId),
        lastSeenCount
      );
      const ctxPrefix = serializeContextBlocks(contextList);
      const effectivePrompt = `${carryover || ""}${ctxPrefix}${promptText}`;
      const byokPrompt = `${ctxPrefix}${promptText}`;
      const nextSeenCount = target.messages.length + 2;

      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status: "running",
                updatedAt: Date.now(),
                title: smartTitle(s.title, promptText),
                titleSource:
                  !s.titleSource || s.titleSource === "default"
                    ? "fallback"
                    : s.titleSource,
                providerLastMsgCount: {
                  ...(s.providerLastMsgCount ?? {}),
                  [target.provider]: nextSeenCount,
                },
                messages: [
                  ...s.messages,
                  {
                    id: userMsgId,
                    role: "user",
                    text: promptText,
                    attachments: attachList,
                    contexts: contextList.length > 0 ? contextList : undefined,
                    ts: Date.now(),
                  },
                  {
                    id: botMsgId,
                    role: "assistant",
                    text: "",
                    thoughts: [],
                    tools: [],
                    ts: Date.now(),
                    startedAt: Date.now(),
                    model: target.model,
                    provider: target.provider,
                    effort: target.effort,
                  },
                ],
              }
            : s
        )
      );

      try {
        if ((target.provider as string).startsWith("byok:")) {
          const byokId = (target.provider as string).slice(5);
          const history = target.messages
            .filter((m) => (m.role === "user" || m.role === "assistant") && m.text.trim())
            .map((m) => ({ role: m.role, content: m.text }));
          await invoke("run_byok_prompt", {
            sessionId,
            providerId: byokId,
            model: target.model,
            prompt: byokPrompt,
            history,
          });
        } else {
          await invoke("send_prompt", {
            req: {
              session_id: sessionId,
              provider: target.provider,
              cwd: target.cwd,
              prompt: effectivePrompt,
              model: target.model,
              effort: target.effort,
              permission: target.permission,
              config_dir: acc?.config_dir || null,
              resume_session_id: knownResumeId,
              attachments: attachList,
            },
          });
        }
      } catch (err) {
        setSessions((prev) =>
          prev.map((s) => {
            if (s.id !== sessionId) return s;
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
                text: String(err),
                error: true,
              };
            }
            return { ...s, status: "error", messages: msgs };
          })
        );
      }
    },
    [cfg.accounts]
  );

  const dispatchRef = useRef(dispatchPrompt);
  dispatchRef.current = dispatchPrompt;
  const pendingSteerRef = useRef<Record<string, { text: string; attachments: string[] }>>({});
  const titleInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let unlisten: (() => void) | null = null;

    const applyBatchToSessions = (prev: AgentSession[], batch: AgentStreamEvent[]) => {
      let nextPrompt: { sid: string; text: string; attachments: string[] } | null = null;
      const titleJobs: Array<{
        sid: string;
        provider: string;
        userText: string;
        assistantText: string;
      }> = [];
      const bySession = new Map<string, AgentStreamEvent[]>();
      for (const ev of batch) {
        let arr = bySession.get(ev.session_id);
        if (!arr) {
          arr = [];
          bySession.set(ev.session_id, arr);
        }
        arr.push(ev);
      }

      const updated = prev.map((origS) => {
        const events = bySession.get(origS.id);
        if (!events || events.length === 0) return origS;
        let s = origS;
        let msgs: AgentSession["messages"] | null = null;
        const ensureMsgs = () => {
          if (!msgs) msgs = [...s.messages];
          return msgs;
        };

        for (const p of events) {
          if (p.kind === "mode") {
            s = {
              ...s,
              runtimeMode: p.runtime_mode ?? (p.content.toLowerCase().includes("acp") ? "acp" : "oneshot"),
              runtimeNote: p.runtime_note ?? undefined,
            };
            continue;
          }
          if (p.kind === "session" && p.provider_session_id) {
            s = {
              ...s,
              providerSessionId: p.provider_session_id,
              providerSessionIds: {
                ...(s.providerSessionIds ?? {}),
                [s.provider]: p.provider_session_id,
              },
            };
            continue;
          }
          if (p.kind === "meta") {
            try {
              const parsed = JSON.parse(p.content);
              if (Array.isArray(parsed?.slash_commands)) {
                const cmds = parsed.slash_commands.filter((x: unknown) => typeof x === "string");
                setSlashMapBySession((prevMap) => ({ ...prevMap, [p.session_id]: cmds }));
              }
            } catch {
              /* ignore */
            }
            continue;
          }
          if (p.kind === "cancelled") {
            const steered = pendingSteerRef.current[s.id];
            if (steered) {
              delete pendingSteerRef.current[s.id];
              nextPrompt = { sid: s.id, text: steered.text, attachments: steered.attachments };
            }
            const mArr = ensureMsgs();
            const last = mArr[mArr.length - 1];
            if (last && last.role === "assistant") {
              const finalTools = (last.tools ?? []).map((t) =>
                t.status === "running" ? { ...t, status: "error" as const } : t
              );
              const finalBlocks = last.blocks?.map((b) =>
                b.type === "tool" && b.tool.status === "running"
                  ? { ...b, tool: { ...b.tool, status: "error" as const } }
                  : b
              );
              mArr[mArr.length - 1] = {
                ...last,
                cancelled: true,
                tools: finalTools,
                blocks: finalBlocks,
                durationMs:
                  p.duration_ms ??
                  last.durationMs ??
                  (last.startedAt ? Date.now() - last.startedAt : undefined),
              };
            }
            s = {
              ...s,
              status: "idle" as const,
              messages: mArr,
              lastDurationMs: p.duration_ms ?? s.lastDurationMs,
            };
            continue;
          }
          if (p.kind === "done") {
            const mArr = ensureMsgs();
            const last = mArr[mArr.length - 1];
            const hadError = Boolean(last?.error || last?.authError || last?.quotaError);
            const nextQueue = [...s.queue];
            if (!hadError && nextQueue.length > 0) {
              const head = nextQueue.shift()!;
              nextPrompt = { sid: s.id, text: head.text, attachments: head.attachments };
            }
            if (last && last.role === "assistant") {
              const settle: "done" | "error" = hadError ? "error" : "done";
              const finalTools = (last.tools ?? []).map((t) =>
                t.status === "running" ? { ...t, status: settle } : t
              );
              const finalBlocks = last.blocks?.map((b) =>
                b.type === "tool" && b.tool.status === "running"
                  ? { ...b, tool: { ...b.tool, status: settle } }
                  : b
              );
              mArr[mArr.length - 1] = {
                ...last,
                tools: finalTools,
                blocks: finalBlocks,
                durationMs:
                  p.duration_ms ??
                  last.durationMs ??
                  (last.startedAt ? Date.now() - last.startedAt : undefined),
              };
            }
            if (s.id !== activeIdRef.current) {
              const msg = hadError
                ? `${getProviderMeta(s.provider).label} hit an error in "${s.title}"`
                : `${getProviderMeta(s.provider).label} finished "${s.title}"`;
              notify(msg);
              const shouldNotify = hadError
                ? appPrefsRef.current.notifyErrors
                : appPrefsRef.current.notificationsEnabled;
              if (
                shouldNotify &&
                typeof Notification !== "undefined" &&
                Notification.permission === "granted"
              ) {
                try {
                  new Notification("Handoff", { body: msg });
                } catch {
                  /* ignore */
                }
              }
              if (appPrefsRef.current.soundEnabled && appPrefsRef.current.soundVolume > 0) {
                try {
                  const ctx = new AudioContext();
                  const osc = ctx.createOscillator();
                  const gain = ctx.createGain();
                  osc.type = "sine";
                  osc.frequency.value = hadError ? 330 : 660;
                  gain.gain.value = (appPrefsRef.current.soundVolume / 100) * 0.12;
                  osc.connect(gain);
                  gain.connect(ctx.destination);
                  osc.start();
                  osc.stop(ctx.currentTime + 0.16);
                } catch {
                  /* ignore */
                }
              }
            }
            s = {
              ...s,
              status: hadError ? ("error" as const) : ("idle" as const),
              messages: mArr,
              queue: nextQueue,
              lastDurationMs: p.duration_ms ?? s.lastDurationMs,
            };
            const titleMode = appPrefsRef.current.autoTitleMode || "auto";
            if (
              !hadError &&
              titleMode !== "off" &&
              s.titleSource === "fallback" &&
              !titleInFlightRef.current.has(s.id)
            ) {
              const firstUser = mArr.find((m) => m.role === "user" && m.text.trim().length > 0);
              const firstBot = mArr.find(
                (m) => m.role === "assistant" && m.text.trim().length > 0 && !m.error
              );
              if (firstUser && firstBot) {
                titleJobs.push({
                  sid: s.id,
                  provider: s.provider,
                  userText: firstUser.text,
                  assistantText: firstBot.text,
                });
              }
            }
            continue;
          }
          if (p.kind === "usage") {
            const rawIn = p.input_tokens ?? 0;
            const rawOut = p.output_tokens ?? 0;
            const rawCached = p.cached_tokens ?? 0;
            const rawThink = p.thinking_tokens ?? 0;
            const isCum = Boolean(p.usage_is_cumulative);

            const msgIn = isCum ? Math.max(0, rawIn - s.inputTokens) : rawIn;
            const msgOut = isCum ? Math.max(0, rawOut - s.outputTokens) : rawOut;
            const msgCached = isCum
              ? Math.max(0, rawCached - (s.cachedTokens ?? 0))
              : rawCached;
            const msgThink = isCum
              ? Math.max(0, rawThink - (s.thinkingTokens ?? 0))
              : rawThink;

            const mArr = ensureMsgs();
            const last = mArr[mArr.length - 1];
            if (last && last.role === "assistant") {
              mArr[mArr.length - 1] = {
                ...last,
                inputTokens: (last.inputTokens ?? 0) + msgIn,
                outputTokens: (last.outputTokens ?? 0) + msgOut,
                cachedTokens: (last.cachedTokens ?? 0) + msgCached,
                thinkingTokens: (last.thinkingTokens ?? 0) + msgThink,
              };
            }
            s = {
              ...s,
              messages: mArr,
              inputTokens: isCum ? rawIn : s.inputTokens + rawIn,
              outputTokens: isCum ? rawOut : s.outputTokens + rawOut,
              cachedTokens: isCum ? rawCached : (s.cachedTokens ?? 0) + rawCached,
              thinkingTokens: isCum ? rawThink : (s.thinkingTokens ?? 0) + rawThink,
            };
            continue;
          }

          const mArr = ensureMsgs();
          const last = mArr[mArr.length - 1];
          if (!last || last.role !== "assistant") continue;
          if (p.kind === "text") {
            const blocks = [...(last.blocks ?? [])];
            const tail = blocks[blocks.length - 1];
            if (tail && tail.type === "text") {
              blocks[blocks.length - 1] = { type: "text", text: tail.text + p.content };
            } else {
              blocks.push({ type: "text", text: p.content });
            }
            mArr[mArr.length - 1] = { ...last, text: last.text + p.content, blocks };
          } else if (p.kind === "thought") {
            const blocks = [...(last.blocks ?? [])];
            const tail = blocks[blocks.length - 1];
            if (tail && tail.type === "thought") {
              blocks[blocks.length - 1] = { type: "thought", text: tail.text + p.content };
            } else {
              blocks.push({ type: "thought", text: p.content });
            }
            mArr[mArr.length - 1] = {
              ...last,
              thoughts: [...(last.thoughts ?? []), p.content],
              blocks,
            };
          } else if (p.kind === "tool") {
            const newTool = {
              id: p.tool_id ?? undefined,
              name: p.tool_name || "tool",
              input: p.content,
              status: (p.tool_status as "running" | "done" | "error") ?? "done",
              isSubagent: Boolean(p.is_subagent),
              subagentRole: p.subagent_role ?? undefined,
            };
            const blocks = [...(last.blocks ?? []), { type: "tool" as const, tool: newTool }];
            mArr[mArr.length - 1] = {
              ...last,
              tools: [...(last.tools ?? []), newTool],
              blocks,
            };
          } else if (p.kind === "tool_update") {
            const tools = [...(last.tools ?? [])];
            const idx = p.tool_id
              ? tools.findIndex((t) => t.id === p.tool_id)
              : tools.length - 1;
            const mappedStatus: "running" | "done" | "error" =
              p.tool_status === "failed" || p.tool_status === "error"
                ? "error"
                : p.tool_status === "completed" || p.tool_status === "done"
                  ? "done"
                  : "running";
            if (idx >= 0) {
              const cur = tools[idx];
              const updatedTool = {
                ...cur,
                output: p.content ? (cur.output ? `${cur.output}\n${p.content}` : p.content) : cur.output,
                status: mappedStatus,
                exitCode: p.exit_code ?? cur.exitCode,
                diff: p.diff ?? cur.diff,
              };
              tools[idx] = updatedTool;
              const blocks = last.blocks ? [...last.blocks] : undefined;
              if (blocks) {
                let bIdx = -1;
                if (p.tool_id) {
                  bIdx = blocks.findIndex((b) => b.type === "tool" && b.tool.id === p.tool_id);
                } else {
                  for (let k = blocks.length - 1; k >= 0; k--) {
                    if (blocks[k].type === "tool") {
                      bIdx = k;
                      break;
                    }
                  }
                }
                if (bIdx >= 0 && blocks[bIdx].type === "tool") {
                  blocks[bIdx] = { type: "tool", tool: updatedTool };
                }
              }
              mArr[mArr.length - 1] = { ...last, tools, blocks };
            }
          } else if (p.kind === "auth_error") {
            const clean = formatReadableError(p.content);
            if (clean && !last.text.includes(clean)) {
              mArr[mArr.length - 1] = {
                ...last,
                text: last.text ? `${last.text}\n\n${clean}` : clean,
                error: true,
                authError: true,
              };
            }
          } else if (p.kind === "quota_error") {
            const clean = formatReadableError(p.content);
            if (clean && !last.text.includes(clean)) {
              mArr[mArr.length - 1] = {
                ...last,
                text: last.text ? `${last.text}\n\n${clean}` : clean,
                error: true,
                quotaError: true,
              };
            }
          } else if (p.kind === "error") {
            const clean = formatReadableError(p.content);
            const lowerErr = clean.toLowerCase();
            // Ignore non-fatal background-task idle notices so normal replies are never marked red.
            if (
              lowerErr.includes("root agent idle; waiting for") ||
              lowerErr.includes("waiting for background task")
            ) {
              continue;
            }
            if (clean && !last.text.includes(clean)) {
              mArr[mArr.length - 1] = {
                ...last,
                text: last.text ? `${last.text}\n\n${clean}` : clean,
                error: true,
              };
            }
          }
          s = { ...s, messages: mArr };
        }
        return s;
      });

      if (nextPrompt) {
        const np: { sid: string; text: string; attachments: string[] } = nextPrompt;
        window.setTimeout(() => dispatchRef.current(np.sid, np.text, np.attachments), 80);
      }
      if (titleJobs.length > 0) {
        const mode = appPrefsRef.current.autoTitleMode || "auto";
        for (const job of titleJobs) {
          if (titleInFlightRef.current.has(job.sid)) continue;
          titleInFlightRef.current.add(job.sid);
          window.setTimeout(() => {
            invoke<string | null>("generate_session_title", {
              provider: job.provider,
              userMessage: job.userText,
              assistantMessage: job.assistantText,
              mode,
            })
              .then((generated) => {
                const nextTitle = typeof generated === "string" ? generated.trim() : "";
                if (!nextTitle) return;
                setSessions((cur) =>
                  cur.map((sess) =>
                    sess.id === job.sid && sess.titleSource === "fallback"
                      ? { ...sess, title: nextTitle, titleSource: "auto" }
                      : sess
                  )
                );
              })
              .catch(() => {
                /* keep fallback title */
              })
              .finally(() => {
                titleInFlightRef.current.delete(job.sid);
              });
          }, 120);
        }
      }
      return updated;
    };

    const flushPending = () => {
      streamRafRef.current = null;
      const batch = pendingStreamEventsRef.current;
      if (batch.length === 0) return;
      pendingStreamEventsRef.current = [];
      setSessions((prev) => applyBatchToSessions(prev, batch));
    };

    listen<AgentStreamEvent>("handoff-event", (ev) => {
      const p = ev.payload;
      const isStreamChunk =
        p.kind === "text" ||
        p.kind === "thought" ||
        p.kind === "tool" ||
        p.kind === "tool_update";
      if (isStreamChunk) {
        pendingStreamEventsRef.current.push(p);
        if (streamRafRef.current === null) {
          streamRafRef.current = window.requestAnimationFrame(flushPending);
        }
      } else {
        // Flush queued chunks synchronously first to guarantee strict event ordering
        if (streamRafRef.current !== null) {
          window.cancelAnimationFrame(streamRafRef.current);
          streamRafRef.current = null;
        }
        const batch = pendingStreamEventsRef.current;
        pendingStreamEventsRef.current = [];
        batch.push(p);
        setSessions((prev) => applyBatchToSessions(prev, batch));
      }
    }).then((fn) => {
      unlisten = fn;
    });

    return () => {
      if (streamRafRef.current !== null) {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    const delay = bootDoneRef.current ? 0 : 450;
    const t = window.setTimeout(() => {
      invoke<{ id: string; label: string; default_model: string }[]>("load_byok_providers")
        .then((list) => setByokProviders(Array.isArray(list) ? list : []))
        .catch(() => {});
    }, delay);
    return () => window.clearTimeout(t);
  }, [overlay]);

  useEffect(() => {
    const wsCwd = activeSession?.cwd ?? cfg.workspaces[0] ?? null;
    if (!wsCwd && !bootDoneRef.current) return;
    const norm = (wsCwd ?? "").trim().toLowerCase();
    if (lastScannedExtCwdRef.current === norm) return;
    const delay = bootDoneRef.current ? 150 : 850;
    const t = window.setTimeout(() => {
      lastScannedExtCwdRef.current = norm;
      invoke<{
        mcp_servers?: { name?: string; id?: string; source?: string }[];
        plugins?: { name?: string; id?: string; source?: string }[];
        skills?: { name: string; description: string }[];
      }>("scan_extensions", {
        workspaceCwd: wsCwd,
      })
        .then((snap) => {
          const uniqSkills: { name: string; description: string }[] = [];
          const seenSkill = new Set<string>();
          if (Array.isArray(snap?.skills)) {
            for (const sk of snap.skills) {
              const key = (sk.name || "").trim().toLowerCase();
              if (!key || seenSkill.has(key)) continue;
              seenSkill.add(key);
              uniqSkills.push({ name: sk.name, description: sk.description });
            }
          }
          setDiscoveredSkills(uniqSkills);

          const uniqMcp: { name: string; source?: string }[] = [];
          const seenMcp = new Set<string>();
          if (Array.isArray(snap?.mcp_servers)) {
            for (const m of snap.mcp_servers) {
              const name = (m.name || m.id || "server").trim();
              const key = name.toLowerCase();
              if (seenMcp.has(key)) continue;
              seenMcp.add(key);
              uniqMcp.push({ name, source: m.source });
            }
          }
          setExtMcp(uniqMcp);

          const uniqPlug: { name: string; source?: string }[] = [];
          const seenPlug = new Set<string>();
          if (Array.isArray(snap?.plugins)) {
            for (const p of snap.plugins) {
              const name = (p.name || p.id || "plugin").trim();
              const key = name.toLowerCase();
              if (seenPlug.has(key)) continue;
              seenPlug.add(key);
              uniqPlug.push({ name, source: p.source });
            }
          }
          setExtPlugins(uniqPlug);

          setExtCounts({
            mcp: uniqMcp.length,
            plugins: uniqPlug.length,
            skills: uniqSkills.length,
          });
        })
        .catch(() => {});
    }, delay);
    return () => window.clearTimeout(t);
  }, [activeSession?.cwd, cfg.workspaces]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [draft, activeId]);

  useEffect(() => {
    if (!tabCtxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (tabCtxMenuRef.current && !tabCtxMenuRef.current.contains(e.target as Node)) {
        setTabCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTabCtxMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabCtxMenu]);

  useEffect(() => {
    if (!quotaPopoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (quotaPopoverRef.current && !quotaPopoverRef.current.contains(e.target as Node)) {
        setQuotaPopoverOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [quotaPopoverOpen]);

  useEffect(() => {
    if (!extOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (extMenuRef.current && !extMenuRef.current.contains(e.target as Node)) {
        setExtOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, [extOpen]);

  useEffect(() => {
    let unlistenPerm: (() => void) | null = null;
    let unlistenQ: (() => void) | null = null;
    listen<PermissionRequestPayload>(
      "handoff-permission",
      (ev) => {
        setPendingPerm(ev.payload);
      }
    ).then((fn) => {
      unlistenPerm = fn;
    });
    listen<AskQuestionPayload>(
      "handoff-question",
      (ev) => {
        if (!ev.payload.request_id) return;
        setPendingQuestion({
          session_id: ev.payload.session_id,
          request_id: ev.payload.request_id,
          question: ev.payload.question,
          options: Array.isArray(ev.payload.options) ? ev.payload.options : [],
          questions: Array.isArray(ev.payload.questions) ? ev.payload.questions : undefined,
        });
      }
    ).then((fn) => {
      unlistenQ = fn;
    });
    return () => {
      if (unlistenPerm) unlistenPerm();
      if (unlistenQ) unlistenQ();
    };
  }, []);

  const lastMsg = activeSession?.messages[activeSession.messages.length - 1];
  const lastMsgToolCount = lastMsg?.tools?.length ?? 0;
  const lastMsgThoughtCount = lastMsg?.thoughts?.length ?? 0;

  useEffect(() => {
    setVisibleMsgLimit(60);
    isNearBottomRef.current = true;
    setIsNearBottom(true);
    window.requestAnimationFrame(() => {
      const el = chatScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, [activeId]);

  useEffect(() => {
    const root = chatScrollRef.current;
    if (!root || !activeSession || activeSession.messages.length === 0) return;
    const userMsgs = activeSession.messages.filter((m) => m.role === "user");
    if (userMsgs.length < 2) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const id = entry.target.id.replace(/^msg-/, "");
            const idx = userMsgs.findIndex((m) => m.id === id);
            if (idx >= 0) setActivePromptIdx(idx);
          }
        }
      },
      { root, rootMargin: "-15% 0px -65% 0px", threshold: 0.01 }
    );
    for (const m of userMsgs) {
      const el = document.getElementById(`msg-${m.id}`);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [activeId, activeSession?.messages.length]);

  useEffect(() => {
    if (!isNearBottomRef.current) return;
    const el = chatScrollRef.current;
    if (!el) return;
    window.requestAnimationFrame(() => {
      if (isNearBottomRef.current && chatScrollRef.current) {
        chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      }
    });
  }, [
    activeSession?.messages.length,
    lastMsg?.text,
    lastMsgToolCount,
    lastMsgThoughtCount,
    activeSession?.status,
  ]);

  const isolateInWorktree = useCallback(async () => {
    if (!activeSession) return;
    const br = `agent-${activeSession.provider}-${Date.now().toString().slice(-4)}`;
    try {
      const wt = await invoke<string>("create_worktree", {
        repoPath: activeSession.cwd,
        branchName: br,
      });
      setSessions((prev) =>
        prev.map((s) => (s.id === activeSession.id ? { ...s, cwd: wt, branch: br } : s))
      );
      notify(`Created worktree: ${br}`);
    } catch (err) {
      notify(`Worktree error: ${String(err)}`);
    }
  }, [activeSession, notify]);

  const refreshAgyQuota = useCallback(() => {
    invoke<{ group: string; label: string; remaining_pct: number; resets_at: string }[]>(
      "get_agy_usage"
    )
      .then((list) => {
        if (Array.isArray(list)) setAgyQuota(list);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const t = window.setTimeout(refreshAgyQuota, 1500);
    return () => window.clearTimeout(t);
  }, [refreshAgyQuota]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Explicit terminal-focus scope: prevent global app shortcuts (Ctrl+1..9,
      // Ctrl+Shift+T, Ctrl+W, Ctrl+,, Ctrl+Shift+B, etc.) from hijacking focus
      // while typing in xterm or interacting with terminal chrome.
      const activeEl = document.activeElement as HTMLElement | null;
      const inTerminal = Boolean(
        activeEl?.closest?.('[data-terminal-root="true"]') ||
          (e.target as HTMLElement | null)?.closest?.('[data-terminal-root="true"]')
      );
      if (inTerminal) {
        const isToggleTerm = (e.ctrlKey || e.metaKey) && e.key === "`";
        if (isToggleTerm) {
          e.preventDefault();
          setTerminalOpen((v) => !v);
          return;
        }
        if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "t") {
          e.preventDefault();
          const targetCwd = activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
          invoke("open_target", { target: targetCwd, kind: "terminal" }).catch((err) =>
            notify(String(err))
          );
          return;
        }
        // Let terminal handle all other chords (copy/paste/search/tabs/signals)
        return;
      }

      if (e.key === "Escape") {
        // Yield to higher-priority modals/popovers so they close one layer at a time
        if (editingFile || manageModelsOpen || paletteOpen) {
          if (paletteOpen) setPaletteOpen(false);
          return;
        }
        setOverlay("none");
        setMenuOpen(false);
        setExtOpen(false);
        setRenamingId(null);
        setFindOpen(false);
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        const restored = closedStackRef.current.pop();
        if (restored) {
          invoke("db_save_session", { session: restored }).catch(() => {});
          setSessions((prev) => [restored, ...prev]);
          setActiveId(restored.id);
          notify(`Restored "${restored.title}"`);
        }
      } else if (e.key === "F2" && !e.ctrlKey && !e.metaKey && !e.altKey && activeSession) {
        e.preventDefault();
        setHeaderRenameDraft(activeSession.title);
        setHeaderRenaming(true);
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d" && activeSession) {
        e.preventDefault();
        const next = !activeSession.pinned;
        updateActiveSession({ pinned: next });
        notify(next ? "Starred chat" : "Removed star");
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "Home" && chatScrollRef.current) {
        e.preventDefault();
        isNearBottomRef.current = false;
        chatScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "End" && chatScrollRef.current) {
        e.preventDefault();
        isNearBottomRef.current = true;
        setIsNearBottom(true);
        chatScrollRef.current.scrollTo({ top: chatScrollRef.current.scrollHeight, behavior: "smooth" });
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setInspectorTab("files");
        setInspectorOpen(true);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && activeSession) {
        const userMsgs = activeSession.messages.filter((m) => m.role === "user");
        if (userMsgs.length > 0) {
          e.preventDefault();
          const delta = e.key === "ArrowUp" ? -1 : 1;
          const nextIdx = Math.min(Math.max(0, activePromptIdx + delta), userMsgs.length - 1);
          setActivePromptIdx(nextIdx);
          isNearBottomRef.current = false;
          const el = document.getElementById(`msg-${userMsgs[nextIdx].id}`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = parseInt(e.key, 10) - 1;
        const targetId = openTabIds[idx] ?? sessions[idx]?.id;
        if (targetId) {
          e.preventDefault();
          setActiveId(targetId);
          setOverlay("none");
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        const cwd = activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
        const existingEmpty = sessions.find(
          (x) => x.messages.length === 0 && x.cwd.toLowerCase() === cwd.toLowerCase()
        );
        if (existingEmpty) {
          setActiveId(existingEmpty.id);
          setOverlay("none");
          composerRef.current?.focus();
          notify("Already in an empty conversation — start chatting!");
          return;
        }
        const prov = activeSession?.provider ?? "claude";
        const acc = cfg.accounts.find((a) => a.provider === prov)?.id ?? null;
        const s = makeSession(
          prov,
          cwd,
          agents,
          acc,
          (cfg.default_effort as EffortLevel) || "medium",
          (cfg.default_permission as PermissionMode) || "ask"
        );
        setSessions((p) => [s, ...p]);
        setActiveId(s.id);
        setOverlay("none");
        window.setTimeout(() => composerRef.current?.focus(), 0);
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === ",") {
        e.preventDefault();
        setSettingsInitialTab("general");
        setOverlay((o) => (o === "settings" ? "none" : "settings"));
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === "/") {
        e.preventDefault();
        setSettingsInitialTab("shortcuts");
        setOverlay("settings");
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "Tab") {
        if (openTabIds.length > 1) {
          e.preventDefault();
          const curIdx = activeId ? openTabIds.indexOf(activeId) : 0;
          const step = e.shiftKey ? -1 : 1;
          const nextIdx = (curIdx + step + openTabIds.length) % openTabIds.length;
          setActiveId(openTabIds[nextIdx]);
          setOverlay("none");
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        if (activeId && openTabIds.length > 0) {
          e.preventDefault();
          setOpenTabIds((prev) => {
            const idx = prev.indexOf(activeId);
            const next = prev.filter((id) => id !== activeId);
            try {
              localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
            } catch {
              /* ignore */
            }
            if (next.length > 0) {
              setActiveId(next[Math.min(idx, next.length - 1)]);
            }
            return next;
          });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setAppPrefs((p) => ({ ...p, wrapDiffs: !p.wrapDiffs }));
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setInspectorOpen((v) => !v);
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setInspectorTab("files");
        setInspectorOpen(true);
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        setInspectorTab("files");
        setInspectorOpen(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key === "`") {
        e.preventDefault();
        setTerminalOpen((v) => !v);
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        if (activeSession) {
          invoke("open_target", { target: activeSession.cwd, kind: "terminal" }).catch((err) =>
            notify(String(err))
          );
        }
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        isolateInWorktree();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeSession, cfg, agents, isolateInWorktree, notify, editingFile, manageModelsOpen, paletteOpen, sessions, activePromptIdx, openTabIds]);

  const spawnSession = (provider: ProviderId, cwdOverride?: string) => {
    const cwd = cwdOverride ?? activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
    const pref = providerPrefs[provider];
    const st = agents.find((a) => a.id === provider);
    const acc =
      pref?.accountId ?? cfg.accounts.find((a) => a.provider === provider)?.id ?? null;
    const existingEmpty = sessions.find(
      (x) => x.messages.length === 0 && x.cwd.toLowerCase() === cwd.toLowerCase()
    );
    if (existingEmpty) {
      setSessions((prev) =>
        prev.map((x) => {
          if (x.id !== existingEmpty.id) return x;
          if (x.provider === provider) return x;
          const nextModel =
            pref?.model && (!st || st.models.includes(pref.model) || pref.model === "default")
              ? pref.model
              : (st?.models[0] ?? "default");
          return {
            ...x,
            provider,
            providerSessionId: x.providerSessionIds?.[provider] ?? null,
            model: nextModel,
            effort: pref?.effort ?? x.effort,
            permission: pref?.permission ?? x.permission,
            accountId: acc,
          };
        })
      );
      setActiveId(existingEmpty.id);
      setOverlay("none");
      window.setTimeout(() => composerRef.current?.focus(), 0);
      return;
    }
    const s = makeSession(
      provider,
      cwd,
      agents,
      acc,
      pref?.effort ?? ((cfg.default_effort as EffortLevel) || "medium"),
      pref?.permission ?? ((cfg.default_permission as PermissionMode) || "ask")
    );
    if (pref?.model && (!st || st.models.includes(pref.model) || pref.model === "default")) {
      s.model = pref.model;
    }
    setSessions((p) => [s, ...p]);
    setActiveId(s.id);
    setOverlay("none");
    window.setTimeout(() => composerRef.current?.focus(), 0);
  };

  const forkSession = (src: AgentSession) => {
    const forked: AgentSession = {
      ...src,
      id: `${src.provider}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${src.title} (fork)`,
      providerSessionId: null,
      status: "idle",
      queue: [],
      pinned: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setSessions((p) => [forked, ...p]);
    setActiveId(forked.id);
    setMenuOpen(false);
    notify("Forked session");
  };

  const refreshPrompts = useCallback(async () => {
    try {
      const list = await invoke<PromptPreset[]>("db_list_prompts");
      setPrompts(list);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshSavedLinks = useCallback(async () => {
    try {
      const list = await invoke<SavedLink[]>("db_list_saved_links");
      setSavedLinks(list);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => {
      refreshPrompts();
      refreshSavedLinks();
    }, 380);
    return () => window.clearTimeout(t);
  }, [refreshPrompts, refreshSavedLinks]);

  const addContextChip = useCallback(
    (chip: ContextChip) => {
      setContextChips((prev) => {
        if (prev.some((c) => c.id === chip.id)) return prev;
        return [...prev, chip];
      });
    },
    [setContextChips]
  );

  const attachGitContext = useCallback(
    async (kind: "diff" | "git") => {
      if (!activeSession?.cwd) return;
      try {
        const res = await invoke<ContextSnippetResult>("get_git_context_snippet", {
          cwd: activeSession.cwd,
          kind,
        });
        addContextChip({
          id: `git-${kind}-${activeSession.cwd}`,
          kind,
          label: kind === "diff" ? "Git Diff" : "Git Log",
          content: res.content,
          source: activeSession.cwd,
          bytes: res.bytes,
          estTokens: res.est_tokens,
          truncated: res.truncated,
        });
        notify(`Attached ${res.title}`);
      } catch (err) {
        notify(`Git context failed: ${String(err)}`);
      }
    },
    [activeSession?.cwd, addContextChip, notify]
  );

  const attachFolderTree = useCallback(
    async (subdir?: string) => {
      if (!activeSession?.cwd) return;
      try {
        const res = await invoke<ContextSnippetResult>("get_folder_tree_snippet", {
          cwd: activeSession.cwd,
          subdir: subdir || null,
          maxDepth: 3,
        });
        addContextChip({
          id: `folder-${subdir || "root"}-${activeSession.cwd}`,
          kind: "folder",
          label: res.title,
          content: res.content,
          source: subdir || activeSession.cwd,
          bytes: res.bytes,
          estTokens: res.est_tokens,
          truncated: res.truncated,
        });
        notify(`Attached ${res.title}`);
      } catch (err) {
        notify(`Folder tree failed: ${String(err)}`);
      }
    },
    [activeSession?.cwd, addContextChip, notify]
  );

  const attachUrlContext = useCallback(
    async (rawUrl: string) => {
      setUrlFetching(true);
      try {
        const res = await invoke<ContextSnippetResult>("fetch_url_markdown", {
          url: rawUrl.trim(),
        });
        addContextChip({
          id: `url-${rawUrl.trim().toLowerCase()}`,
          kind: "url",
          label: res.title,
          content: res.content,
          source: rawUrl.trim(),
          bytes: res.bytes,
          estTokens: res.est_tokens,
          truncated: res.truncated,
        });
        setUrlModalOpen(false);
        setUrlInput("");
        setPastedUrlOffer(null);
        notify(`Attached URL: ${res.title}`);
      } catch (err) {
        notify(`URL fetch failed: ${String(err)}`);
      } finally {
        setUrlFetching(false);
      }
    },
    [addContextChip, notify]
  );

  const attachSavedLink = useCallback(
    async (link: SavedLink) => {
      if (link.cached_md) {
        addContextChip({
          id: `link-${link.id}`,
          kind: "url",
          label: link.title,
          content: link.cached_md,
          source: link.url,
          bytes: link.cached_md.length,
          estTokens: Math.ceil(link.cached_md.length / 4),
        });
        notify(`Attached saved doc: ${link.title}`);
      } else {
        await attachUrlContext(link.url);
      }
    },
    [addContextChip, attachUrlContext, notify]
  );

  const attachSessionContext = useCallback(
    async (targetSessionId: string) => {
      try {
        const res = await invoke<ContextSnippetResult>("export_session_context_snippet", {
          id: targetSessionId,
        });
        addContextChip({
          id: `sess-${targetSessionId}`,
          kind: "session",
          label: res.title,
          content: res.content,
          bytes: res.bytes,
          estTokens: res.est_tokens,
        });
        notify(`Attached ${res.title}`);
      } catch (err) {
        notify(`Session attach failed: ${String(err)}`);
      }
    },
    [addContextChip, notify]
  );

  const finalizePromptInsert = useCallback(
    async (preset: PromptPreset, customValues: Record<string, string>) => {
      const evaluated = await evaluatePromptTemplate(preset.text, customValues, {
        cwd: activeSession?.cwd ?? "",
        branch: activeSession?.branch,
      });
      setDraft((prev) => {
        const stripped = prev.replace(/(^|\s)\/([^\s/]*)$/, "$1");
        if (!stripped.trim()) return evaluated;
        return `${stripped.trimEnd()}\n\n${evaluated}`;
      });
      invoke("db_mark_prompt_used", { id: preset.id })
        .then(() => refreshPrompts())
        .catch(() => {});
      window.setTimeout(() => composerRef.current?.focus(), 0);
    },
    [activeSession?.cwd, activeSession?.branch, setDraft, refreshPrompts]
  );

  const applyPromptPreset = useCallback(
    (preset: PromptPreset) => {
      const { autoVars, customVars } = extractTemplateVariables(preset.text);
      if (customVars.length > 0) {
        setPendingVarFill({ preset, customVars, autoVars });
        return;
      }
      finalizePromptInsert(preset, {});
    },
    [finalizePromptInsert]
  );

  // Active `@mention` & `/slash` triggers derived from draft
  const mentionMatch = !mentionDismissed ? draft.match(/(^|\s)@([^\s@]*)$/) : null;
  const slashMatch = !slashDismissed ? draft.match(/(^|\s)\/([^\s/]*)$/) : null;
  const mentionQuery = mentionMatch ? mentionMatch[2] : "";
  const slashQuery = slashMatch ? slashMatch[2].toLowerCase() : "";

  useEffect(() => {
    setSlashDismissed(false);
    setMentionDismissed(false);
  }, [draft]);

  useEffect(() => {
    if (!mentionMatch || !activeSession?.cwd) {
      setMentionHits([]);
      setMentionLoading(false);
      return;
    }
    const cleanQ = mentionQuery.toLowerCase();
    if (cleanQ.startsWith("session") || cleanQ.startsWith("http")) {
      setMentionHits([]);
      setMentionLoading(false);
      return;
    }
    let cancelled = false;
    setMentionLoading(true);
    const t = window.setTimeout(() => {
      invoke<WorkspaceFileHit[]>("search_workspace_files", {
        cwd: activeSession.cwd,
        query: mentionQuery,
        limit: 12,
      })
        .then((res) => {
          if (!cancelled) setMentionHits(res);
        })
        .catch(() => {
          if (!cancelled) setMentionHits([]);
        })
        .finally(() => {
          if (!cancelled) setMentionLoading(false);
        });
    }, 90);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [Boolean(mentionMatch), mentionQuery, activeSession?.cwd]);

  const slashMenuItems = useMemo<SlashMenuItem[]>(() => {
    if (!slashMatch) return [];
    const q = slashQuery;
    const presetItems: SlashMenuItem[] = prompts
      .filter(
        (p) =>
          !q ||
          p.trigger.toLowerCase().includes(q) ||
          p.title.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 8)
      .map((p) => ({
        id: `preset-${p.id}`,
        cmd: p.trigger,
        label: p.title,
        desc: p.pinned ? "Pinned preset" : "Preset",
        group: "Presets",
        preset: p,
      }));
    const workflows: SlashMenuItem[] = (
      [
        { id: "wf-diff", cmd: "diff", label: "Attach Git Diff", desc: "Attach HEAD diff as context", group: "Workflows" },
        { id: "wf-presets", cmd: "presets", label: "Manage Presets", desc: "Open Prompt Presets & Parrot import", group: "Workflows" },
        { id: "wf-links", cmd: "links", label: "Saved Doc Links", desc: "Manage cached @url doc links", group: "Workflows" },
        { id: "wf-mcp", cmd: "mcp", label: "MCP & Extensions", desc: "Open MCP, Skills & Plugins Hub", group: "Workflows" },
        { id: "wf-worktree", cmd: "worktree", label: "Git Worktree", desc: "Isolate session in git worktree", group: "Workflows" },
        { id: "wf-palette", cmd: "palette", label: "Command Palette", desc: "Open Ctrl+K Command Palette", group: "Workflows" },
      ] as SlashMenuItem[]
    ).filter((it) => !q || it.cmd.includes(q) || it.label.toLowerCase().includes(q));
    const runtime: SlashMenuItem[] = (activeId ? (slashMapBySession[activeId] ?? []) : [])
      .filter((c) => !q || c.toLowerCase().includes(q))
      .map((c) => ({ id: `cli-${c}`, cmd: c, label: c, desc: "CLI command", group: "CLI" as const }));
    const skills: SlashMenuItem[] = discoveredSkills
      .filter((sk) => !q || sk.name.toLowerCase().includes(q))
      .map((sk) => ({
        id: `skill-${sk.name}`,
        cmd: sk.name,
        label: sk.name,
        desc: sk.description || "Skill",
        group: "Skills" as const,
      }));

    const seen = new Set<string>();
    return [...presetItems, ...workflows, ...runtime, ...skills]
      .filter((it) => {
        if (seen.has(it.id)) return false;
        seen.add(it.id);
        return true;
      })
      .slice(0, 14);
  }, [Boolean(slashMatch), slashQuery, prompts, activeId, slashMapBySession, discoveredSkills]);

  const mentionMenuItems = useMemo<MentionMenuItem[]>(() => {
    if (!mentionMatch) return [];
    const q = mentionQuery.toLowerCase();
    const smart: MentionMenuItem[] = (
      [
        { id: "ctx-diff", label: "@diff", sub: "Uncommitted diff (HEAD)", group: "Smart Context", kind: "diff", value: "diff" },
        { id: "ctx-git", label: "@git", sub: "Status & last 15 commits", group: "Smart Context", kind: "git", value: "git" },
        { id: "ctx-folder", label: "@folder", sub: "Workspace directory tree", group: "Smart Context", kind: "folder", value: "folder" },
        { id: "ctx-url", label: "@url", sub: "Fetch web/doc page as Markdown", group: "Smart Context", kind: "url", value: "url" },
        { id: "ctx-session", label: "@session", sub: "Attach another chat session", group: "Smart Context", kind: "session", value: "session" },
      ] as MentionMenuItem[]
    ).filter((s) => !q || s.value.includes(q) || s.sub.toLowerCase().includes(q));

    const linkItems: MentionMenuItem[] = savedLinks
      .filter((l) => !q || l.title.toLowerCase().includes(q) || l.url.toLowerCase().includes(q))
      .slice(0, 4)
      .map((l) => ({
        id: `slink-${l.id}`,
        label: l.title,
        sub: l.url,
        meta: "Saved doc",
        group: "Saved Links",
        kind: "saved_link",
        value: l.id,
        estTokens: l.cached_md ? Math.ceil(l.cached_md.length / 4) : undefined,
      }));

    const sessionItems: MentionMenuItem[] =
      q.startsWith("session") || q.length >= 2
        ? sessions
            .filter((s) => s.id !== activeId && s.messages.length > 0)
            .filter((s) => {
              if (!q || q === "session" || q === "session:") return true;
              const needle = q.replace(/^session:?/, "");
              return !needle || s.title.toLowerCase().includes(needle);
            })
            .slice(0, q.startsWith("session") ? 6 : 2)
            .map((s) => ({
              id: `sess-${s.id}`,
              label: s.title,
              sub: s.cwd.split(/[\\/]/).pop() || s.provider,
              meta: `${s.messages.length} msgs`,
              group: "Sessions",
              kind: "session",
              value: s.id,
            }))
        : [];

    const fileItems: MentionMenuItem[] = mentionHits.slice(0, 8).map((f) => ({
      id: `file-${f.path}`,
      label: `@${f.rel_path}`,
      sub: f.is_dir ? "folder tree" : "attach file",
      group: "Workspace Files",
      kind: f.is_dir ? "dir" : "file",
      value: f.path,
      estTokens: f.is_dir ? undefined : f.est_tokens,
    }));

    return [...smart, ...linkItems, ...sessionItems, ...fileItems];
  }, [Boolean(mentionMatch), mentionQuery, savedLinks, sessions, activeId, mentionHits]);

  useEffect(() => {
    setSlashIdx(0);
  }, [slashQuery, slashMenuItems.length]);

  useEffect(() => {
    setMentionIdx(0);
  }, [mentionQuery, mentionMenuItems.length]);

  const selectSlashItem = useCallback(
    (it: SlashMenuItem) => {
      const stripSlash = (prev: string) => prev.replace(/(^|\s)\/([^\s/]*)$/, "$1");
      if (it.preset) {
        applyPromptPreset(it.preset);
      } else if (it.id === "wf-diff") {
        setDraft(stripSlash);
        attachGitContext("diff");
      } else if (it.id === "wf-presets") {
        setDraft(stripSlash);
        setPresetDraftInit(null);
        setPresetsModalTab("prompts");
        setPresetsModalOpen(true);
      } else if (it.id === "wf-links") {
        setDraft(stripSlash);
        setPresetsModalTab("links");
        setPresetsModalOpen(true);
      } else if (it.id === "wf-mcp") {
        setDraft(stripSlash);
        setSettingsInitialTab("extensions");
        setOverlay("settings");
      } else if (it.id === "wf-worktree") {
        setDraft(stripSlash);
        isolateInWorktree();
      } else if (it.id === "wf-palette") {
        setDraft(stripSlash);
        setPaletteOpen(true);
      } else {
        setDraft((prev) => prev.replace(/(^|\s)\/([^\s/]*)$/, `$1/${it.cmd} `));
      }
      window.setTimeout(() => composerRef.current?.focus(), 0);
    },
    [applyPromptPreset, attachGitContext, setDraft]
  );

  const selectMentionItem = useCallback(
    (it: MentionMenuItem) => {
      const stripMention = (prev: string) => prev.replace(/(^|\s)@([^\s@]*)$/, "$1");
      if (it.kind === "diff") {
        setDraft(stripMention);
        attachGitContext("diff");
      } else if (it.kind === "git") {
        setDraft(stripMention);
        attachGitContext("git");
      } else if (it.kind === "folder") {
        setDraft(stripMention);
        attachFolderTree();
      } else if (it.kind === "url") {
        setDraft(stripMention);
        setUrlModalOpen(true);
      } else if (it.kind === "saved_link") {
        setDraft(stripMention);
        const found = savedLinks.find((l) => l.id === it.value);
        if (found) attachSavedLink(found);
      } else if (it.kind === "session") {
        if (it.id === "ctx-session") {
          setDraft((prev) => prev.replace(/(^|\s)@([^\s@]*)$/, "$1@session:"));
          window.setTimeout(() => composerRef.current?.focus(), 0);
          return;
        }
        setDraft(stripMention);
        attachSessionContext(it.value);
      } else if (it.kind === "dir") {
        setDraft(stripMention);
        attachFolderTree(it.value);
      } else {
        setDraft((prev) => prev.replace(/(^|\s)@([^\s@]*)$/, `$1${it.label} `));
        setAttachments((prev) => (prev.includes(it.value) ? prev : [...prev, it.value]));
      }
      window.setTimeout(() => composerRef.current?.focus(), 0);
    },
    [attachGitContext, attachFolderTree, savedLinks, attachSavedLink, attachSessionContext, setDraft, setAttachments]
  );

  const handleSendOrQueue = () => {
    const text = draft.trim();
    if (!text || !activeSession) return;
    const attach = [...attachments];
    const ctxs = [...contextChips];
    composerHistoryRef.current.delete(activeSession.id);
    setDraft("");
    setAttachments([]);
    setContextChips([]);
    setPastedUrlOffer(null);
    isNearBottomRef.current = true;
    setIsNearBottom(true);
    if (activeSession.status === "running") {
      if (queueBehavior === "immediate") {
        pendingSteerRef.current[activeSession.id] = { text, attachments: attach };
        invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
        notify("Steering current turn…");
      } else {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === activeSession.id
              ? { ...s, queue: [...s.queue, { id: `q-${Date.now()}`, text, attachments: attach, contexts: ctxs }] }
              : s
          )
        );
        notify("Queued prompt");
      }
    } else {
      dispatchPrompt(activeSession.id, text, attach, ctxs);
    }
  };

  const handleComposerHistoryKey = (
    e: React.KeyboardEvent<HTMLTextAreaElement>
  ): boolean => {
    if (
      (e.key !== "ArrowUp" && e.key !== "ArrowDown") ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      e.nativeEvent.isComposing ||
      !activeSession
    ) {
      return false;
    }

    const el = e.currentTarget;
    const sid = activeSession.id;
    const state = composerHistoryRef.current.get(sid);
    const inHistory = Boolean(
      state &&
        draft === state.loadedText &&
        sameAttachmentList(attachments, state.loadedAttachments)
    );
    if (state && !inHistory) {
      composerHistoryRef.current.delete(sid);
    }

    const moveCaretToEnd = (len: number) => {
      window.requestAnimationFrame(() => {
        const node = composerRef.current;
        if (node && document.activeElement === node) {
          node.setSelectionRange(len, len);
        }
      });
    };

    if (e.key === "ArrowUp") {
      const history = buildComposerHistory(activeSession, sessionsRef.current);
      if (history.length === 0) return false;

      let targetIdx: number;
      let draftText: string;
      let draftAttachments: string[];

      if (!inHistory || !state) {
        const collapsed = el.selectionStart === el.selectionEnd;
        const onFirstLine = !el.value.slice(0, el.selectionStart).includes("\n");
        if (!collapsed || !onFirstLine) return false;
        draftText = draft;
        draftAttachments = [...attachments];
        targetIdx = history.length - 1;
      } else {
        draftText = state.draftText;
        draftAttachments = state.draftAttachments;
        targetIdx = Math.min(history.length - 1, Math.max(0, state.index - 1));
        if (targetIdx === state.index) {
          e.preventDefault();
          return true;
        }
      }

      const entry = history[targetIdx];
      e.preventDefault();
      composerHistoryRef.current.set(sid, {
        index: targetIdx,
        draftText,
        draftAttachments,
        loadedText: entry.text,
        loadedAttachments: [...entry.attachments],
      });
      setDraft(entry.text);
      setAttachments([...entry.attachments]);
      moveCaretToEnd(entry.text.length);
      return true;
    }

    // ArrowDown
    if (!inHistory || !state) return false;
    const history = buildComposerHistory(activeSession, sessionsRef.current);
    e.preventDefault();
    if (state.index < history.length - 1) {
      const targetIdx = state.index + 1;
      const entry = history[targetIdx];
      composerHistoryRef.current.set(sid, {
        index: targetIdx,
        draftText: state.draftText,
        draftAttachments: state.draftAttachments,
        loadedText: entry.text,
        loadedAttachments: [...entry.attachments],
      });
      setDraft(entry.text);
      setAttachments([...entry.attachments]);
      moveCaretToEnd(entry.text.length);
    } else {
      composerHistoryRef.current.delete(sid);
      setDraft(state.draftText);
      setAttachments([...state.draftAttachments]);
      moveCaretToEnd(state.draftText.length);
    }
    return true;
  };

  const updateActiveSession = (patch: Partial<AgentSession>) => {
    if (!activeSession) return;
    const clearingResume =
      patch.accountId !== undefined && patch.accountId !== activeSession.accountId;
    const effectivePatch = clearingResume
      ? {
          ...patch,
          providerSessionId: null,
          providerSessionIds: {
            ...(activeSession.providerSessionIds ?? {}),
            [activeSession.provider]: undefined,
          },
        }
      : patch;
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, ...effectivePatch } : s))
    );
    // Persist user's preferred model / effort / permission / account per provider
    if (
      patch.model !== undefined ||
      patch.effort !== undefined ||
      patch.permission !== undefined ||
      patch.accountId !== undefined
    ) {
      const pid = patch.provider ?? activeSession.provider;
      setProviderPrefs((prev) => ({
        ...prev,
        [pid]: {
          ...prev[pid],
          ...(patch.model !== undefined ? { model: patch.model } : {}),
          ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
          ...(patch.permission !== undefined ? { permission: patch.permission } : {}),
          ...(patch.accountId !== undefined ? { accountId: patch.accountId } : {}),
        },
      }));
    }
  };

  const switchProvider = (pid: ProviderId) => {
    if (!activeSession) return;
    const st = agents.find((a) => a.id === pid);
    const pref = providerPrefs[pid];
    const acc = pref?.accountId ?? cfg.accounts.find((a) => a.provider === pid)?.id ?? null;
    const nextModel =
      pref?.model && (!st || st.models.includes(pref.model) || pref.model === "default")
        ? pref.model
        : (st?.models[0] ?? "default");
    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? {
              ...s,
              provider: pid,
              providerSessionId: s.providerSessionIds?.[pid] ?? null,
              model: nextModel,
              effort: pref?.effort ?? s.effort,
              permission: pref?.permission ?? s.permission,
              accountId: acc,
            }
          : s
      )
    );
  };

  const activeAgentMeta = activeSession ? agents.find((a) => a.id === activeSession.provider) : null;
  const activeAccount = activeSession
    ? cfg.accounts.find((a) => a.id === activeSession.accountId) ?? null
    : null;
  const providerAccounts = activeSession
    ? cfg.accounts.filter((a) => a.provider === activeSession.provider)
    : [];

  const filteredSessions = useMemo(() => {
    const q = sessionQuery.trim().toLowerCase();
    const started = sessions.filter((s) => s.messages.length > 0);
    const base = showArchived ? started : started.filter((s) => !s.archived);
    const list = q
      ? base.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            folderLabel(s.cwd).toLowerCase().includes(q) ||
            getProviderMeta(s.provider).label.toLowerCase().includes(q)
        )
      : base;
    return [...list].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  }, [sessions, sessionQuery, showArchived]);

  const statusBuckets = useMemo(() => {
    const attention = filteredSessions.filter(
      (s) => s.status === "running" || s.status === "error" || s.queue.length > 0
    );
    const attentionIds = new Set(attention.map((s) => s.id));
    const pinned = filteredSessions.filter((s) => s.pinned && !attentionIds.has(s.id));
    const pinnedIds = new Set(pinned.map((s) => s.id));
    const recent = filteredSessions.filter((s) => !attentionIds.has(s.id) && !pinnedIds.has(s.id));
    return [
      { key: "attention", label: "Needs attention", items: attention },
      { key: "pinned", label: "Pinned", items: pinned },
      { key: "recent", label: "Recent", items: recent },
    ].filter((b) => b.items.length > 0);
  }, [filteredSessions]);

  const groupedSessions = useMemo(() => {
    const map = new Map<string, AgentSession[]>();
    for (const s of filteredSessions) {
      const list = map.get(s.cwd) ?? [];
      list.push(s);
      map.set(s.cwd, list);
    }
    const groups = Array.from(map.entries()).map(
      ([cwd, list]) =>
        [
          cwd,
          [...list].sort((a, b) => {
            if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
            return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt);
          }),
        ] as [string, AgentSession[]]
    );
    return groups.sort(([, a], [, b]) => {
      const latestA = a.reduce((m, s) => Math.max(m, s.updatedAt ?? s.createdAt), 0);
      const latestB = b.reduce((m, s) => Math.max(m, s.updatedAt ?? s.createdAt), 0);
      return latestB - latestA;
    });
  }, [filteredSessions]);

  const allThoughts = useMemo(
    () => (activeSession?.messages ?? []).flatMap((m) => m.thoughts ?? []),
    [activeSession?.messages]
  );
  const allTools = useMemo(
    () => (activeSession?.messages ?? []).flatMap((m) => m.tools ?? []),
    [activeSession?.messages]
  );

  const totalTokens = activeSession
    ? activeSession.inputTokens + activeSession.outputTokens
    : 0;

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        const types = Array.from(e.dataTransfer?.types ?? []);
        if (types.includes("Files") || types.includes("application/x-handoff-file")) {
          e.preventDefault();
          if (types.includes("Files") && !draggingFiles) setDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingFiles(false);
      }}
      onDrop={handleDropFiles}
    >
      {draggingFiles && (
        <div className="pointer-events-none fixed inset-0 z-[95] flex items-center justify-center bg-zinc-950/80 backdrop-blur-sm">
          <div className="rounded-2xl border-2 border-dashed border-accent-500 bg-zinc-900/90 px-10 py-8 text-center shadow-2xl">
            <Paperclip size={26} className="mx-auto mb-2 text-accent-400" />
            <div className="text-sm font-semibold text-zinc-100">Drop files to attach</div>
            <div className="mt-1 text-[11px] text-zinc-400">
              Images, PDFs, code, JSON, CSV, Markdown, logs, and more
            </div>
          </div>
        </div>
      )}

      {/* Subtle backdrop when Sidebar floats as an overlay drawer */}
      {sidebarOpen && layoutBudget.sidebarOverlay && (
        <div
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-[55] bg-black/50 backdrop-blur-[1px]"
        />
      )}

      {/* Subtle backdrop when Files panel floats as an overlay drawer */}
      {inspectorOpen && layoutBudget.inspectorOverlay && (
        <div
          aria-hidden="true"
          onClick={() => setInspectorOpen(false)}
          className="fixed inset-0 z-[55] bg-black/45 backdrop-blur-[1px]"
        />
      )}

      {/* Global Top Bar: [Hamburger + Panel Toggles] | [Tabs +] | [Global Actions] */}
      <div className="relative z-40 flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950 px-2 select-none">
        {/* Left: Hamburger Menu + Toggle Files + Toggle Chats */}
        <div className="flex shrink-0 items-center gap-0.5">
          <AppMenu
            groups={[
              {
                label: "File",
                items: [
                  {
                    label: "New Session",
                    shortcut: "Ctrl+Shift+N",
                    onClick: () => spawnSession(activeSession?.provider ?? "agy"),
                  },
                  {
                    label: "Add Project…",
                    onClick: async () => {
                      const picked = await invoke<string | null>("pick_folder", {
                        title: "Add Project / Workspace Folder",
                      });
                      if (picked && !cfg.workspaces.includes(picked)) {
                        persistConfig({ ...cfg, workspaces: [picked, ...cfg.workspaces] });
                      }
                      if (picked) spawnSession(activeSession?.provider ?? "agy", picked);
                    },
                  },
                  {
                    label: "Settings",
                    shortcut: "Ctrl+,",
                    dividerBefore: true,
                    onClick: () => {
                      setSettingsInitialTab("general");
                      setOverlay("settings");
                    },
                  },
                ],
              },
              {
                label: "View",
                items: [
                  {
                    label: inspectorOpen ? "Hide Files Panel" : "Show Files Panel",
                    shortcut: "Ctrl+Shift+E",
                    onClick: () => setInspectorOpen((v) => !v),
                  },
                  {
                    label: sidebarOpen ? "Hide Chats Panel" : "Show Chats Panel",
                    shortcut: "Ctrl+Shift+B",
                    onClick: () => setSidebarOpen((v) => !v),
                  },
                  {
                    label: "Files & Diff",
                    shortcut: "Ctrl+Alt+P",
                    onClick: () => {
                      setInspectorTab("files");
                      setInspectorOpen(true);
                    },
                  },
                  {
                    label: terminalOpen ? "Hide Terminal" : "Toggle Terminal",
                    shortcut: "Ctrl+`",
                    onClick: () => setTerminalOpen((v) => !v),
                  },
                  {
                    label: "Toggle Dark / Light",
                    dividerBefore: true,
                    onClick: () => setTheme((t) => (t === "dark" ? "light" : "dark")),
                  },
                  {
                    label: "Reset Zoom",
                    shortcut: "Ctrl+0",
                    onClick: () => resetZoom(),
                  },
                ],
              },
              {
                label: "Go",
                items: [
                  {
                    label: "Command Palette",
                    shortcut: "Ctrl+K",
                    onClick: () => setPaletteOpen(true),
                  },
                  {
                    label: "Providers & Auth",
                    dividerBefore: true,
                    onClick: () => {
                      setSettingsInitialTab("providers");
                      setOverlay("settings");
                    },
                  },
                  {
                    label: "MCP & Skills",
                    onClick: () => {
                      setSettingsInitialTab("extensions");
                      setOverlay("settings");
                    },
                  },
                  {
                    label: "Usage & Quotas",
                    onClick: () => {
                      setSettingsInitialTab("usage");
                      setOverlay("settings");
                    },
                  },
                ],
              },
              {
                label: "Help",
                items: [
                  {
                    label: "Keyboard Shortcuts",
                    onClick: () => {
                      setSettingsInitialTab("shortcuts");
                      setOverlay("settings");
                    },
                  },
                  {
                    label: "About Handoff",
                    dividerBefore: true,
                    onClick: () => {
                      setSettingsInitialTab("about");
                      setOverlay("settings");
                    },
                  },
                ],
              },
            ]}
          />
          <button
            type="button"
            onClick={() => setInspectorOpen((v) => !v)}
            className={`rounded-md p-1.5 transition ${
              inspectorOpen
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
            }`}
            title={inspectorOpen ? "Collapse files panel (Ctrl+Shift+E)" : "Expand files panel (Ctrl+Shift+E)"}
            aria-label={inspectorOpen ? "Collapse files panel" : "Expand files panel"}
          >
            <FolderTree size={14} />
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className={`rounded-md p-1.5 transition ${
              sidebarOpen
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
            }`}
            title={sidebarOpen ? "Collapse chats panel (Ctrl+Shift+B)" : "Expand chats panel (Ctrl+Shift+B)"}
            aria-label={sidebarOpen ? "Collapse chats panel" : "Expand chats panel"}
          >
            <MessageSquare size={14} />
          </button>
        </div>

        {/* Center: Existing Session Tabs Bar */}
        <div className="mx-0.5 h-4 w-px shrink-0 bg-zinc-800" aria-hidden="true" />
        <div
          role="tablist"
          aria-label="Open sessions"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1"
        >
          {openTabIds.map((tid) => {
            const tabSession = sessions.find((s) => s.id === tid);
            if (!tabSession) return null;
            const isTabActive = tid === activeId;
            const folderName = folderLabel(tabSession.cwd);
            const initial = (folderName[0] || "C").toUpperCase();
            return (
              <div
                key={tid}
                data-tab-id={tid}
                role="tab"
                title={`${tabSession.title}\n${getProviderMeta(tabSession.provider).label} · ${folderName}`}
                draggable
                onDragStart={() => setDragTabId(tid)}
                onDragOver={(e) => {
                  if (dragTabId && dragTabId !== tid) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!dragTabId || dragTabId === tid) return;
                  setOpenTabIds((prev) => {
                    const next = prev.filter((id) => id !== dragTabId);
                    const idx = next.indexOf(tid);
                    if (idx >= 0) next.splice(idx, 0, dragTabId);
                    else next.push(dragTabId);
                    try {
                      localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
                    } catch {
                      /* ignore */
                    }
                    return next;
                  });
                  setDragTabId(null);
                }}
                onDragEnd={() => setDragTabId(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const z = getCurrentZoom() || 1;
                  const vw = window.innerWidth / z;
                  const vh = window.innerHeight / z;
                  setTabCtxMenu({
                    tid,
                    x: Math.min(e.clientX / z, vw - 190),
                    y: Math.min(e.clientY / z, vh - 170),
                  });
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    setOpenTabIds((prev) => {
                      const idx = prev.indexOf(tid);
                      const next = prev.filter((id) => id !== tid);
                      try {
                        localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
                      } catch {
                        /* ignore */
                      }
                      if (tid === activeId && next.length > 0) {
                        setActiveId(next[Math.min(idx, next.length - 1)]);
                      }
                      return next;
                    });
                  }
                }}
                aria-selected={isTabActive}
                onClick={() => {
                  setActiveId(tid);
                  setOverlay("none");
                }}
                className={`group/tab relative flex h-[26px] min-w-[96px] max-w-[184px] flex-1 cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] transition-colors ${
                  isTabActive
                    ? "bg-zinc-800/95 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                } ${dragTabId === tid ? "opacity-50" : ""}`}
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-zinc-800/90 text-[9px] font-semibold text-zinc-300 ring-1 ring-zinc-700/60">
                  {initial}
                </span>
                <span className="min-w-0 flex-1 truncate">{tabSession.title}</span>
                {tabSession.status === "running" && (
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[9.5px] text-accent-400">
                    <Loader2 size={9} className="animate-spin" />
                  </span>
                )}
                {tabSession.status === "error" && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpenTabIds((prev) => {
                      const idx = prev.indexOf(tid);
                      const next = prev.filter((id) => id !== tid);
                      try {
                        localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
                      } catch {
                        /* ignore */
                      }
                      if (tid === activeId && next.length > 0) {
                        setActiveId(next[Math.min(idx, next.length - 1)]);
                      }
                      return next;
                    });
                  }}
                  aria-label={`Close tab ${tabSession.title}`}
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-700 hover:text-zinc-100 ${
                    isTabActive ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100"
                  }`}
                >
                  <X size={10} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() => spawnSession(activeSession?.provider ?? "agy")}
            aria-label="New session tab"
            title="New tab (Ctrl+Shift+N)"
            className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <Plus size={13} />
          </button>
        </div>

        {/* Right: Global Actions / Navigation */}
        <div className="mx-0.5 h-4 w-px shrink-0 bg-zinc-800" aria-hidden="true" />
        <div className="flex shrink-0 items-center gap-0.5">
          <div ref={extMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setExtOpen((v) => !v)}
              className={`rounded-md p-1.5 transition ${
                extOpen
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
              }`}
              title="Extensions (MCP, Plugins, Skills)"
              aria-label="Extensions"
            >
              <Blocks size={14} />
            </button>
            {extOpen && (
              <div
                onMouseLeave={() => setExtSubmenu(null)}
                className="absolute right-0 top-full z-[90] mt-1.5 w-52 rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[11.5px] shadow-2xl"
              >
                <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                  Extensions
                </div>
                {(
                  [
                    { key: "mcp" as const, label: "MCP Servers", count: extCounts.mcp },
                    { key: "plugins" as const, label: "Plugins", count: extCounts.plugins },
                    { key: "skills" as const, label: "Skills", count: extCounts.skills },
                  ]
                ).map(({ key, label, count }) => (
                  <div
                    key={key}
                    className="relative"
                    onMouseEnter={() => setExtSubmenu(key)}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setExtOpen(false);
                        setExtSubmenu(null);
                        setSettingsInitialTab("extensions");
                        setOverlay("settings");
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-zinc-200 transition ${
                        extSubmenu === key ? "bg-zinc-800" : "hover:bg-zinc-800"
                      }`}
                    >
                      <span>{label}</span>
                      <span className="flex items-center gap-1 font-mono text-[10px] text-zinc-400">
                        {count} <ChevronRight size={10} />
                      </span>
                    </button>
                    {extSubmenu === key && (
                      <div className="absolute right-full top-0 z-[95] mr-1.5 max-h-[calc(100vh-100px)] w-60 max-w-[calc(100vw-80px)] overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-1.5 shadow-2xl">
                        {key === "mcp" &&
                          (extMcp.length > 0 ? (
                            extMcp.map((m) => (
                              <button
                                key={m.name}
                                type="button"
                                onClick={() => {
                                  setExtOpen(false);
                                  setExtSubmenu(null);
                                  setSettingsInitialTab("extensions");
                                  setOverlay("settings");
                                }}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 hover:bg-zinc-800"
                              >
                                <span className="truncate font-mono">{m.name}</span>
                              </button>
                            ))
                          ) : (
                            <div className="px-2.5 py-2 text-[11px] text-zinc-500">No MCP servers</div>
                          ))}
                        {key === "plugins" &&
                          (extPlugins.length > 0 ? (
                            extPlugins.map((p) => (
                              <button
                                key={p.name}
                                type="button"
                                onClick={() => {
                                  setExtOpen(false);
                                  setExtSubmenu(null);
                                  setSettingsInitialTab("extensions");
                                  setOverlay("settings");
                                }}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 hover:bg-zinc-800"
                              >
                                <span className="truncate font-mono">{p.name}</span>
                              </button>
                            ))
                          ) : (
                            <div className="px-2.5 py-2 text-[11px] text-zinc-500">No plugins</div>
                          ))}
                        {key === "skills" &&
                          (discoveredSkills.length > 0 ? (
                            discoveredSkills.map((sk) => (
                              <button
                                key={sk.name}
                                type="button"
                                onClick={() => {
                                  setDraft((prev) =>
                                    prev.trim() ? `${prev.trim()} /${sk.name} ` : `/${sk.name} `
                                  );
                                  setExtOpen(false);
                                  setExtSubmenu(null);
                                  composerRef.current?.focus();
                                }}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 hover:bg-zinc-800"
                              >
                                <span className="truncate font-mono">{sk.name}</span>
                              </button>
                            ))
                          ) : (
                            <div className="px-2.5 py-2 text-[11px] text-zinc-500">No skills</div>
                          ))}
                        <div className="my-1 border-t border-zinc-800" />
                        <button
                          type="button"
                          onClick={() => {
                            setExtOpen(false);
                            setExtSubmenu(null);
                            setSettingsInitialTab("extensions");
                            setOverlay("settings");
                          }}
                          className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-accent-400 hover:bg-zinc-800"
                        >
                          Manage all extensions…
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
            title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab("general");
              setOverlay((o) => (o === "settings" ? "none" : "settings"));
            }}
            className={`rounded-md p-1.5 transition ${
              overlay === "settings"
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
            }`}
            title="Settings (Ctrl+,)"
            aria-label="Settings"
          >
            <Settings size={14} />
          </button>
        </div>
      </div>

      {/* Main 3-Column Row: [Files Panel] | [Chats Panel] | [Active Chat Column] */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-row overflow-hidden">
      {/* Column 1: Files Panel (Explorer default | Changes) */}
      {inspectorOpen && activeSession && (
        <Inspector
          session={activeSession}
          inspectorTab={inspectorTab}
          onTabChange={setInspectorTab}
          changedFiles={changedFiles}
          toolEditedFiles={extractEditedFiles(
            activeSession.messages.flatMap((m) => m.tools ?? [])
          )}
          diffStat={diffStat}
          externalDiffFile={externalDiffFile}
          externalPreviewFile={externalPreviewFile}
          modeSignal={filesModeSignal}
          allThoughts={allThoughts}
          allTools={allTools}
          wrapDiffs={appPrefs.wrapDiffs}
          onIsolateWorktree={isolateInWorktree}
          onOpenFile={(path) => {
            openWorkspaceFile(path);
          }}
          onRefreshGit={() => refreshGitInfo(activeSession.cwd)}
          onRunInTerminal={runInTerminal}
          isOverlayDrawer={layoutBudget.inspectorOverlay}
          maxAllowedWidth={layoutBudget.maxInspectorW}
          onWidthChange={setInspectorPrefW}
          notify={notify}
        />
      )}

      {/* Column 2: Chats Panel (New button at top + session list) */}
      {sidebarOpen && (
        <Sidebar
          agents={agents}
          workspaces={cfg.workspaces}
          sessions={sessions}
          activeSession={activeSession}
          activeId={activeId}
          overlay={overlay}
          sessionQuery={sessionQuery}
          sidebarMode={sidebarMode}
          renamingId={renamingId}
          renameDraft={renameDraft}
          statusBuckets={statusBuckets}
          groupedSessions={groupedSessions}
          onQueryChange={setSessionQuery}
          onModeChange={setSidebarMode}
          onNewSession={spawnSession}
          onSelectSession={(id) => {
            setActiveId(id);
            setOverlay("none");
          }}
          onRenameStart={(id, curTitle) => {
            setRenamingId(id);
            setRenameDraft(curTitle);
          }}
          onRenameChange={setRenameDraft}
          onRenameCommit={(id, nextTitle) => {
            setSessions((prev) =>
              prev.map((s) =>
                s.id === id
                  ? {
                      ...s,
                      title: nextTitle,
                      titleSource:
                        nextTitle.trim() && nextTitle !== s.title
                          ? "manual"
                          : s.titleSource,
                    }
                  : s
              )
            );
            setRenamingId(null);
          }}
          onRenameCancel={() => setRenamingId(null)}
          onCollapseSidebar={() => setSidebarOpen(false)}
          onCloseSession={(id) => {
            const target = sessions.find((x) => x.id === id);
            if (target) closedStackRef.current.push(target);
            invoke("db_delete_session", { id }).catch(() => {});
            setSessions((prev) => {
              const next = prev.filter((x) => x.id !== id);
              if (activeId === id) setActiveId(next[0]?.id ?? null);
              return next;
            });
          }}
          onArchiveSession={(id) => {
            setSessions((prev) =>
              prev.map((x) => (x.id === id ? { ...x, archived: !x.archived } : x))
            );
            const target = sessions.find((x) => x.id === id);
            if (target && !target.archived) {
              setOpenTabIds((prev) => prev.filter((tid) => tid !== id));
            }
          }}
          showArchived={showArchived}
          onToggleShowArchived={() => setShowArchived((v) => !v)}
          onTogglePin={(id) => {
            setSessions((prev) =>
              prev.map((x) => (x.id === id ? { ...x, pinned: !x.pinned } : x))
            );
          }}
          onForkSession={(src) => forkSession(src)}
          onSelectWorkspace={(path) => {
            if (activeSession && activeSession.messages.length === 0) {
              updateActiveSession({ cwd: path });
              notify(`Workspace: ${folderLabel(path)}`);
            } else {
              spawnSession(activeSession?.provider ?? "agy", path);
              notify(`Started new session in ${folderLabel(path)}`);
            }
          }}
          onAddWorkspace={async () => {
            const picked = await invoke<string | null>("pick_folder", {
              title: "Add Project / Workspace Folder",
            });
            if (picked) {
              if (!cfg.workspaces.includes(picked)) {
                persistConfig({ ...cfg, workspaces: [picked, ...cfg.workspaces] });
              }
              spawnSession(activeSession?.provider ?? "agy", picked);
            }
          }}
          onReorderWorkspaces={(next) => {
            persistConfig({ ...cfg, workspaces: next });
          }}
          onRemoveWorkspace={(path) => {
            persistConfig({
              ...cfg,
              workspaces: cfg.workspaces.filter((w) => w !== path),
            });
          }}
          onIsolateWorktree={isolateInWorktree}
          isOverlayDrawer={layoutBudget.sidebarOverlay}
          maxAllowedWidth={layoutBudget.maxSidebarW}
          onWidthChange={setSidebarPrefW}
          onToggleOverlay={(view) => {
            if (view === "accounts") {
              setSettingsInitialTab("providers");
              setOverlay("settings");
            } else if (view === "extensions") {
              setSettingsInitialTab("extensions");
              setOverlay("settings");
            } else {
              setSettingsInitialTab("general");
              setOverlay((o) => (o === "settings" ? "none" : "settings"));
            }
          }}
        />
      )}

      {/* Column 3: Active Chat Header + Message Stream + Composer */}
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Chat Title Bar with per-chat action buttons */}
      <header className="relative z-30 flex h-[40px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950 px-3 select-none">
        {activeSession?.status === "running" && (
          <div className="ho-progress-track pointer-events-none absolute inset-x-0 bottom-0 h-[2px]" />
        )}
        <div className="flex min-w-0 items-center gap-2">
          {activeSession && (
            <>
              {headerRenaming ? (
                <input
                  autoFocus
                  value={headerRenameDraft}
                  onChange={(e) => setHeaderRenameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const trimmed = headerRenameDraft.trim();
                      updateActiveSession({
                        title: trimmed || activeSession.title,
                        titleSource:
                          trimmed && trimmed !== activeSession.title
                            ? "manual"
                            : activeSession.titleSource,
                      });
                      setHeaderRenaming(false);
                    } else if (e.key === "Escape") {
                      setHeaderRenaming(false);
                    }
                  }}
                  onBlur={() => {
                    const trimmed = headerRenameDraft.trim();
                    updateActiveSession({
                      title: trimmed || activeSession.title,
                      titleSource:
                        trimmed && trimmed !== activeSession.title
                          ? "manual"
                          : activeSession.titleSource,
                    });
                    setHeaderRenaming(false);
                  }}
                  className="w-full min-w-[120px] max-w-64 rounded-md border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-[12.5px] font-medium text-zinc-100"
                />
              ) : (
                <span
                  onDoubleClick={() => {
                    setHeaderRenameDraft(activeSession.title);
                    setHeaderRenaming(true);
                  }}
                  title="Double-click to rename"
                  className="cursor-text truncate text-[12.5px] font-medium text-zinc-200"
                >
                  {activeSession.title}
                </span>
              )}
              {activeSession.branch && (
                <span className="hidden items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-accent-300 @[560px]:inline-flex">
                  <GitBranch size={10} /> {activeSession.branch}
                </span>
              )}
            </>
          )}
        </div>

        {/* Per-Chat Action Buttons */}
        <div className="flex shrink-0 items-center gap-1">
          {changedFiles.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setInspectorTab("files");
                setFilesModeSignal({ id: Date.now(), mode: "changes" });
                setInspectorOpen(true);
              }}
              className="rounded-md bg-zinc-900 px-2 py-1 text-[11px] font-medium text-amber-300 ring-1 ring-zinc-800 transition hover:bg-zinc-800"
            >
              {changedFiles.length} changed
            </button>
          )}
          <button
            type="button"
            onClick={() => setTerminalOpen((v) => !v)}
            className={`rounded-md p-1.5 transition ${
              terminalOpen
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            }`}
            title={terminalOpen ? "Hide terminal (Ctrl+`)" : "Toggle terminal (Ctrl+`)"}
            aria-label="Toggle terminal"
          >
            <Terminal size={14} />
          </button>
          {activeSession && (
            <div ref={menuRef} className="relative">
              <button
                onClick={() => setMenuOpen((v) => !v)}
                className={`rounded-md p-1.5 transition ${
                  menuOpen
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
                }`}
                title="Session actions"
                aria-label="Session actions"
              >
                <MoreVertical size={14} />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-full z-[90] mt-1.5 max-h-[calc(100vh-80px)] w-52 overflow-y-auto rounded-xl border border-zinc-700/80 bg-zinc-900 p-1 text-[11.5px] shadow-2xl">
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      setRenamingId(activeSession.id);
                      setRenameDraft(activeSession.title);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Pencil size={12} className="text-zinc-400" /> Rename
                  </button>
                  <button
                    onClick={() => {
                      updateActiveSession({ pinned: !activeSession.pinned });
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Pin size={12} className="text-zinc-400" />{" "}
                    {activeSession.pinned ? "Unstar" : "Star"}
                    <kbd className="ml-auto rounded bg-zinc-800 px-1 py-0.5 font-mono text-[9.5px] text-zinc-400">
                      Ctrl+D
                    </kbd>
                  </button>
                  <button
                    onClick={() => forkSession(activeSession)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Split size={12} className="text-zinc-400" /> Fork session
                  </button>
                  <button
                    onClick={() => {
                      const recent = activeSession.messages
                        .slice(-6)
                        .map((m) => `### ${m.role === "user" ? "User" : "Assistant"}\n${m.text}`)
                        .join("\n\n");
                      const files =
                        changedFiles.length > 0
                          ? `\n\n## Modified files\n${changedFiles.join("\n")}`
                          : "";
                      const pack = `Continuing work from **${getProviderMeta(activeSession.provider).label}** on workspace \`${activeSession.cwd}\`.\n\n## Context Summary\n${recent}${files}\n\nPlease review the current state and continue cleanly.`;
                      setDraft(pack);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-accent-300 hover:bg-zinc-800"
                  >
                    <ArrowUp size={12} className="rotate-45 text-accent-400" /> Build Handoff pack
                  </button>
                  <button
                    onClick={() => {
                      const header = `# ${activeSession.title}\n\n- **Provider:** ${getProviderMeta(activeSession.provider).label}\n- **Model:** ${activeSession.model}\n- **Workspace:** \`${activeSession.cwd}\`\n- **Tokens:** ${totalTokens.toLocaleString()} (${formatUsd(estimateCostUsd(activeSession.model, activeSession.inputTokens, activeSession.outputTokens, activeSession.cachedTokens ?? 0))})\n\n---\n\n`;
                      const body = activeSession.messages
                        .map((m) => `## ${m.role === "user" ? "User" : "Assistant"}\n\n${m.text}\n`)
                        .join("\n");
                      copyText(header + body);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Download size={12} className="text-zinc-400" /> Export Markdown
                  </button>
                  <button
                    onClick={() => {
                      copyText(activeSession.cwd);
                      setMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Copy size={12} className="text-zinc-400" /> Copy path
                  </button>
                  <div className="my-1 border-t border-zinc-800" />
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      invoke("open_target", { target: activeSession.cwd, kind: "terminal" });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Terminal size={12} className="text-zinc-400" /> Open Terminal
                  </button>
                  <button
                    onClick={() => {
                      setMenuOpen(false);
                      closedStackRef.current.push(activeSession);
                      invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                      invoke("db_delete_session", { id: activeSession.id }).catch(() => {});
                      setSessions((prev) => {
                        const next = prev.filter((x) => x.id !== activeSession.id);
                        if (activeId === activeSession.id) setActiveId(next[0]?.id ?? null);
                        return next;
                      });
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-rose-400 hover:bg-zinc-800"
                  >
                    <Trash2 size={12} /> Close session
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Center Reading Column & Floating Pill Composer */}
        <main
          className={`relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950 ${
            !activeSession || activeSession.messages.length === 0 ? "justify-center" : ""
          }`}
        >
          {activeSession && activeSession.messages.length > 0 && (
            <PromptDotsNav
              title={activeSession.title}
              messages={activeSession.messages}
              activeIndex={activePromptIdx}
              onJump={(msgId, idx) => {
                setActivePromptIdx(idx);
                isNearBottomRef.current = false;
                const el = document.getElementById(`msg-${msgId}`);
                if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
            />
          )}
          {!isNearTop && activeSession && activeSession.messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                isNearBottomRef.current = false;
                if (chatScrollRef.current) {
                  chatScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
                }
              }}
              aria-label="Jump to top"
              title="Jump to top (Ctrl+Home)"
              className="absolute left-1/2 top-3 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900/95 text-zinc-200 shadow-lg transition hover:bg-zinc-800 hover:text-white"
            >
              <ArrowUp size={15} />
            </button>
          )}
          {findOpen && (
            <div className="absolute right-6 top-3 z-30 flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900/95 px-2.5 py-1.5 shadow-xl backdrop-blur-sm">
              <input
                autoFocus
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                placeholder="Find in chat…"
                className="w-44 bg-transparent text-[11.5px] text-zinc-100 outline-none placeholder:text-zinc-500"
              />
              {findQuery.trim() && activeSession && (
                <span className="font-mono text-[10px] text-zinc-400">
                  {
                    activeSession.messages.filter((m) =>
                      m.text.toLowerCase().includes(findQuery.trim().toLowerCase())
                    ).length
                  }{" "}
                  hits
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setFindOpen(false);
                  setFindQuery("");
                }}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X size={11} />
              </button>
            </div>
          )}
          <div
            ref={chatScrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
              const near = dist < 80;
              const nearTop = el.scrollTop < 120;
              isNearBottomRef.current = near;
              setIsNearBottom((prev) => (prev === near ? prev : near));
              setIsNearTop((prev) => (prev === nearTop ? prev : nearTop));
            }}
            className={
              !activeSession || activeSession.messages.length === 0
                ? "hidden"
                : "min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-8 sm:px-6"
            }
          >
            {!activeSession || activeSession.messages.length === 0 ? null : (
              <div
                className={`mx-auto w-full space-y-8 ${
                  appPrefs.conversationWidth === "narrow"
                    ? "max-w-[640px]"
                    : appPrefs.conversationWidth === "wide"
                      ? "max-w-[980px]"
                      : appPrefs.conversationWidth === "fill"
                        ? "max-w-none"
                        : "max-w-[780px]"
                }`}
              >
                {activeSession.messages.length > visibleMsgLimit && (
                  <div className="flex justify-center pb-2">
                    <button
                      type="button"
                      onClick={() => setVisibleMsgLimit((n) => n + 60)}
                      className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      Load earlier messages ({activeSession.messages.length - visibleMsgLimit} hidden)
                    </button>
                  </div>
                )}
                {activeSession.messages.slice(-visibleMsgLimit).map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} id={`msg-${m.id}`} className="group flex scroll-mt-6 flex-col items-end gap-1.5">
                      {(m.attachments?.length || m.contexts?.length) ? (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {m.contexts?.map((c) => (
                            <ContextChipBadge key={c.id} chip={c} compact />
                          ))}
                          {m.attachments?.map((a) => (
                            <AttachmentChip key={a} path={a} compact />
                          ))}
                        </div>
                      ) : null}
                      <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl bg-zinc-900 px-4 py-3 text-[13.5px] leading-[1.68] text-zinc-100 ring-1 ring-zinc-800/80 sm:max-w-[82%]">
                        {m.text}
                      </div>
                      <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            copyText(m.text);
                            if (m.attachments && m.attachments.length > 0) {
                              const bundle = {
                                text: m.text,
                                attachments: [...m.attachments],
                              };
                              promptClipBundleRef.current = bundle;
                              try {
                                localStorage.setItem("ho_clip_bundle_v1", JSON.stringify(bundle));
                              } catch {
                                /* ignore */
                              }
                            } else {
                              promptClipBundleRef.current = null;
                              try {
                                localStorage.removeItem("ho_clip_bundle_v1");
                              } catch {
                                /* ignore */
                              }
                            }
                            setCopiedUserMsgId(m.id);
                            window.setTimeout(
                              () => setCopiedUserMsgId((cur) => (cur === m.id ? null : cur)),
                              1400
                            );
                          }}
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                        >
                          {copiedUserMsgId === m.id ? (
                            <>
                              <Check size={10} className="text-emerald-400" />
                              <span className="text-emerald-400">
                                {m.attachments && m.attachments.length > 0
                                  ? "Copied + files"
                                  : "Copied"}
                              </span>
                            </>
                          ) : (
                            "Copy"
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(m.text);
                            if (m.attachments && m.attachments.length > 0) {
                              setAttachments(m.attachments);
                            }
                          }}
                          className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => dispatchPrompt(activeSession.id, m.text, m.attachments ?? [], m.contexts ?? [])}
                          className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-900 hover:text-accent-300"
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPresetDraftInit({
                              title: m.text.trim().slice(0, 32).replace(/\s+/g, " "),
                              text: m.text,
                            });
                            setPresetsModalTab("prompts");
                            setPresetsModalOpen(true);
                          }}
                          className="rounded px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                        >
                          Save preset
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="space-y-3.5 text-[13.5px] leading-[1.72] text-zinc-200">
                      {m.blocks && m.blocks.length > 0 ? (
                        <div className="space-y-2">
                          {groupMessageBlocks(m.blocks).map((b) =>
                            b.type === "thought" ? (
                              appPrefs.showThinking ? (
                                <details
                                  key={b.key}
                                  open={appPrefs.conversationSteps === "verbose" ? true : undefined}
                                  className="group text-[11.5px] text-zinc-500"
                                >
                                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 hover:text-zinc-300">
                                    <ChevronRight size={12} className="transition group-open:rotate-90" />
                                    <span>Thought</span>
                                    <span className="font-mono text-[10px] text-zinc-600">
                                      · {b.text.split("\n").length} lines
                                    </span>
                                  </summary>
                                  <pre className="mt-1.5 whitespace-pre-wrap border-l border-zinc-800 pl-3 font-mono text-[11px] leading-5 text-zinc-400">
                                    {b.text}
                                  </pre>
                                </details>
                              ) : null
                            ) : b.type === "tool_group" ? (
                              appPrefs.showTools ? (
                                <ActivityGroup
                                  key={b.key}
                                  tools={b.tools}
                                  defaultOpen={appPrefs.conversationSteps === "verbose"}
                                  onRunInTerminal={runInTerminal}
                                />
                              ) : null
                            ) : b.type === "tool_single" ? (
                              appPrefs.showTools ? (
                                <ToolCard
                                  key={b.key}
                                  name={b.tool.name}
                                  input={b.tool.input}
                                  output={b.tool.output}
                                  status={b.tool.status}
                                  exitCode={b.tool.exitCode}
                                  durationMs={b.tool.durationMs}
                                  diff={b.tool.diff}
                                  isSubagent={b.tool.isSubagent}
                                  subagentRole={b.tool.subagentRole}
                                  onRunInTerminal={runInTerminal}
                                />
                              ) : null
                            ) : !m.authError && !m.quotaError && !m.error && !m.cancelled ? (
                              <MarkdownView key={b.key} text={b.text} onOpenFile={openWorkspaceFile} />
                            ) : null
                          )}
                        </div>
                      ) : (
                        <>
                          {m.thoughts && m.thoughts.length > 0 && (
                            <details className="group text-[11.5px] text-zinc-500">
                              <summary className="inline-flex cursor-pointer list-none items-center gap-1 hover:text-zinc-300">
                                <ChevronRight size={12} className="transition group-open:rotate-90" />
                                <span>Thought ({m.thoughts.length})</span>
                              </summary>
                              <pre className="mt-1.5 whitespace-pre-wrap border-l border-zinc-800 pl-3 font-mono text-[11px] leading-5 text-zinc-400">
                                {m.thoughts.join("\n")}
                              </pre>
                            </details>
                          )}

                          {m.tools && m.tools.length > 0 && appPrefs.showTools && (
                            <ActivityGroup
                              tools={m.tools}
                              defaultOpen={appPrefs.conversationSteps === "verbose"}
                              onRunInTerminal={runInTerminal}
                            />
                          )}
                        </>
                      )}

                      {m.authError ? (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                          <div>
                            <div className="font-semibold">Authentication required</div>
                            <div className="mt-0.5 text-[11px] text-amber-200/80">{m.text}</div>
                          </div>
                          <button
                            onClick={() =>
                              invoke("launch_login", {
                                provider: activeSession.provider,
                                configDir: activeAccount?.config_dir || null,
                              })
                                .then(() =>
                                  notify(
                                    `Opened ${getProviderMeta(activeSession.provider).label} login terminal`
                                  )
                                )
                                .catch((e) => notify(String(e)))
                            }
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-amber-400"
                          >
                            <LogIn size={12} /> Sign in
                          </button>
                        </div>
                      ) : m.error && m.text.toLowerCase().includes("not found on path") ? (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/80 px-4 py-3 text-xs text-zinc-200">
                          <div>
                            <div className="font-semibold text-zinc-100">
                              {getProviderMeta(activeSession.provider).label} CLI isn’t set up yet
                            </div>
                            <div className="mt-0.5 text-[11px] text-zinc-400">
                              Install it in one click, locate an existing binary, or re-detect after setup.
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <button
                              onClick={() =>
                                invoke("install_agent", { provider: activeSession.provider })
                                  .then(() =>
                                    notify(
                                      `Installing ${getProviderMeta(activeSession.provider).label}… click Re-detect once complete.`
                                    )
                                  )
                                  .catch((e) => notify(String(e)))
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-accent-500"
                            >
                              <Download size={11} /> Install{" "}
                              {getProviderMeta(activeSession.provider).label}
                            </button>
                            <button
                              onClick={async () => {
                                const picked = await invoke<string | null>("pick_binary_file", {
                                  title: `Locate ${getProviderMeta(activeSession.provider).label} binary`,
                                });
                                if (picked) {
                                  persistConfig({
                                    ...cfg,
                                    binary_overrides: {
                                      ...cfg.binary_overrides,
                                      [activeSession.provider]: picked,
                                    },
                                  });
                                  notify("Saved binary path");
                                  window.setTimeout(redetect, 150);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                            >
                              <FolderSearch size={11} /> Locate…
                            </button>
                            <button
                              disabled={redetecting}
                              onClick={() => {
                                redetect();
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-60"
                            >
                              <RefreshCw size={11} className={redetecting ? "animate-spin" : ""} />{" "}
                              {redetecting ? "Detecting…" : "Re-detect"}
                            </button>
                          </div>
                          {lastDetectMsg && (
                            <div className="w-full border-t border-zinc-800/80 pt-2 font-mono text-[10.5px] text-zinc-400">
                              {lastDetectMsg}
                            </div>
                          )}
                        </div>
                      ) : m.quotaError ? (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
                          <div>
                            <div className="font-semibold">Rate limit / quota reached</div>
                            <div className="mt-0.5 text-[11px] text-amber-200/80">{m.text}</div>
                          </div>
                          <button
                            onClick={() => setManageModelsOpen(true)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-[11.5px] font-semibold text-zinc-950 hover:bg-amber-400"
                          >
                            Switch model
                          </button>
                        </div>
                      ) : m.cancelled ? (
                        <div className="space-y-1.5">
                          {m.text ? <MarkdownView text={m.text} onOpenFile={openWorkspaceFile} /> : null}
                          <div className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-400 ring-1 ring-zinc-800">
                            Stopped by user
                          </div>
                        </div>
                      ) : m.error ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 whitespace-pre-wrap">
                          {m.text}
                        </div>
                      ) : m.text ? (
                        m.blocks && m.blocks.length > 0 ? null : <MarkdownView text={m.text} onOpenFile={openWorkspaceFile} />
                      ) : activeSession.status === "running" ? (
                        <div className="inline-flex items-center gap-2 text-xs text-zinc-500">
                          <Loader2 size={12} className="animate-spin text-accent-400" />
                          Working…
                        </div>
                      ) : null}

                      {appPrefs.showTelemetry && (
                        <div className="pt-1.5">
                          <div className="group/tel relative inline-flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-zinc-800/80 bg-zinc-900/55 px-2.5 py-1 font-mono text-[10.5px] text-zinc-400">
                            {m.durationMs != null ? (
                              <span className="tabular-nums text-zinc-300">
                                {formatDurationMs(m.durationMs)}
                              </span>
                            ) : m.startedAt &&
                              activeSession.status === "running" &&
                              m.id === activeSession.messages[activeSession.messages.length - 1]?.id ? (
                              <span className="inline-flex items-center gap-1 tabular-nums text-accent-400">
                                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent-400" />
                                {formatDurationMs(tickNow - m.startedAt)}
                              </span>
                            ) : null}
                            {(m.inputTokens ?? 0) > 0 || (m.outputTokens ?? 0) > 0 ? (
                              <>
                                <span className="text-zinc-700">·</span>
                                <span className="tabular-nums text-zinc-300">
                                  {formatTokens((m.inputTokens ?? 0) + (m.outputTokens ?? 0))} tok
                                </span>
                              </>
                            ) : null}
                            {m.provider && (
                              <>
                                <span className="text-zinc-700">·</span>
                                <span className="text-zinc-400">{getProviderMeta(m.provider).label}</span>
                              </>
                            )}
                            {m.model && (
                              <>
                                <span className="text-zinc-700">·</span>
                                <span className="truncate text-zinc-500">{formatModelName(m.model)}</span>
                              </>
                            )}
                            {/* Clean structured hover popover */}
                            <div className="pointer-events-none invisible absolute bottom-full left-0 z-30 mb-1.5 w-56 rounded-xl border border-zinc-700/90 bg-zinc-900 p-2.5 text-[10.5px] opacity-0 shadow-xl transition group-hover/tel:visible group-hover/tel:opacity-100">
                              <div className="space-y-1">
                                {(m.inputTokens ?? 0) > 0 && (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Input</span>
                                    <span className="font-mono text-zinc-200">{(m.inputTokens ?? 0).toLocaleString()}</span>
                                  </div>
                                )}
                                {(m.outputTokens ?? 0) > 0 && (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Output</span>
                                    <span className="font-mono text-zinc-200">{(m.outputTokens ?? 0).toLocaleString()}</span>
                                  </div>
                                )}
                                {(m.cachedTokens ?? 0) > 0 && (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Cached</span>
                                    <span className="font-mono text-zinc-200">{(m.cachedTokens ?? 0).toLocaleString()}</span>
                                  </div>
                                )}
                                {(m.thinkingTokens ?? 0) > 0 && (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Thinking</span>
                                    <span className="font-mono text-zinc-200">{(m.thinkingTokens ?? 0).toLocaleString()}</span>
                                  </div>
                                )}
                                {m.effort && (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Effort</span>
                                    <span className="capitalize text-zinc-200">{m.effort}</span>
                                  </div>
                                )}
                                {m.tools?.length ? (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Tools</span>
                                    <span className="font-mono text-zinc-200">{m.tools.length}</span>
                                  </div>
                                ) : null}
                                {m.thoughts?.length ? (
                                  <div className="flex justify-between">
                                    <span className="text-zinc-500">Thoughts</span>
                                    <span className="font-mono text-zinc-200">{m.thoughts.length}</span>
                                  </div>
                                ) : null}
                                <div className="flex justify-between border-t border-zinc-800 pt-1">
                                  <span className="text-zinc-500">Time</span>
                                  <span className="font-mono text-zinc-300">
                                    {new Date(m.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                      {m.text && (
                        <div className="flex items-center gap-2 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              copyText(m.text);
                              setCopiedMsgId(m.id);
                              window.setTimeout(() => setCopiedMsgId((cur) => (cur === m.id ? null : cur)), 1400);
                            }}
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[10.5px] text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
                            aria-label="Copy response"
                          >
                            {copiedMsgId === m.id ? (
                              <>
                                <Check size={11} className="text-emerald-400" />
                                <span className="text-emerald-400">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={11} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                          <span className="font-mono text-[10px] text-zinc-600">
                            {new Date(m.ts).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                      )}
                    </div>
                  )
                )}
                <div ref={scrollEndRef} />
              </div>
            )}
          </div>
          {/* Floating Pill Composer */}
          {activeSession && (
            <div className="relative shrink-0 px-4 pb-4 pt-2 sm:px-6">
              {activeSession.messages.length === 0 && (
                <div className="mx-auto mb-5 flex items-center justify-center gap-3 select-none">
                  <img
                    src={logoUrl}
                    alt="Handoff"
                    className="h-9 w-9 rounded-xl border border-zinc-800/80 object-cover shadow-md"
                  />
                  <span className="text-[28px] font-semibold tracking-tight text-zinc-200">
                    Handoff
                  </span>
                </div>
              )}
              {!isNearBottom && activeSession.messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    isNearBottomRef.current = true;
                    setIsNearBottom(true);
                    if (chatScrollRef.current) {
                      chatScrollRef.current.scrollTo({
                        top: chatScrollRef.current.scrollHeight,
                        behavior: "smooth",
                      });
                    }
                  }}
                  aria-label="Jump to bottom"
                  title="Jump to bottom (Ctrl+End)"
                  className="absolute -top-10 left-1/2 z-20 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-200 shadow-lg transition hover:bg-zinc-800 hover:text-white"
                >
                  <ArrowDown size={15} />
                </button>
              )}
              <div
                className={`mx-auto w-full ${
                  appPrefs.conversationWidth === "narrow"
                    ? "max-w-[640px]"
                    : appPrefs.conversationWidth === "wide"
                      ? "max-w-[980px]"
                      : appPrefs.conversationWidth === "fill"
                        ? "max-w-none"
                        : "max-w-[780px]"
                }`}
              >
                <QueueBar
                  queue={activeSession.queue}
                  status={activeSession.status}
                  onResume={() => {
                    const head = activeSession.queue[0];
                    if (!head) return;
                    updateActiveSession({ queue: activeSession.queue.slice(1) });
                    dispatchPrompt(activeSession.id, head.text, head.attachments, head.contexts ?? []);
                  }}
                  onClearAll={() => updateActiveSession({ queue: [] })}
                  onMove={(fromIdx, toIdx) => {
                    const next = [...activeSession.queue];
                    [next[fromIdx], next[toIdx]] = [next[toIdx], next[fromIdx]];
                    updateActiveSession({ queue: next });
                  }}
                  onEdit={(q) => {
                    setDraft(q.text);
                    setAttachments(q.attachments);
                    if (q.contexts && q.contexts.length > 0) setContextChips(q.contexts);
                    updateActiveSession({
                      queue: activeSession.queue.filter((x) => x.id !== q.id),
                    });
                  }}
                  onSendNow={(q) => {
                    updateActiveSession({
                      queue: activeSession.queue.filter((x) => x.id !== q.id),
                    });
                    if (activeSession.status === "running") {
                      pendingSteerRef.current[activeSession.id] = {
                        text: q.text,
                        attachments: q.attachments,
                      };
                      invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                      notify("Steering to queued prompt…");
                    } else {
                      dispatchPrompt(activeSession.id, q.text, q.attachments, q.contexts ?? []);
                    }
                  }}
                  onRemove={(id) =>
                    updateActiveSession({
                      queue: activeSession.queue.filter((x) => x.id !== id),
                    })
                  }
                />

                {(() => {
                  const runningTasks: { id: string; name: string; input: string; isSubagent?: boolean; subagentRole?: string }[] = [];
                  if (activeSession.status === "running") {
                    for (let mi = activeSession.messages.length - 1; mi >= 0; mi--) {
                      const msg = activeSession.messages[mi];
                      if (msg.role !== "assistant") break;
                      const tools = msg.tools ?? [];
                      for (let ti = 0; ti < tools.length; ti++) {
                        const t = tools[ti];
                        if (t.status === "running") {
                          runningTasks.push({
                            id: t.id || `${mi}-${ti}`,
                            name: t.name,
                            input: t.input,
                            isSubagent: t.isSubagent,
                            subagentRole: t.subagentRole,
                          });
                        }
                      }
                      break;
                    }
                  }
                  if (runningTasks.length === 0) return null;
                  const firstTask = runningTasks[0];
                  const summarizeTask = (t: { name: string; input: string; subagentRole?: string }) => {
                    if (t.subagentRole) return t.subagentRole;
                    try {
                      const obj = JSON.parse(t.input);
                      for (const k of ["command", "CommandLine", "toolSummary", "description", "Path", "path", "file_path"]) {
                        if (typeof obj?.[k] === "string" && obj[k].trim()) return obj[k].trim();
                      }
                    } catch {
                      /* ignore */
                    }
                    return t.name;
                  };
                  const stopActive = () => {
                    invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                    notify("Stopping active tasks…");
                  };
                  return (
                    <div className="mb-2 overflow-hidden rounded-xl border border-accent-500/35 bg-zinc-900/90 text-[11.5px] shadow-lg">
                      {tasksExpanded && (
                        <div className="max-h-44 divide-y divide-zinc-800/60 overflow-y-auto border-b border-zinc-800/80 text-[11px]">
                          {runningTasks.map((t) => (
                            <div key={t.id} className="flex items-center gap-2 px-3 py-1.5">
                              <Loader2 size={11} className="shrink-0 animate-spin text-accent-400" />
                              <span className="shrink-0 font-mono text-[10.5px] font-medium text-zinc-200">
                                {t.isSubagent ? "Subagent" : t.name.split(/\s+/)[0]}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-zinc-400">
                                {summarizeTask(t)}
                              </span>
                              <button
                                type="button"
                                onClick={stopActive}
                                className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-rose-300 transition hover:bg-rose-500/20"
                                aria-label="Terminate running task"
                              >
                                Stop
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() => setTasksExpanded((v) => !v)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <Loader2 size={12} className="shrink-0 animate-spin text-accent-400" />
                          <span className="shrink-0 font-medium text-zinc-200">Running</span>
                          <span className="shrink-0 rounded bg-accent-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-accent-300">
                            {runningTasks.length}
                          </span>
                          <span className="min-w-0 truncate font-mono text-[10.5px] text-zinc-400">
                            · {summarizeTask(firstTask)}
                          </span>
                          <ChevronRight
                            size={12}
                            className={`shrink-0 text-zinc-500 transition-transform ${
                              tasksExpanded ? "-rotate-90" : "rotate-90"
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={stopActive}
                          className="shrink-0 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-300 transition hover:bg-rose-500/25"
                          aria-label="Terminate all running tasks"
                        >
                          Terminate
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {(() => {
                  let latestSteps: { title: string; status: string }[] | null = null;
                  let latestStepsKey = "";
                  for (let mi = activeSession.messages.length - 1; mi >= 0; mi--) {
                    const tools = activeSession.messages[mi].tools ?? [];
                    for (let ti = tools.length - 1; ti >= 0; ti--) {
                      const t = tools[ti];
                      if (!t.name.toLowerCase().includes("update_steps")) continue;
                      try {
                        const obj = JSON.parse(t.input);
                        const arr = Array.isArray(obj?.steps) ? obj.steps : null;
                        if (arr && arr.length > 0) {
                          const steps = arr
                            .filter((s: unknown) => typeof s === "object" && s !== null)
                            .map((s: Record<string, unknown>) => ({
                              title: String(s.title ?? s.content ?? "Step"),
                              status: String(s.status ?? "pending"),
                            }));
                          latestSteps = steps;
                          latestStepsKey = `${activeSession.id}::${mi}::${ti}::${steps.length}::${steps.filter((x: { status: string }) => x.status === "done").length}`;
                          break;
                        }
                      } catch {
                        /* ignore */
                      }
                    }
                    if (latestSteps) break;
                  }
                  if (!latestSteps || latestSteps.length === 0 || dismissedStepsKey === latestStepsKey) {
                    return null;
                  }
                  const doneCount = latestSteps.filter((s) => s.status === "done").length;
                  const pct = Math.round((doneCount / latestSteps.length) * 100);
                  const activeStep = latestSteps.find((s) => s.status === "in_progress");
                  return (
                    <div className="mb-2 overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/90 text-[11.5px] shadow-lg">
                      {stepsExpanded && (
                        <div className="max-h-52 space-y-1.5 overflow-y-auto border-b border-zinc-800/80 px-3 py-2.5 text-[11px]">
                          {latestSteps.map((st, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              {st.status === "done" ? (
                                <CheckCircle2 size={12} className="shrink-0 text-emerald-400" />
                              ) : st.status === "in_progress" ? (
                                <Loader2 size={12} className="shrink-0 animate-spin text-accent-400" />
                              ) : st.status === "failed" ? (
                                <XCircle size={12} className="shrink-0 text-rose-400" />
                              ) : (
                                <Circle size={12} className="shrink-0 text-zinc-600" />
                              )}
                              <span
                                className={`min-w-0 flex-1 truncate ${
                                  st.status === "done"
                                    ? "text-zinc-500 line-through"
                                    : st.status === "in_progress"
                                      ? "font-medium text-zinc-100"
                                      : "text-zinc-400"
                                }`}
                              >
                                {st.title}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="relative flex items-center justify-between gap-2 px-3 py-1.5">
                        <div
                          className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] bg-zinc-800/80"
                        >
                          <div
                            className="h-full bg-emerald-500/80 transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setStepsExpanded((v) => !v)}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        >
                          <ListChecks size={12} className="shrink-0 text-zinc-400" />
                          <span className="shrink-0 font-medium text-zinc-200">Steps</span>
                          <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-300">
                            {doneCount}/{latestSteps.length}
                          </span>
                          {activeStep && (
                            <span className="min-w-0 truncate text-[11px] text-zinc-400">
                              · {activeStep.title}
                            </span>
                          )}
                          <ChevronRight
                            size={12}
                            className={`shrink-0 text-zinc-500 transition-transform ${
                              stepsExpanded ? "-rotate-90" : "rotate-90"
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDismissedStepsKey(latestStepsKey);
                            setStepsExpanded(false);
                          }}
                          className="shrink-0 rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                          aria-label="Dismiss steps"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {(() => {
                  if (!appPrefs.showChangedFilesBar) return null;
                  const allTools = activeSession.messages.flatMap((m) => m.tools ?? []);
                  const toolEdited = extractEditedFiles(allTools);
                  const normCwd = activeSession.cwd.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
                  const toRel = (fp: string) => {
                    const n = fp.replace(/\\/g, "/").replace(/^\.\//, "");
                    return n.toLowerCase().startsWith(normCwd + "/") ? n.slice(normCwd.length + 1) : n;
                  };
                  const toolStatsMap = extractEditedFileStats(allTools, normCwd);
                  const statMap = new Map<
                    string,
                    { path: string; added: number; deleted: number; status: string; staged?: boolean; is_binary?: boolean }
                  >();
                  for (const st of fileNumStats) {
                    statMap.set(st.path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase(), st);
                  }
                  for (const st of sessionFileStats) {
                    statMap.set(st.path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase(), st);
                  }
                  const toolSet = new Set(toolEdited.map((t) => toRel(t).toLowerCase()));
                  // In git repos, only show files that are currently uncommitted (committed/pushed
                  // files clear out automatically). In non-git folders, keep session tool edits.
                  const isGitRepo = Boolean(activeSession.branch);
                  const sessionRels = Array.from(new Set(toolEdited.map(toRel))).filter(Boolean);
                  const merged = isGitRepo
                    ? sessionRels.filter((rel) => statMap.has(rel.toLowerCase()))
                    : sessionRels;
                  const key = `${activeSession.id}::${merged.join("|")}`;
                  if (merged.length === 0 || dismissedChangesKey === key) return null;

                  let conflictCount = 0;
                  let stagedCount = 0;
                  let sessionAdded = 0;
                  let sessionDeleted = 0;
                  for (const rel of merged) {
                    const relK = rel.toLowerCase();
                    const st = statMap.get(relK);
                    if (st) {
                      if (st.status === "U") conflictCount++;
                      if (st.staged) stagedCount++;
                      sessionAdded += st.added || 0;
                      sessionDeleted += st.deleted || 0;
                    } else {
                      const tSt = toolStatsMap.get(relK);
                      if (tSt) {
                        sessionAdded += tSt.added || 0;
                        sessionDeleted += tSt.deleted || 0;
                      }
                    }
                  }

                  return (
                    <div className="mb-2 overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/90 text-[11.5px] shadow-lg">
                      {changesExpanded && (
                        <div className="max-h-56 divide-y divide-zinc-800/50 overflow-y-auto border-b border-zinc-800/80">
                          {merged.map((relPath) => {
                            const relKey = relPath.toLowerCase();
                            const st = statMap.get(relKey);
                            const toolSt = !st ? toolStatsMap.get(relKey) : undefined;
                            const addedCount = st ? st.added : toolSt?.added;
                            const deletedCount = st ? st.deleted : toolSt?.deleted;
                            const hasCounts = addedCount !== undefined && deletedCount !== undefined && (addedCount > 0 || deletedCount > 0 || Boolean(st && !st.is_binary && (st.added > 0 || st.deleted > 0)));
                            const base = relPath.split("/").pop() || relPath;
                            const status = st?.is_binary ? "BIN" : st?.status || (toolSet.has(relKey) ? "E" : "M");
                            const statusCls =
                              status === "U"
                                ? "border-rose-500/60 text-rose-300 bg-rose-500/15"
                                : status === "A" || status === "E"
                                  ? "border-emerald-500/50 text-emerald-300 bg-emerald-500/10"
                                  : status === "D"
                                    ? "border-rose-500/50 text-rose-300 bg-rose-500/10"
                                    : status === "BIN"
                                      ? "border-zinc-600 text-zinc-300 bg-zinc-800"
                                      : "border-amber-500/50 text-amber-300 bg-amber-500/10";
                            const isConfirming = discardFileTarget === relPath;
                            const fromTurn = toolSet.has(relKey);
                            return (
                              <div
                                key={relPath}
                                className="group flex w-full items-center gap-2 px-3 py-1.5 transition hover:bg-zinc-800/50"
                              >
                                <span
                                  className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border font-sans text-[10.5px] font-semibold leading-none ${statusCls}`}
                                >
                                  {status}
                                </span>
                                <span className="flex w-[72px] shrink-0 items-center gap-1.5 font-mono text-[10.5px] tabular-nums">
                                  {hasCounts ? (
                                    <>
                                      <span className="text-emerald-400">+{addedCount}</span>
                                      <span className="text-rose-400">-{deletedCount}</span>
                                    </>
                                  ) : (
                                    <span className="text-zinc-500">{st?.is_binary ? "binary" : "edited"}</span>
                                  )}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openWorkspaceDiff(relPath)}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                  title={`Review diff for ${relPath}`}
                                >
                                  <span className="shrink-0 font-medium text-zinc-100 hover:underline">
                                    {base}
                                  </span>
                                  <span className="min-w-0 truncate font-mono text-[10.5px] text-zinc-500">
                                    {relPath}
                                  </span>
                                  {fromTurn && (
                                    <span className="shrink-0 rounded bg-accent-500/15 px-1 py-0.5 text-[9px] font-medium text-accent-300">
                                      agent
                                    </span>
                                  )}
                                  {st?.staged && (
                                    <span className="shrink-0 rounded bg-sky-500/15 px-1 py-0.5 text-[9px] font-medium text-sky-300">
                                      staged
                                    </span>
                                  )}
                                </button>
                                <div className="flex shrink-0 items-center gap-1">
                                  {isConfirming ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => setDiscardFileTarget(null)}
                                        className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setDiscardFileTarget(null);
                                          invoke("git_discard_file", { cwd: activeSession.cwd, filePath: relPath })
                                            .then(() => {
                                              refreshGitInfo(activeSession.cwd, inspectorOpen);
                                              notify(
                                                st?.status === "A"
                                                  ? `Moved ${base} to Recycle Bin`
                                                  : `Discarded ${base}`
                                              );
                                            })
                                            .catch((e) => notify(String(e)));
                                        }}
                                        className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-rose-500"
                                      >
                                        Confirm
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          openWorkspaceFile(relPath);
                                        }}
                                        className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                        title="Open file in Files panel"
                                      >
                                        Open
                                      </button>
                                      {st?.staged ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            invoke("git_unstage_file", { cwd: activeSession.cwd, filePath: relPath })
                                              .then(() => refreshGitInfo(activeSession.cwd, inspectorOpen))
                                              .catch((e) => notify(String(e)))
                                          }
                                          className="rounded px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-zinc-800"
                                          title="Unstage file"
                                        >
                                          Unstage
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            invoke("git_stage_file", { cwd: activeSession.cwd, filePath: relPath })
                                              .then(() => refreshGitInfo(activeSession.cwd, inspectorOpen))
                                              .catch((e) => notify(String(e)))
                                          }
                                          className="rounded px-1.5 py-0.5 text-[10px] text-emerald-300 hover:bg-zinc-800"
                                          title="Accept / stage file"
                                        >
                                          Accept
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setDiscardFileTarget(relPath)}
                                        className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-rose-300"
                                        title="Discard changes (Recycle Bin for untracked)"
                                      >
                                        Discard
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex flex-nowrap items-center justify-between gap-2 overflow-x-auto px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() => setChangesExpanded((v) => !v)}
                          className="flex min-w-0 shrink items-center gap-1.5 whitespace-nowrap font-medium text-zinc-200 hover:text-white"
                        >
                          <span className="truncate">
                            {merged.length} File{merged.length === 1 ? "" : "s"} Changed
                          </span>
                          <ChevronRight
                            size={12}
                            className={`shrink-0 text-zinc-400 transition-transform ${changesExpanded ? "-rotate-90" : "rotate-90"}`}
                          />
                          {(sessionAdded > 0 || sessionDeleted > 0) && (
                            <span className="ml-1 shrink-0 font-mono text-[10.5px] tabular-nums">
                              <span className="text-emerald-400">+{sessionAdded}</span>{" "}
                              <span className="text-rose-400">-{sessionDeleted}</span>
                            </span>
                          )}
                          {stagedCount > 0 && (
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[9.5px] font-medium text-sky-300">
                              {stagedCount} staged
                            </span>
                          )}
                          {conflictCount > 0 && (
                            <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9.5px] font-semibold text-rose-300">
                              {conflictCount} conflict{conflictCount === 1 ? "" : "s"}
                            </span>
                          )}
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              if (merged[0]) openWorkspaceDiff(merged[0]);
                            }}
                            className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-200 hover:bg-zinc-800"
                          >
                            Review
                          </button>
                          {confirmDiscardAll ? (
                            <>
                              <button
                                type="button"
                                onClick={() => setConfirmDiscardAll(false)}
                                className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] text-zinc-400 hover:bg-zinc-800"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDiscardAll(false);
                                  Promise.all(
                                    merged.map((fp) =>
                                      invoke("git_discard_file", { cwd: activeSession.cwd, filePath: fp }).catch(() => null)
                                    )
                                  ).then(() => {
                                    refreshGitInfo(activeSession.cwd, inspectorOpen);
                                    setSessionGitTick((n) => n + 1);
                                    notify("Discarded session file changes");
                                  });
                                }}
                                className="whitespace-nowrap rounded-md bg-rose-600 px-1.5 py-0.5 text-[10.5px] font-semibold text-white hover:bg-rose-500"
                              >
                                Confirm
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDiscardAll(true)}
                              className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-400 hover:bg-zinc-800 hover:text-rose-300"
                            >
                              Discard All
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              Promise.all(
                                merged.map((fp) =>
                                  invoke("git_stage_file", { cwd: activeSession.cwd, filePath: fp }).catch(() => null)
                                )
                              ).then(() => {
                                refreshGitInfo(activeSession.cwd, inspectorOpen);
                                setSessionGitTick((n) => n + 1);
                                notify("Accepted session files");
                              });
                            }}
                            className="whitespace-nowrap rounded-md bg-zinc-100 px-2 py-0.5 text-[10.5px] font-semibold text-zinc-950 hover:opacity-90"
                          >
                            Accept All
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDismissedChangesKey(key);
                              setChangesExpanded(false);
                            }}
                            title="Hide this bar (does not discard or stage files)"
                            className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10.5px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
                          >
                            Hide
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div className="relative rounded-2xl border border-zinc-800 bg-zinc-900/90 shadow-2xl focus-within:border-zinc-600">
                  {activeSession.messages.length === 0 && (
                    <div className="flex items-center justify-between gap-2 rounded-t-2xl border-b border-zinc-800/70 bg-zinc-950/35 px-2.5 py-1.5">
                      <CustomSelect
                        ariaLabel="Workspace"
                        title={activeSession.cwd}
                        placement="down"
                        value={activeSession.cwd}
                        leadingIcon={<Folder size={12.5} className="shrink-0 text-zinc-400" />}
                        triggerClassName="rounded-lg px-2 py-1 text-[12px] text-zinc-200 hover:bg-zinc-800/80"
                        menuClassName="min-w-[260px]"
                        searchPlaceholder="Filter workspaces…"
                        onChange={(nextCwd) => {
                          if (nextCwd === activeSession.cwd) return;
                          updateActiveSession({ cwd: nextCwd });
                          notify(`Workspace: ${folderLabel(nextCwd)}`);
                        }}
                        footerAction={{
                          label: "Open folder…",
                          onClick: async () => {
                            const picked = await invoke<string | null>("pick_folder", {
                              title: "Select Workspace Folder",
                            });
                            if (!picked) return;
                            if (!cfg.workspaces.includes(picked)) {
                              persistConfig({ ...cfg, workspaces: [picked, ...cfg.workspaces] });
                            }
                            updateActiveSession({ cwd: picked });
                            notify(`Workspace: ${folderLabel(picked)}`);
                          },
                        }}
                        options={(() => {
                          const list = [...cfg.workspaces];
                          if (
                            activeSession.cwd &&
                            !list.some((w) => w.toLowerCase() === activeSession.cwd.toLowerCase())
                          ) {
                            list.unshift(activeSession.cwd);
                          }
                          return list.map((w) => ({
                            value: w,
                            label: folderLabel(w),
                            sub: w,
                          }));
                        })()}
                      />
                      <span
                        className="hidden truncate font-mono text-[11px] text-zinc-500 sm:inline"
                        title={activeSession.cwd}
                      >
                        {activeSession.cwd}
                      </span>
                    </div>
                  )}
                  <div className="px-3.5 py-2.5">
                  {pendingQuestion && pendingQuestion.session_id === activeSession.id && (
                    <AskQuestionCard
                      payload={pendingQuestion}
                      onAnswer={(ans) => {
                        const q = pendingQuestion;
                        setPendingQuestion(null);
                        if (q.request_id.startsWith("followup::")) {
                          dispatchPrompt(q.session_id, ans, []);
                        } else {
                          invoke("respond_question", {
                            requestId: q.request_id,
                            answer: ans,
                          }).catch(() => {});
                        }
                      }}
                      onDismiss={() => {
                        const q = pendingQuestion;
                        setPendingQuestion(null);
                        if (!q.request_id.startsWith("followup::")) {
                          invoke("respond_question", {
                            requestId: q.request_id,
                            answer: "",
                          }).catch(() => {});
                        }
                      }}
                    />
                  )}

                  {pendingPerm && pendingPerm.session_id === activeSession.id && (
                    <PermissionCard
                      request={pendingPerm}
                      onRespond={(requestId, optionId) => {
                        invoke("respond_permission", { requestId, optionId }).catch(() => {});
                        setPendingPerm(null);
                      }}
                    />
                  )}

                  {mentionMatch && (mentionMenuItems.length > 0 || mentionLoading) && (
                    <MentionMenu
                      items={mentionMenuItems}
                      activeIdx={mentionIdx}
                      loading={mentionLoading}
                      onHover={setMentionIdx}
                      onSelect={selectMentionItem}
                    />
                  )}

                  {!mentionMatch && slashMatch && slashMenuItems.length > 0 && (
                    <SlashMenu
                      items={slashMenuItems}
                      activeIdx={slashIdx}
                      onHover={setSlashIdx}
                      onSelect={selectSlashItem}
                    />
                  )}

                  {pastedUrlOffer && appPrefs.autoOfferUrlAttach !== false && (
                    <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/90 px-2.5 py-1.5 text-[11px]">
                      <span className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                        <Link2 size={11.5} className="shrink-0 text-accent-400" />
                        <span className="truncate">Attach page as Markdown: {pastedUrlOffer}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={urlFetching}
                          onClick={() => attachUrlContext(pastedUrlOffer)}
                          className="rounded-md bg-zinc-100 px-2 py-0.5 text-[10.5px] font-medium text-zinc-950 hover:opacity-90 disabled:opacity-50"
                        >
                          {urlFetching ? "Fetching…" : "Attach"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPastedUrlOffer(null)}
                          className="text-zinc-500 hover:text-zinc-200"
                          aria-label="Dismiss URL offer"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    </div>
                  )}

                  {(attachments.length > 0 || contextChips.length > 0) && (
                    <div className="mb-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
                      {contextChips.map((c) => (
                        <ContextChipBadge
                          key={c.id}
                          chip={c}
                          onRemove={() => setContextChips((p) => p.filter((x) => x.id !== c.id))}
                        />
                      ))}
                      {attachments.map((a) => (
                        <AttachmentChip
                          key={a}
                          path={a}
                          onRemove={() => setAttachments((p) => p.filter((x) => x !== a))}
                        />
                      ))}
                      {attachments.length + contextChips.length > 1 && (
                        <span className="shrink-0 pl-1 font-mono text-[10px] text-zinc-500">
                          {attachments.length + contextChips.length} attached
                        </span>
                      )}
                    </div>
                  )}

                  <textarea
                    ref={composerRef}
                    rows={1}
                    spellCheck={appPrefs.spellcheck}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onPaste={handleComposerPaste}
                    onKeyDown={(e) => {
                      if (mentionMatch && mentionMenuItems.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setMentionIdx((i) => (i + 1) % mentionMenuItems.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setMentionIdx((i) => (i - 1 + mentionMenuItems.length) % mentionMenuItems.length);
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          const pick = mentionMenuItems[mentionIdx] ?? mentionMenuItems[0];
                          if (pick) selectMentionItem(pick);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setMentionDismissed(true);
                          return;
                        }
                      }
                      if (!mentionMatch && slashMatch && slashMenuItems.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setSlashIdx((i) => (i + 1) % slashMenuItems.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setSlashIdx((i) => (i - 1 + slashMenuItems.length) % slashMenuItems.length);
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          const pick = slashMenuItems[slashIdx] ?? slashMenuItems[0];
                          if (pick) selectSlashItem(pick);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setSlashDismissed(true);
                          return;
                        }
                      }
                      if (handleComposerHistoryKey(e)) return;
                      const submit =
                        sendKey === "ctrl+enter"
                          ? e.key === "Enter" && (e.ctrlKey || e.metaKey)
                          : e.key === "Enter" && !e.shiftKey;
                      if (submit) {
                        e.preventDefault();
                        handleSendOrQueue();
                      }
                    }}
                    placeholder={`Ask ${getProviderMeta(activeSession.provider).label} anything…`}
                    className="max-h-[240px] min-h-[38px] w-full resize-none overflow-y-auto bg-transparent text-[13px] leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-500"
                  />

                  <div className="mt-2 flex flex-nowrap items-center justify-between gap-1.5 text-[11px]">
                    <div className="relative flex min-w-0 flex-1 items-center gap-0.5 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setPresetsPopoverOpen(false);
                          setAttachMenuOpen((v) => !v);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                        title="Attach files, diff, URL, or session context"
                        aria-label="Attach context"
                      >
                        <Plus size={14} />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          setPresetsPopoverOpen((v) => !v);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                        title="Prompt presets & templates (/)"
                        aria-label="Prompt presets"
                      >
                        <Sparkles size={13} />
                      </button>

                      {attachMenuOpen && (
                        <AttachContextPopover
                          onClose={() => setAttachMenuOpen(false)}
                          onPickFiles={async () => {
                            const files = await invoke<string[]>("pick_files");
                            if (files.length > 0) setAttachments((p) => [...p, ...files]);
                          }}
                          onInsertMention={() => {
                            setDraft((prev) => `${prev}${prev && !/\s$/.test(prev) ? " " : ""}@`);
                            window.setTimeout(() => composerRef.current?.focus(), 0);
                          }}
                          onAttachDiff={() => attachGitContext("diff")}
                          onAttachGitLog={() => attachGitContext("git")}
                          onAttachFolderTree={() => attachFolderTree()}
                          onAttachUrl={() => setUrlModalOpen(true)}
                          onOpenSessions={() => {
                            setDraft((prev) => `${prev}${prev && !/\s$/.test(prev) ? " " : ""}@session:`);
                            window.setTimeout(() => composerRef.current?.focus(), 0);
                          }}
                          onOpenPresets={() => {
                            setPresetDraftInit(null);
                            setPresetsModalTab("prompts");
                            setPresetsModalOpen(true);
                          }}
                          onOpenLinks={() => {
                            setPresetsModalTab("links");
                            setPresetsModalOpen(true);
                          }}
                        />
                      )}

                      {presetsPopoverOpen && (
                        <QuickPresetsPopover
                          prompts={prompts}
                          onSelect={applyPromptPreset}
                          onManage={() => {
                            setPresetDraftInit(null);
                            setPresetsModalTab("prompts");
                            setPresetsModalOpen(true);
                          }}
                          onClose={() => setPresetsPopoverOpen(false)}
                        />
                      )}

                      <CustomSelect
                        ariaLabel="Agent provider"
                        placement="up"
                        value={activeSession.provider}
                        onChange={(v) => switchProvider(v as ProviderId)}
                        options={(() => {
                          const allIds: ProviderId[] = [
                            "agy",
                            "claude",
                            "codex",
                            "opencode",
                            "gemini",
                            "aider",
                            "cursor",
                            "copilot",
                            "kiro",
                          ];
                          const subMap: Partial<Record<ProviderId, string>> = {
                            agy: "Google AI 5h/weekly quota",
                            gemini: "Request quota / API key",
                            claude: "Anthropic subscription / API",
                            codex: "ChatGPT / OpenAI CLI",
                            opencode: "Multi-provider router",
                          };
                          const ready = allIds
                            .filter((pid) => agents.find((a) => a.id === pid)?.installed)
                            .map((pid) => ({
                              value: pid,
                              label: PROVIDER_META[pid].label,
                              sub: subMap[pid],
                              badge: "Ready",
                              group: "Installed CLIs",
                            }));
                          const apis = byokProviders.map((bp) => ({
                            value: `byok:${bp.id}`,
                            label: bp.label,
                            sub: bp.default_model,
                            badge: "API",
                            group: "Direct APIs (BYOK)",
                          }));
                          const missing = allIds
                            .filter((pid) => !agents.find((a) => a.id === pid)?.installed)
                            .map((pid) => ({
                              value: pid,
                              label: PROVIDER_META[pid].label,
                              badge: "Missing",
                              group: "Not installed",
                            }));
                          return [...ready, ...apis, ...missing];
                        })()}
                      />

                      <CustomSelect
                        ariaLabel="Model"
                        placement="up"
                        value={activeSession.model}
                        onChange={(v) => updateActiveSession({ model: v })}
                        menuClassName="min-w-[270px]"
                        footerAction={{
                          label: "Manage models…",
                          onClick: () => setManageModelsOpen(true),
                        }}
                        options={(() => {
                          const list = activeAgentMeta?.models ?? ["default"];
                          const aid = activeSession.provider;
                          const aname = getProviderMeta(aid).label;
                          const opts = list
                            .filter((m) => {
                              const g = getModelGroup(aid, aname, m);
                              return (
                                !hiddenProviders.includes(`${aid}::${g}`) &&
                                !hiddenModels.includes(`${aid}::${m}`)
                              );
                            })
                            .map((m) => ({
                              value: m,
                              label: formatModelName(m),
                              sub: m.includes("/") ? m : undefined,
                              group: aid === "opencode" ? getModelGroup(aid, aname, m) : undefined,
                            }));
                          if (!opts.some((o) => o.value === activeSession.model)) {
                            opts.unshift({
                              value: activeSession.model,
                              label: formatModelName(activeSession.model),
                              sub: activeSession.model.includes("/")
                                ? activeSession.model
                                : undefined,
                              group: undefined,
                            });
                          }
                          return opts;
                        })()}
                      />

                      {(() => {
                        if (activeAgentMeta?.capabilities?.supports_effort === false) return null;
                        const map = activeAgentMeta?.model_efforts;
                        const rawSupported =
                          map && Object.prototype.hasOwnProperty.call(map, activeSession.model)
                            ? map[activeSession.model]
                            : ["low", "medium", "high", "xhigh", "max"];
                        if (!rawSupported || rawSupported.length === 0) return null;
                        const EFFORT_META: Record<
                          string,
                          { label: string; bars: number; color: string }
                        > = {
                          minimal: { label: "Minimal", bars: 1, color: "text-zinc-400" },
                          low: { label: "Low", bars: 1, color: "text-zinc-300" },
                          medium: { label: "Medium", bars: 2, color: "text-zinc-300" },
                          high: { label: "High", bars: 3, color: "text-accent-400" },
                          xhigh: { label: "Extra High", bars: 4, color: "text-amber-400" },
                          max: { label: "Max", bars: 5, color: "text-rose-400" },
                        };
                        const effectiveEffort = rawSupported.includes(activeSession.effort)
                          ? activeSession.effort
                          : rawSupported.includes("medium")
                            ? "medium"
                            : rawSupported[0];
                        return (
                          <div className="hidden items-center @[380px]:flex">
                            <CustomSelect
                              ariaLabel="Thinking effort"
                              placement="up"
                              iconOnly
                              value={effectiveEffort}
                              onChange={(v) =>
                                updateActiveSession({ effort: v as EffortLevel })
                              }
                              menuClassName="min-w-[160px]"
                              options={rawSupported.map((key) => {
                                const meta = EFFORT_META[key] ?? {
                                  label: key.charAt(0).toUpperCase() + key.slice(1),
                                  bars: 3,
                                  color: "text-zinc-300",
                                };
                                return {
                                  value: key,
                                  label: meta.label,
                                  icon: (
                                    <svg
                                      width="13"
                                      height="13"
                                      viewBox="0 0 14 14"
                                      fill="none"
                                      aria-hidden="true"
                                      className={meta.color}
                                    >
                                      {[1, 2, 3, 4, 5].map((n) => {
                                        const h = 2.5 + n * 1.9;
                                        const active = n <= meta.bars;
                                        return (
                                          <rect
                                            key={n}
                                            x={(n - 1) * 2.8 + 0.5}
                                            y={13 - h}
                                            width="1.9"
                                            height={h}
                                            rx="0.9"
                                            fill="currentColor"
                                            opacity={active ? 1 : 0.22}
                                          />
                                        );
                                      })}
                                    </svg>
                                  ),
                                };
                              })}
                            />
                          </div>
                        );
                      })()}

                      <div className="hidden items-center @[420px]:flex">
                        <CustomSelect
                          ariaLabel="Permission mode"
                          placement="up"
                          iconOnly
                          value={activeSession.permission}
                          onChange={(v) =>
                            updateActiveSession({ permission: v as PermissionMode })
                          }
                          menuClassName="min-w-[200px]"
                          options={[
                            {
                              value: "ask",
                              label:
                                activeAgentMeta?.capabilities?.live_permissions === false
                                  ? "Ask (Read-only)"
                                  : "Ask",
                              icon: <Shield size={13} className="text-zinc-300" />,
                              sub:
                                activeAgentMeta?.capabilities?.live_permissions === false
                                  ? "No live approval over stdin — pick Auto-Edit or Full Auto to write files"
                                  : "Confirm edits & commands",
                            },
                            {
                              value: "auto-edit",
                              label: "Auto-Edit",
                              icon: <ShieldCheck size={13} className="text-accent-400" />,
                              sub: "Edit files without asking",
                            },
                            {
                              value: "full-auto",
                              label: "Full Auto",
                              icon: <Zap size={13} className="text-amber-400" />,
                              sub: "Unrestricted execution",
                            },
                          ]}
                        />
                      </div>

                      {providerAccounts.length > 1 && (
                        <CustomSelect
                          ariaLabel="Account"
                          placement="up"
                          value={activeSession.accountId ?? ""}
                          onChange={(v) => updateActiveSession({ accountId: v })}
                          menuClassName="min-w-[190px]"
                          options={providerAccounts.map((acc) => ({
                            value: acc.id,
                            label: acc.label,
                            sub: acc.email_or_user || undefined,
                          }))}
                        />
                      )}
                    </div>

                    <div className="ml-auto flex shrink-0 items-center gap-2">
                      {appPrefs.showQuotaRing && (() => {
                        const isAgy = activeSession.provider === "agy";
                        const minQuota =
                          isAgy && agyQuota.length > 0
                            ? Math.min(...agyQuota.map((q) => q.remaining_pct))
                            : null;
                        const ctxCap = 512_000;
                        const usedPct = Math.min(100, Math.round((totalTokens / ctxCap) * 100));
                        const ringPct = minQuota !== null ? minQuota : usedPct;
                        const ringColor =
                          minQuota !== null
                            ? minQuota < 20
                              ? "#f43f5e"
                              : minQuota < 45
                                ? "#f59e0b"
                                : "var(--color-accent-400)"
                            : usedPct > 80
                              ? "#f43f5e"
                              : "#a3a3ad";
                        const r = 7;
                        const circ = 2 * Math.PI * r;
                        const offset = circ - (Math.max(4, ringPct) / 100) * circ;
                        return (
                          <div ref={quotaPopoverRef} className="relative">
                            <button
                              type="button"
                              onClick={() => setQuotaPopoverOpen((v) => !v)}
                              className="flex h-7 w-7 items-center justify-center rounded-full transition hover:bg-zinc-800"
                              aria-label="Context & quota usage"
                            >
                              <svg width="18" height="18" viewBox="0 0 20 20" className="-rotate-90">
                                <circle cx="10" cy="10" r={r} fill="none" stroke="rgb(255 255 255 / 0.14)" strokeWidth="2.2" />
                                <circle
                                  cx="10"
                                  cy="10"
                                  r={r}
                                  fill="none"
                                  stroke={ringColor}
                                  strokeWidth="2.2"
                                  strokeLinecap="round"
                                  strokeDasharray={circ}
                                  strokeDashoffset={offset}
                                />
                              </svg>
                            </button>
                            {quotaPopoverOpen && (
                              <div className="absolute bottom-full right-0 z-[95] mb-2 w-72 overflow-hidden rounded-xl border border-zinc-700/90 bg-zinc-900 p-3.5 text-[11px] shadow-2xl">
                                <div className="text-[11px] font-semibold text-zinc-400">
                                  Context Window
                                </div>
                                <div className="mt-1 flex items-baseline justify-between">
                                  <span className="font-semibold text-zinc-100">{usedPct}% used</span>
                                  <span className="font-mono text-[10.5px] text-zinc-400">
                                    {formatTokens(totalTokens)} tok ·{" "}
                                    {formatUsd(
                                      estimateCostUsd(
                                        activeSession.model,
                                        activeSession.inputTokens,
                                        activeSession.outputTokens,
                                        activeSession.cachedTokens ?? 0
                                      )
                                    )}
                                  </span>
                                </div>
                                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                                  <div
                                    className="h-full rounded-full bg-zinc-400"
                                    style={{ width: `${Math.max(2, usedPct)}%` }}
                                  />
                                </div>
                                <div className="mt-2.5 space-y-1 text-[10.5px] text-zinc-400">
                                  <div className="flex justify-between">
                                    <span>Input</span>
                                    <span className="font-mono text-zinc-200">
                                      {activeSession.inputTokens.toLocaleString()}
                                    </span>
                                  </div>
                                  <div className="flex justify-between">
                                    <span>Output</span>
                                    <span className="font-mono text-zinc-200">
                                      {activeSession.outputTokens.toLocaleString()}
                                    </span>
                                  </div>
                                  <div className="flex justify-between">
                                    <span>Cached</span>
                                    <span className="font-mono text-zinc-200">
                                      {(activeSession.cachedTokens ?? 0).toLocaleString()}
                                    </span>
                                  </div>
                                </div>

                                {isAgy && agyQuota.length > 0 && (
                                  <div className="mt-3 border-t border-zinc-800 pt-2.5">
                                    <div className="mb-2 text-[11px] font-semibold text-zinc-400">
                                      Usage · {getProviderMeta(activeSession.provider).label}
                                    </div>
                                    <div className="space-y-2">
                                      {agyQuota.map((q) => {
                                        const qr = 6.5;
                                        const qc = 2 * Math.PI * qr;
                                        const qo = qc - (Math.max(2, q.remaining_pct) / 100) * qc;
                                        const qCol =
                                          q.remaining_pct < 20
                                            ? "#f43f5e"
                                            : q.remaining_pct < 45
                                              ? "#f59e0b"
                                              : "#22c55e";
                                        return (
                                          <div key={q.label} className="flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                              <div className="truncate text-zinc-200">{q.label}</div>
                                              {q.resets_at && (
                                                <div className="text-[9.5px] text-zinc-500">
                                                  Resets {new Date(q.resets_at).toLocaleDateString()}
                                                </div>
                                              )}
                                            </div>
                                            <div className="flex shrink-0 items-center gap-1.5">
                                              <span className="font-mono text-[10.5px] text-zinc-300">
                                                {q.remaining_pct}% left
                                              </span>
                                              <svg width="16" height="16" viewBox="0 0 18 18" className="-rotate-90">
                                                <circle cx="9" cy="9" r={qr} fill="none" stroke="rgb(255 255 255 / 0.14)" strokeWidth="2" />
                                                <circle
                                                  cx="9"
                                                  cy="9"
                                                  r={qr}
                                                  fill="none"
                                                  stroke={qCol}
                                                  strokeWidth="2"
                                                  strokeLinecap="round"
                                                  strokeDasharray={qc}
                                                  strokeDashoffset={qo}
                                                />
                                              </svg>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })()}
                      {activeSession.status === "running" && (
                        <button
                          type="button"
                          onClick={() => {
                            invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-500/20 text-rose-300 transition hover:bg-rose-500/35"
                          title="Stop turn"
                          aria-label="Stop turn"
                        >
                          <Square size={10} fill="currentColor" />
                        </button>
                      )}
                      {(activeSession.status !== "running" || draft.trim().length > 0) && (
                        <button
                          type="button"
                          disabled={!draft.trim()}
                          onClick={handleSendOrQueue}
                          className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 transition hover:opacity-90 disabled:bg-zinc-800 disabled:text-zinc-500"
                          title={activeSession.status === "running" ? "Queue prompt" : "Send"}
                          aria-label={activeSession.status === "running" ? "Queue prompt" : "Send"}
                        >
                          <ArrowUp size={14} strokeWidth={2.5} />
                        </button>
                      )}
                    </div>
                  </div>
                  </div>
                </div>

                {activeSession.messages.length === 0 ? (
                  appPrefs.showPresetStarters !== false ? (
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                    {prompts
                      .filter((p) => p.pinned)
                      .slice(0, 4)
                      .map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => applyPromptPreset(p)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800/90 bg-zinc-900/70 px-3 py-1 text-[11px] text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
                        >
                          <Sparkles size={10.5} className="text-accent-400" />
                          <span>{p.title}</span>
                        </button>
                      ))}
                    <button
                      type="button"
                      onClick={() => {
                        setPresetDraftInit(null);
                        setPresetsModalTab("prompts");
                        setPresetsModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-full border border-dashed border-zinc-800 px-3 py-1 text-[11px] text-zinc-500 transition hover:border-zinc-600 hover:text-zinc-200"
                    >
                      <Plus size={10.5} />
                      <span>{prompts.some((p) => p.pinned) ? "Presets" : "Add prompt presets"}</span>
                    </button>
                  </div>
                  ) : null
                ) : null}
              </div>
            </div>
          )}
        </main>

      {/* Toggleable Embedded PTY Terminal Drawer (Ctrl+`) */}
      {terminalOpen && (
        <Suspense fallback={null}>
          <TerminalPanel
            cwd={activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects"}
            fontFamily={appPrefs.codeFont}
            terminalPrefs={{
              shellId: appPrefs.terminalShell,
              fontSize: appPrefs.terminalFontSize,
              cursorStyle: appPrefs.terminalCursorStyle,
              cursorBlink: appPrefs.terminalCursorBlink,
              scrollback: appPrefs.terminalScrollback,
              lineHeight: appPrefs.terminalLineHeight,
              copyOnSelect: appPrefs.terminalCopyOnSelect,
            }}
            pendingCommand={pendingTermCmd}
            onPendingConsumed={() => setPendingTermCmd(null)}
            onOpenFile={(path, line) => openWorkspaceFile(path, line)}
            maxAllowedHeight={layoutBudget.maxTerminalH}
            onClose={() => setTerminalOpen(false)}
          />
        </Suspense>
      )}
      </div> {/* Close Active Chat Column */}
      </div> {/* Close Main 3-Column Row */}

      {/* Unified Full-Height Settings Hub (all pages stay inside Settings shell) */}
      {overlay === "settings" && (
        <Suspense fallback={<div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/95 text-xs text-zinc-400">Loading settings…</div>}>
          <SettingsView
            cfg={cfg}
            onSaveConfig={persistConfig}
            theme={theme}
            onThemeChange={setTheme}
            accent={accent}
            onAccentChange={setAccent}
            zoom={zoom}
            sendKey={sendKey}
            onSendKeyChange={setSendKey}
            queueBehavior={queueBehavior}
            onQueueBehaviorChange={setQueueBehavior}
            sidebarMode={sidebarMode}
            onSidebarModeChange={setSidebarMode}
            prefs={appPrefs}
            onPrefsChange={setAppPrefs}
            onResetPrefs={() => setAppPrefs(DEFAULT_APP_PREFS)}
            sessions={sessions}
            agents={agents}
            agyQuota={agyQuota}
            onRefreshQuota={refreshAgyQuota}
            onRedetect={redetect}
            workspaceCwd={activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects"}
            onOpenFile={(path) => setEditingFile(path)}
            onOpenPresets={(t) => {
              setPresetDraftInit(null);
              setPresetsModalTab(t ?? "prompts");
              setPresetsModalOpen(true);
            }}
            onOpenSession={(sid) => {
              setActiveId(sid);
              setOverlay("none");
            }}
            promptsCount={prompts.length}
            savedLinksCount={savedLinks.length}
            onUsePrompt={(t) => {
              setDraft(t);
              setOverlay("none");
            }}
            initialTab={settingsInitialTab}
            onClearSessions={() => {
              invoke("db_clear_sessions").catch(() => {});
              lastSavedSessionsRef.current.clear();
              try {
                localStorage.removeItem(SESSIONS_KEY);
              } catch {
                /* ignore */
              }
              const fresh = makeSession(
                (cfg.default_provider as ProviderId) || "agy",
                cfg.workspaces[0] ?? "E:\\Projects",
                agents,
                cfg.accounts.find((a) => a.provider === cfg.default_provider)?.id ?? null,
                (cfg.default_effort as EffortLevel) || "medium",
                (cfg.default_permission as PermissionMode) || "ask"
              );
              setSessions([fresh]);
              setActiveId(fresh.id);
            }}
            onClose={() => setOverlay("none")}
            notify={notify}
          />
        </Suspense>
      )}

      {/* Slim Bottom StatusBar */}
      <footer className="flex h-[24px] shrink-0 items-center justify-between border-t border-zinc-800/80 bg-zinc-950 px-3 text-[10.5px] text-zinc-500 select-none">
        <div className="flex min-w-0 items-center gap-3">
          {activeSession && (
            <>
              <span className="flex items-center gap-1.5 text-zinc-300">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${getProviderMeta(activeSession.provider).dot}`}
                />
                {getProviderMeta(activeSession.provider).label}
              </span>
              <button
                type="button"
                onClick={() => {
                  copyText(activeSession.cwd);
                  setCopiedCwd(true);
                  window.setTimeout(() => setCopiedCwd(false), 1400);
                }}
                className="flex min-w-0 items-center gap-1 truncate font-mono hover:text-zinc-200"
                title={copiedCwd ? "Copied!" : "Copy workspace path"}
                aria-label="Copy workspace path"
              >
                <span className="truncate">{activeSession.cwd}</span>
                {copiedCwd ? (
                  <Check size={10} className="shrink-0 text-emerald-400" />
                ) : (
                  <Copy size={9} className="shrink-0" />
                )}
              </button>
              <button
                onClick={() => setTerminalOpen((v) => !v)}
                className={`hidden items-center gap-1 rounded px-1.5 py-0.5 sm:flex ${
                  terminalOpen ? "bg-zinc-800 text-accent-300" : "hover:text-zinc-200"
                }`}
                title="Toggle embedded terminal (Ctrl+`)"
              >
                <Terminal size={10} /> Terminal
              </button>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <div ref={usagePopoverRef} className="relative hidden md:inline-flex">
            {usagePopoverOpen && activeSession && (() => {
              const inp = activeSession.inputTokens || 0;
              const out = activeSession.outputTokens || 0;
              const cached = activeSession.cachedTokens ?? 0;
              const think = activeSession.thinkingTokens ?? 0;
              const sum = Math.max(1, inp + out + think);
              const uncachedIn = Math.max(0, inp - cached);
              const cacheHitPct = inp > 0 ? Math.min(100, Math.round((cached / inp) * 100)) : 0;
              const estUsd = formatUsd(estimateCostUsd(activeSession.model, inp, out, cached));
              const cap = 512_000;
              const capPct = Math.min(100, Math.round((totalTokens / cap) * 100));
              const sessionToolsCount = activeSession.messages.reduce(
                (acc, m) => acc + (m.tools?.length ?? 0),
                0
              );
              const rows = [
                { label: "Input (uncached)", value: uncachedIn, pct: Math.round((uncachedIn / sum) * 100), color: "bg-sky-400" },
                { label: "Cached input", value: cached, pct: Math.round((cached / sum) * 100), color: "bg-emerald-400" },
                { label: "Output", value: out, pct: Math.round((out / sum) * 100), color: "bg-indigo-400" },
                { label: "Thinking", value: think, pct: Math.round((think / sum) * 100), color: "bg-amber-400" },
              ];
              return (
                <div
                  role="dialog"
                  aria-label="Session usage breakdown"
                  className="absolute bottom-[calc(100%+6px)] right-0 z-50 w-[290px] space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/98 p-3.5 text-[11px] text-zinc-200 shadow-2xl backdrop-blur-md select-text"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-zinc-100">Session Usage</span>
                    <button
                      type="button"
                      onClick={() => {
                        setUsagePopoverOpen(false);
                        setSettingsInitialTab("usage");
                        setOverlay("settings");
                      }}
                      className="text-[10.5px] font-medium text-accent-400 hover:underline"
                    >
                      All Quotas →
                    </button>
                  </div>

                  <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-2.5">
                    <div className="flex items-baseline justify-between">
                      <span className="text-base font-semibold text-zinc-100">{capPct}%</span>
                      <span className="font-mono text-[10px] text-zinc-400">
                        {(totalTokens / 1000).toFixed(1)}k tok · Cache {cacheHitPct}%
                      </span>
                    </div>
                    <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                      {rows.map((r) =>
                        r.value > 0 ? (
                          <div
                            key={r.label}
                            className={`h-full ${r.color}`}
                            style={{ width: `${Math.max(2, r.pct)}%` }}
                          />
                        ) : null
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10px] text-zinc-400">
                      <span>Est. Session Cost</span>
                      <span className="font-mono font-semibold text-zinc-100">{estUsd}</span>
                    </div>
                  </div>

                  <div className="divide-y divide-zinc-800/60 overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-900/35">
                    {rows.map((r) => (
                      <div key={r.label} className="space-y-1 px-2.5 py-1.5">
                        <div className="flex items-center justify-between text-[10.5px]">
                          <span className="text-zinc-300">{r.label}</span>
                          <span className="font-mono text-zinc-200">
                            {r.value.toLocaleString()}{" "}
                            <span className="text-zinc-500">({r.pct}%)</span>
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800/80">
                          {r.value > 0 && (
                            <div
                              className={`h-full rounded-full ${r.color}`}
                              style={{ width: `${Math.max(2, r.pct)}%` }}
                            />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
                      <div className="text-zinc-500">Tool calls</div>
                      <div className="mt-0.5 font-mono font-semibold text-zinc-100">{sessionToolsCount}</div>
                    </div>
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
                      <div className="text-zinc-500">Messages</div>
                      <div className="mt-0.5 font-mono font-semibold text-zinc-100">{activeSession.messages.length}</div>
                    </div>
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
                      <div className="text-zinc-500">Last turn</div>
                      <div className="mt-0.5 font-mono font-semibold text-zinc-100">
                        {activeSession.lastDurationMs > 0 ? `${(activeSession.lastDurationMs / 1000).toFixed(1)}s` : "—"}
                      </div>
                    </div>
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/40 px-2.5 py-1.5">
                      <div className="text-zinc-500">CLI session</div>
                      <div className="mt-0.5 truncate font-mono font-semibold text-zinc-100">
                        {activeSession.providerSessionId ? `${activeSession.providerSessionId.slice(0, 8)}…` : "New"}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
            <button
              type="button"
              onClick={() => {
                if (!activeSession) {
                  setSettingsInitialTab("usage");
                  setOverlay("settings");
                  return;
                }
                setUsagePopoverOpen((v) => !v);
              }}
              aria-expanded={usagePopoverOpen}
              aria-haspopup="dialog"
              className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[10px] transition ${
                usagePopoverOpen
                  ? "bg-zinc-800 text-zinc-100"
                  : "bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              }`}
              title="Toggle session usage breakdown"
            >
              Usage & Quotas
            </button>
          </div>
          {(() => {
            const runCount = sessions.filter((s) => s.status === "running").length;
            if (runCount === 0) return null;
            return (
              <span className="flex items-center gap-1 rounded bg-accent-500/15 px-1.5 py-0.5 font-mono text-[10px] text-accent-300">
                <Loader2 size={10} className="animate-spin" /> {runCount} running
              </span>
            );
          })()}
          <button
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-zinc-900 hover:text-zinc-200"
          >
            {theme === "dark" ? <Moon size={10} /> : <Sun size={10} />}
          </button>
          <button
            onClick={() => resetZoom()}
            className="rounded px-1.5 py-0.5 font-mono hover:bg-zinc-900 hover:text-zinc-200"
            title="Reset zoom (Ctrl+0)"
          >
            {Math.round(zoom * 100)}%
          </button>
        </div>
      </footer>

      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            sessions={sessions}
            prompts={prompts}
            onUsePrompt={(p) => applyPromptPreset(p)}
            onSelectSession={(id) => {
              setActiveId(id);
              setOverlay("none");
            }}
            onAction={(action) => {
              if (action === "new-session") {
                spawnSession(activeSession?.provider ?? "claude");
              } else if (action === "presets") {
                setPresetDraftInit(null);
                setPresetsModalTab("prompts");
                setPresetsModalOpen(true);
              } else if (action === "links") {
                setPresetsModalTab("links");
                setPresetsModalOpen(true);
              } else if (action === "attach-diff") {
                attachGitContext("diff");
              } else if (action === "terminal") {
                setTerminalOpen((v) => !v);
              } else if (action === "extensions") {
                setSettingsInitialTab("extensions");
                setOverlay("settings");
              } else if (action === "accounts") {
                setSettingsInitialTab("providers");
                setOverlay("settings");
              } else if (action === "settings") {
                setSettingsInitialTab("general");
                setOverlay("settings");
              } else if (action === "worktree") {
                isolateInWorktree();
              }
            }}
            onClose={() => setPaletteOpen(false)}
          />
        </Suspense>
      )}

      {presetsModalOpen && (
        <Suspense fallback={null}>
          <PromptPresetsModal
            initialTab={presetsModalTab}
            initialPromptDraft={presetDraftInit}
            prompts={prompts}
            savedLinks={savedLinks}
            onRefreshPrompts={refreshPrompts}
            onRefreshLinks={refreshSavedLinks}
            onUsePrompt={applyPromptPreset}
            onAttachLink={attachSavedLink}
            onClose={() => {
              setPresetsModalOpen(false);
              setPresetDraftInit(null);
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {pendingVarFill && (
        <VariableFillModal
          preset={pendingVarFill.preset}
          customVars={pendingVarFill.customVars}
          autoVars={pendingVarFill.autoVars}
          onSubmit={(vals) => {
            const p = pendingVarFill.preset;
            setPendingVarFill(null);
            finalizePromptInsert(p, vals);
          }}
          onClose={() => setPendingVarFill(null)}
        />
      )}

      {urlModalOpen && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setUrlModalOpen(false);
          }}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (urlInput.trim()) attachUrlContext(urlInput.trim());
            }}
            className="w-full max-w-md space-y-3 rounded-2xl border border-zinc-800 bg-[#141416] p-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[13px] font-semibold text-zinc-100">
                <Link2 size={14} className="text-accent-400" />
                Attach Web / Doc URL
              </span>
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
                className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              >
                <X size={13} />
              </button>
            </div>
            <input
              autoFocus
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder="https://docs.example.com/guide"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[12px] text-zinc-100 outline-none focus:border-zinc-500"
            />
            <div className="flex items-center justify-between text-[10.5px] text-zinc-500">
              <span>Converted to clean Markdown (~16 KB cap)</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setUrlModalOpen(false);
                    setPresetsModalTab("links");
                    setPresetsModalOpen(true);
                  }}
                  className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                >
                  Saved Links
                </button>
                <button
                  type="submit"
                  disabled={urlFetching || !urlInput.trim()}
                  className="rounded-lg bg-zinc-100 px-3 py-1 text-[11px] font-medium text-zinc-950 hover:opacity-90 disabled:opacity-50"
                >
                  {urlFetching ? "Fetching…" : "Fetch & Attach"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {manageModelsOpen && (
        <Suspense fallback={null}>
          <ManageModelsModal
            agents={agents}
            hiddenModels={hiddenModels}
            hiddenProviders={hiddenProviders}
            onToggleModel={(k) =>
              setHiddenModels((prev) =>
                prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]
              )
            }
            onToggleProvider={(g) =>
              setHiddenProviders((prev) =>
                prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]
              )
            }
            onReset={() => {
              setHiddenModels([]);
              setHiddenProviders([]);
              notify("All models visible");
            }}
            onClose={() => setManageModelsOpen(false)}
          />
        </Suspense>
      )}

      {editingFile && (
        <Suspense fallback={null}>
          <FileEditorModal
            filePath={editingFile}
            cwd={activeSession?.cwd}
            onSaved={() => {
              if (activeSession) refreshGitInfo(activeSession.cwd);
            }}
            onClose={() => setEditingFile(null)}
            notify={notify}
          />
        </Suspense>
      )}

      {workspaceTabs.length > 0 && activeSession && (
        <Suspense fallback={null}>
          <WorkspaceViewer
            tabs={workspaceTabs}
            activeTabId={activeWorkspaceTabId}
            cwd={activeSession.cwd}
            wrapDiffs={appPrefs.wrapDiffs}
            onSelectTab={setActiveWorkspaceTabId}
            onCloseTab={(id) => {
              setWorkspaceTabs((prev) => {
                const next = prev.filter((t) => t.id !== id);
                if (activeWorkspaceTabId === id) {
                  setActiveWorkspaceTabId(next[next.length - 1]?.id ?? "");
                }
                return next;
              });
            }}
            onCloseAll={() => {
              setWorkspaceTabs([]);
              setActiveWorkspaceTabId("");
            }}
            onOpenFile={openWorkspaceFile}
            onRefreshGit={() => refreshGitInfo(activeSession.cwd, inspectorOpen)}
            onSendComments={(formatted) => {
              setDraft((prev) => (prev.trim() ? `${prev.trim()}\n\n${formatted}` : formatted));
            }}
            notify={notify}
          />
        </Suspense>
      )}

      {tabCtxMenu && (() => {
        const target = sessions.find((s) => s.id === tabCtxMenu.tid);
        if (!target) return null;
        return (
          <div
            ref={tabCtxMenuRef}
            style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
            className="fixed z-[120] w-48 rounded-xl border border-zinc-700 bg-zinc-900 p-1 text-[11.5px] shadow-2xl"
          >
            <button
              type="button"
              onClick={() => {
                const tid = tabCtxMenu.tid;
                setTabCtxMenu(null);
                setOpenTabIds((prev) => {
                  const idx = prev.indexOf(tid);
                  const next = prev.filter((id) => id !== tid);
                  try {
                    localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
                  } catch {
                    /* ignore */
                  }
                  if (tid === activeId && next.length > 0) {
                    setActiveId(next[Math.min(idx, next.length - 1)]);
                  }
                  return next;
                });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              Close tab
            </button>
            <button
              type="button"
              onClick={() => {
                const tid = tabCtxMenu.tid;
                setTabCtxMenu(null);
                setOpenTabIds([tid]);
                setActiveId(tid);
                try {
                  localStorage.setItem("ho_open_tabs_v1", JSON.stringify([tid]));
                } catch {
                  /* ignore */
                }
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              Close other tabs
            </button>
            <button
              type="button"
              onClick={() => {
                const tid = tabCtxMenu.tid;
                setTabCtxMenu(null);
                setOpenTabIds((prev) => {
                  const idx = prev.indexOf(tid);
                  const next = idx >= 0 ? prev.slice(0, idx + 1) : prev;
                  try {
                    localStorage.setItem("ho_open_tabs_v1", JSON.stringify(next));
                  } catch {
                    /* ignore */
                  }
                  if (activeId && !next.includes(activeId)) setActiveId(tid);
                  return next;
                });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              Close tabs to the right
            </button>
            <div className="my-1 border-t border-zinc-800" />
            <button
              type="button"
              onClick={() => {
                const tid = tabCtxMenu.tid;
                setTabCtxMenu(null);
                setSessions((prev) =>
                  prev.map((x) => (x.id === tid ? { ...x, pinned: !x.pinned } : x))
                );
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              {target.pinned ? "Unpin session" : "Pin session"}
            </button>
            <button
              type="button"
              onClick={() => {
                setTabCtxMenu(null);
                copyText(target.title);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
            >
              Copy title
            </button>
          </div>
        );
      })()}

      <GlobalContextMenu
        onNewSession={() => spawnSession(activeSession?.provider ?? "agy")}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenSettings={() => {
          setSettingsInitialTab("general");
          setOverlay("settings");
        }}
      />

      <TooltipHost />
    </div>
  );
}
