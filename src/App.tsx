import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  Bot,
  ChevronRight,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FolderSearch,
  GitBranch,
  Loader2,
  LogIn,
  Moon,
  MoreVertical,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  Split,
  Square,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { AccountsView } from "./components/AccountsView";
import { AttachmentChip } from "./components/AttachmentChip";
import { CommandPalette } from "./components/CommandPalette";
import { CustomSelect } from "./components/CustomSelect";
import { ExtensionsView } from "./components/ExtensionsView";
import { FileEditorModal } from "./components/FileEditorModal";
import { estimateCostUsd, formatUsd } from "./cost";
import { GuideView } from "./components/GuideView";
import { Inspector, type InspectorTab } from "./components/Inspector";
import {
  formatModelName,
  getModelGroup,
  ManageModelsModal,
} from "./components/ManageModelsModal";
import { MarkdownView } from "./components/MarkdownView";
import { SettingsView, type AppPreferences } from "./components/SettingsView";
import { getProviderMeta, PROVIDER_META, Sidebar } from "./components/Sidebar";
import { ToolCard } from "./components/ToolCard";
import { TooltipHost } from "./components/TooltipHost";
import { getCurrentZoom, resetZoom } from "./zoom";
import type {
  AgentSession,
  AgentStatus,
  AgentStreamEvent,
  EffortLevel,
  HandoffConfig,
  PermissionMode,
  ProviderId,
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

function extractEditedFiles(
  tools: { name: string; input: string }[] | undefined
): string[] {
  if (!tools || tools.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of tools) {
    const n = t.name.toLowerCase();
    if (
      !n.includes("write") &&
      !n.includes("edit") &&
      !n.includes("replace") &&
      !n.includes("patch") &&
      !n.includes("file_change")
    ) {
      continue;
    }
    try {
      const obj = JSON.parse(t.input);
      const raw =
        obj?.file_path ??
        obj?.path ??
        obj?.Path ??
        obj?.TargetFile ??
        obj?.input?.file_path ??
        obj?.input?.path;
      if (typeof raw === "string" && raw.trim() && !seen.has(raw.trim())) {
        seen.add(raw.trim());
        out.push(raw.trim());
      }
    } catch {
      /* ignore non-JSON input */
    }
  }
  return out;
}

const STARTER_PROMPTS = [
  "Summarize this repository’s structure and key entry points",
  "Review the current uncommitted git diff for bugs or regressions",
  "Find performance bottlenecks or unused dead code in this project",
  "Write a concise README section explaining how to build and run",
];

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
  const [overlay, setOverlay] = useState<OverlayView>("none");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("files");
  const [splitMode, setSplitMode] = useState(false);
  const [secondaryId, setSecondaryId] = useState<string | null>(null);
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const [attachMap, setAttachMap] = useState<Record<string, string[]>>({});
  const [agyQuota, setAgyQuota] = useState<
    { group: string; label: string; remaining_pct: number; resets_at: string }[]
  >([]);
  const draft = activeId ? (draftMap[activeId] ?? "") : "";
  const attachments = activeId ? (attachMap[activeId] ?? []) : [];
  const setDraft = useCallback(
    (val: string | ((prev: string) => string)) => {
      if (!activeId) return;
      setDraftMap((prev) => {
        const cur = prev[activeId] ?? "";
        const next = typeof val === "function" ? val(cur) : val;
        return { ...prev, [activeId]: next };
      });
    },
    [activeId]
  );
  const setAttachments = useCallback(
    (val: string[] | ((prev: string[]) => string[])) => {
      if (!activeId) return;
      setAttachMap((prev) => {
        const cur = prev[activeId] ?? [];
        const next = typeof val === "function" ? val(cur) : val;
        return { ...prev, [activeId]: next };
      });
    },
    [activeId]
  );
  const [changedFiles, setChangedFiles] = useState<string[]>([]);
  const [diffStat, setDiffStat] = useState("");
  const [numStat, setNumStat] = useState<{ added: number; deleted: number }>({ added: 0, deleted: 0 });
  const [cwdFiles, setCwdFiles] = useState<{ name: string; path: string; is_dir: boolean }[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number>(() => getCurrentZoom());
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
  const [secondaryDraft, setSecondaryDraft] = useState("");
  const [byokProviders, setByokProviders] = useState<
    { id: string; label: string; default_model: string }[]
  >([]);
  const [discoveredSkills, setDiscoveredSkills] = useState<{ name: string; description: string }[]>([]);
  const [slashMapBySession, setSlashMapBySession] = useState<Record<string, string[]>>({});
  const [pendingPerm, setPendingPerm] = useState<{
    session_id: string;
    request_id: string;
    description: string;
  } | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<{
    session_id: string;
    question: string;
    options: string[];
  } | null>(null);
  const [questionReply, setQuestionReply] = useState("");
  const [paneCount, setPaneCount] = useState<1 | 2 | 3 | 4>(1);
  const [extraDrafts, setExtraDrafts] = useState<Record<string, string>>({});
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
  const [draggingFiles, setDraggingFiles] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const closedStackRef = useRef<AgentSession[]>([]);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const sessionsRef = useRef<AgentSession[]>([]);
  sessionsRef.current = sessions;
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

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
    // Crash-safe periodic SQLite flush while streaming (every 2.5s)
    const saveId = window.setInterval(() => {
      for (const s of sessionsRef.current) {
        if (s.status === "running") {
          invoke("db_save_session", { session: s }).catch(() => {});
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
      // Persist to durable SQLite store (never hits 5 MB localStorage ceiling)
      for (const s of sessions.slice(0, 50)) {
        invoke("db_save_session", { session: s }).catch(() => {});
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

  // Frame-1 instant boot: hydrate config + saved sessions first, show window immediately, then detect CLIs off-thread
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const loadedCfg = await invoke<HandoffConfig>("load_config");
        if (cancelled) return;
        setCfg(loadedCfg);
        let saved: AgentSession[] = [];
        try {
          saved = await invoke<AgentSession[]>("db_list_sessions", { limit: 100 });
        } catch {
          saved = [];
        }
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
        }, 120);
      } catch (err) {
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

  const secondarySession = useMemo(() => {
    if (!splitMode) return null;
    if (secondaryId && secondaryId !== activeId) {
      const found = sessions.find((s) => s.id === secondaryId);
      if (found) return found;
    }
    return sessions.find((s) => s.id !== activeId) ?? null;
  }, [splitMode, secondaryId, activeId, sessions]);

  const handleComposerPaste = useCallback(
    async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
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
    [notify]
  );

  const handleDropFiles = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDraggingFiles(false);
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

  const refreshGitInfo = useCallback((cwd: string) => {
    invoke<string[]>("git_changed_files", { cwd })
      .then(setChangedFiles)
      .catch(() => setChangedFiles([]));
    invoke<string>("git_diff_summary", { cwd })
      .then(setDiffStat)
      .catch(() => setDiffStat(""));
    invoke<{ added: number; deleted: number }>("git_numstat", { cwd })
      .then((ns) => setNumStat(ns ?? { added: 0, deleted: 0 }))
      .catch(() => setNumStat({ added: 0, deleted: 0 }));
    invoke<{ name: string; path: string; is_dir: boolean }[]>("list_dir", { path: cwd })
      .then((list) => setCwdFiles(Array.isArray(list) ? list : []))
      .catch(() => setCwdFiles([]));
  }, []);

  useEffect(() => {
    if (!activeSession) return;
    refreshGitInfo(activeSession.cwd);
  }, [activeSession?.id, activeSession?.cwd, activeSession?.status, refreshGitInfo]);

  const dispatchPrompt = useCallback(
    async (sessionId: string, promptText: string, attachList: string[]) => {
      const target = sessionsRef.current.find((s) => s.id === sessionId);
      if (!target) return;
      const acc = cfg.accounts.find((a) => a.id === target.accountId);
      const userMsgId = `u-${Date.now()}`;
      const botMsgId = `a-${Date.now() + 1}`;
      const knownResumeId = target.providerSessionIds?.[target.provider] ?? null;
      const lastSeenCount = target.providerLastMsgCount?.[target.provider] ?? 0;
      const carryover = buildContextCarryover(
        target.provider,
        target.messages,
        Boolean(knownResumeId),
        lastSeenCount
      );
      const effectivePrompt = carryover ? `${carryover}${promptText}` : promptText;
      const nextSeenCount = target.messages.length + 2;

      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status: "running",
                updatedAt: Date.now(),
                title: smartTitle(s.title, promptText),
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
            prompt: promptText,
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

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<AgentStreamEvent>("handoff-event", (ev) => {
      const p = ev.payload;
      setSessions((prev) => {
        let nextPrompt: { sid: string; text: string; attachments: string[] } | null = null;
        const updated = prev.map((s) => {
          if (s.id !== p.session_id) return s;
          if (p.kind === "session" && p.provider_session_id) {
            return {
              ...s,
              providerSessionId: p.provider_session_id,
              providerSessionIds: {
                ...(s.providerSessionIds ?? {}),
                [s.provider]: p.provider_session_id,
              },
            };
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
            return s;
          }
          if (p.kind === "cancelled") {
            const steered = pendingSteerRef.current[s.id];
            if (steered) {
              delete pendingSteerRef.current[s.id];
              nextPrompt = { sid: s.id, text: steered.text, attachments: steered.attachments };
            }
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
                cancelled: true,
                durationMs:
                  p.duration_ms ??
                  last.durationMs ??
                  (last.startedAt ? Date.now() - last.startedAt : undefined),
              };
            }
            return {
              ...s,
              status: "idle" as const,
              messages: msgs,
              lastDurationMs: p.duration_ms ?? s.lastDurationMs,
            };
          }
          if (p.kind === "done") {
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            const hadError = Boolean(last?.error || last?.authError || last?.quotaError);
            const nextQueue = [...s.queue];
            // Pause queue automatically on error/auth/quota so remaining prompts aren't burned
            if (!hadError && nextQueue.length > 0) {
              const head = nextQueue.shift()!;
              nextPrompt = { sid: s.id, text: head.text, attachments: head.attachments };
            }
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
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
              if (typeof Notification !== "undefined" && Notification.permission === "granted") {
                try {
                  new Notification("Handoff", { body: msg });
                } catch {
                  /* ignore */
                }
              }
            }
            return {
              ...s,
              status: hadError ? ("error" as const) : ("idle" as const),
              messages: msgs,
              queue: nextQueue,
              lastDurationMs: p.duration_ms ?? s.lastDurationMs,
            };
          }
          if (p.kind === "usage") {
            const rawIn = p.input_tokens ?? 0;
            const rawOut = p.output_tokens ?? 0;
            const rawCached = p.cached_tokens ?? 0;
            const rawThink = p.thinking_tokens ?? 0;
            const isCum = Boolean(p.usage_is_cumulative);

            // Cumulative providers (e.g. Codex) report thread totals: compute per-turn delta for the message
            const msgIn = isCum ? Math.max(0, rawIn - s.inputTokens) : rawIn;
            const msgOut = isCum ? Math.max(0, rawOut - s.outputTokens) : rawOut;
            const msgCached = isCum
              ? Math.max(0, rawCached - (s.cachedTokens ?? 0))
              : rawCached;
            const msgThink = isCum
              ? Math.max(0, rawThink - (s.thinkingTokens ?? 0))
              : rawThink;

            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
                inputTokens: (last.inputTokens ?? 0) + msgIn,
                outputTokens: (last.outputTokens ?? 0) + msgOut,
                cachedTokens: (last.cachedTokens ?? 0) + msgCached,
                thinkingTokens: (last.thinkingTokens ?? 0) + msgThink,
              };
            }
            return {
              ...s,
              messages: msgs,
              inputTokens: isCum ? rawIn : s.inputTokens + rawIn,
              outputTokens: isCum ? rawOut : s.outputTokens + rawOut,
              cachedTokens: isCum ? rawCached : (s.cachedTokens ?? 0) + rawCached,
              thinkingTokens: isCum ? rawThink : (s.thinkingTokens ?? 0) + rawThink,
            };
          }
          const msgs = [...s.messages];
          const last = msgs[msgs.length - 1];
          if (!last || last.role !== "assistant") return s;
          if (p.kind === "text") {
            msgs[msgs.length - 1] = { ...last, text: last.text + p.content };
          } else if (p.kind === "thought") {
            msgs[msgs.length - 1] = {
              ...last,
              thoughts: [...(last.thoughts ?? []), p.content],
            };
          } else if (p.kind === "tool") {
            msgs[msgs.length - 1] = {
              ...last,
              tools: [...(last.tools ?? []), { name: p.tool_name || "tool", input: p.content }],
            };
          } else if (p.kind === "auth_error") {
            const clean = formatReadableError(p.content);
            if (clean && last.text.includes(clean)) return s;
            msgs[msgs.length - 1] = {
              ...last,
              text: last.text ? `${last.text}\n\n${clean}` : clean,
              error: true,
              authError: true,
            };
          } else if (p.kind === "quota_error") {
            const clean = formatReadableError(p.content);
            if (clean && last.text.includes(clean)) return s;
            msgs[msgs.length - 1] = {
              ...last,
              text: last.text ? `${last.text}\n\n${clean}` : clean,
              error: true,
              quotaError: true,
            };
          } else if (p.kind === "error") {
            const clean = formatReadableError(p.content);
            if (clean && last.text.includes(clean)) return s;
            msgs[msgs.length - 1] = {
              ...last,
              text: last.text ? `${last.text}\n${clean}` : clean,
              error: true,
            };
          }
          return { ...s, messages: msgs };
        });
        if (nextPrompt) {
          const np: { sid: string; text: string; attachments: string[] } = nextPrompt;
          window.setTimeout(() => dispatchRef.current(np.sid, np.text, np.attachments), 80);
        }
        return updated;
      });
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    invoke<{ id: string; label: string; default_model: string }[]>("load_byok_providers")
      .then((list) => setByokProviders(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [overlay]);

  useEffect(() => {
    invoke<{ skills?: { name: string; description: string }[] }>("scan_extensions", {
      workspaceCwd: activeSession?.cwd ?? cfg.workspaces[0] ?? null,
    })
      .then((snap) => {
        if (Array.isArray(snap?.skills)) {
          setDiscoveredSkills(snap.skills.map((sk) => ({ name: sk.name, description: sk.description })));
        }
      })
      .catch(() => {});
  }, [activeSession?.cwd, cfg.workspaces]);

  useEffect(() => {
    let unlistenPerm: (() => void) | null = null;
    let unlistenQ: (() => void) | null = null;
    listen<{ session_id: string; request_id: string; description: string }>(
      "handoff-permission",
      (ev) => {
        setPendingPerm(ev.payload);
      }
    ).then((fn) => {
      unlistenPerm = fn;
    });
    listen<{ session_id: string; question: string; options?: string[] }>(
      "handoff-question",
      (ev) => {
        setPendingQuestion({
          session_id: ev.payload.session_id,
          question: ev.payload.question,
          options: Array.isArray(ev.payload.options) ? ev.payload.options : [],
        });
        setQuestionReply("");
      }
    ).then((fn) => {
      unlistenQ = fn;
    });
    return () => {
      if (unlistenPerm) unlistenPerm();
      if (unlistenQ) unlistenQ();
    };
  }, []);

  useEffect(() => {
    if (isNearBottom) {
      scrollEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [
    activeSession?.messages.length,
    activeSession?.messages[activeSession.messages.length - 1]?.text,
    isNearBottom,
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
    const t = window.setTimeout(refreshAgyQuota, 800);
    return () => window.clearTimeout(t);
  }, [refreshAgyQuota]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOverlay("none");
        setMenuOpen(false);
        setRenamingId(null);
        setPaletteOpen(false);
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
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = parseInt(e.key, 10) - 1;
        if (sessions[idx]) {
          e.preventDefault();
          setActiveId(sessions[idx].id);
          setOverlay("none");
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        const cwd = activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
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
      } else if (e.ctrlKey && e.altKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (activeSession) {
          invoke("open_target", { target: activeSession.cwd, kind: "pushpull" }).catch((err) =>
            notify(String(err))
          );
        }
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
  }, [activeSession, cfg, agents, isolateInWorktree, notify]);

  const spawnSession = (provider: ProviderId, cwdOverride?: string) => {
    const cwd = cwdOverride ?? activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
    const pref = providerPrefs[provider];
    const st = agents.find((a) => a.id === provider);
    const acc =
      pref?.accountId ?? cfg.accounts.find((a) => a.provider === provider)?.id ?? null;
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

  const handleSendOrQueue = () => {
    const text = draft.trim();
    if (!text || !activeSession) return;
    const attach = [...attachments];
    setDraft("");
    setAttachments([]);
    if (activeSession.status === "running") {
      if (queueBehavior === "immediate") {
        pendingSteerRef.current[activeSession.id] = { text, attachments: attach };
        invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
        notify("Steering current turn…");
      } else {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === activeSession.id
              ? { ...s, queue: [...s.queue, { id: `q-${Date.now()}`, text, attachments: attach }] }
              : s
          )
        );
        notify("Queued prompt");
      }
    } else {
      dispatchPrompt(activeSession.id, text, attach);
    }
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
    const list = q
      ? sessions.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            folderLabel(s.cwd).toLowerCase().includes(q) ||
            getProviderMeta(s.provider).label.toLowerCase().includes(q)
        )
      : sessions;
    return [...list].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  }, [sessions, sessionQuery]);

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
    return Array.from(map.entries()).map(
      ([cwd, list]) =>
        [
          cwd,
          [...list].sort((a, b) => {
            if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
            return (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt);
          }),
        ] as [string, AgentSession[]]
    );
  }, [filteredSessions]);

  const allThoughts = useMemo(
    () => (activeSession?.messages ?? []).flatMap((m) => m.thoughts ?? []),
    [activeSession?.messages]
  );
  const allTools = useMemo(
    () => (activeSession?.messages ?? []).flatMap((m) => m.tools ?? []),
    [activeSession?.messages]
  );
  const onOpenChangedFile = useCallback(
    (path: string) => {
      if (changedFiles.length > 0) {
        setInspectorTab("files");
        setInspectorOpen(true);
      } else {
        setEditingFile(path);
      }
    },
    [changedFiles.length]
  );

  const totalTokens = activeSession
    ? activeSession.inputTokens + activeSession.outputTokens
    : 0;

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types ?? []).includes("Files")) {
          e.preventDefault();
          if (!draggingFiles) setDraggingFiles(true);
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
      {/* Calm Minimal TopBar */}
      <header className="relative z-30 flex h-[48px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-950 px-3 select-none">
        {activeSession?.status === "running" && (
          <div className="ho-progress-track pointer-events-none absolute inset-x-0 bottom-0 h-[2px]" />
        )}
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={() => setSidebarOpen((v) => !v)}
            className="rounded-md p-1.5 text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            title="Toggle sidebar"
          >
            <PanelLeft size={14} />
          </button>
          <button
            type="button"
            onClick={() => setOverlay("none")}
            className="text-[13px] font-semibold tracking-tight text-zinc-100 transition hover:text-accent-400"
          >
            Handoff
          </button>
          {activeSession && (
            <>
              <span className="text-zinc-700">/</span>
              <span className="truncate text-[12.5px] font-medium text-zinc-400">
                {activeSession.title}
              </span>
              {activeSession.branch && (
                <span className="hidden items-center gap-1 rounded-full bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-accent-300 md:inline-flex">
                  <GitBranch size={10} /> {activeSession.branch}
                </span>
              )}
              {activeSession.providerSessionId && (
                <span
                  className="hidden rounded-full bg-zinc-900/80 px-2 py-0.5 font-mono text-[9.5px] text-zinc-500 ring-1 ring-zinc-800 lg:inline-flex"
                  title={`Multi-turn resume active (${activeSession.providerSessionId})`}
                >
                  Resumed
                </span>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {changedFiles.length > 0 && (
            <button
              onClick={() => {
                setInspectorTab("files");
                setInspectorOpen(true);
              }}
              className="rounded-md bg-zinc-900 px-2 py-1 text-[11px] font-medium text-amber-300 ring-1 ring-zinc-800 transition hover:bg-zinc-800"
            >
              {changedFiles.length} changed
            </button>
          )}
          <button
            onClick={() =>
              activeSession &&
              invoke("open_target", { target: activeSession.cwd, kind: "pushpull" }).catch((e) =>
                notify(String(e))
              )
            }
            className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-zinc-400 transition hover:bg-zinc-900 hover:text-zinc-100"
            title="Open workspace in PushPull"
          >
            <ExternalLink size={11} /> <span className="hidden md:inline">PushPull</span>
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
                aria-label="Session actions"
              >
                <MoreVertical size={14} />
              </button>
              {menuOpen && (
                <div className="absolute right-0 top-full z-[90] mt-1.5 w-52 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/98 p-1 text-[11.5px] shadow-2xl backdrop-blur-sm">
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
                    {activeSession.pinned ? "Unpin" : "Pin"}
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
                      notify("Handoff pack inserted — switch provider & press Send!");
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
                      navigator.clipboard.writeText(header + body);
                      setMenuOpen(false);
                      notify("Exported session Markdown to clipboard");
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Download size={12} className="text-zinc-400" /> Export Markdown
                  </button>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(activeSession.cwd);
                      setMenuOpen(false);
                      notify("Copied workspace path");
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
                      notify("Closed chat — Ctrl+Shift+T to restore");
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-rose-400 hover:bg-zinc-800"
                  >
                    <Trash2 size={12} /> Close session
                  </button>
                </div>
              )}
            </div>
          )}
          <button
            onClick={() => {
              setSplitMode((v) => !v);
              setPaneCount((c) => (c === 1 ? 2 : 1));
            }}
            className={`rounded-md p-1.5 transition ${
              splitMode
                ? "bg-zinc-800 text-accent-400"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            }`}
            title="Toggle side-by-side Split View"
          >
            <Columns2 size={14} />
          </button>
          {splitMode && (
            <div className="hidden items-center rounded-md bg-zinc-900 p-0.5 text-[10px] lg:flex">
              {([2, 3, 4] as const).map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => setPaneCount(cnt)}
                  className={`rounded px-1.5 py-0.5 font-mono transition ${
                    paneCount === cnt
                      ? "bg-zinc-700 text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-200"
                  }`}
                  title={`Show ${cnt} parallel panes`}
                >
                  {cnt}P
                </button>
              ))}
            </div>
          )}
          <button
            onClick={() => setInspectorOpen((v) => !v)}
            className={`rounded-md p-1.5 transition ${
              inspectorOpen
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            }`}
            title="Toggle inspector"
          >
            <PanelRight size={14} />
          </button>
        </div>
      </header>

      {/* Main 3-Pane Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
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
            onRenameChange={setRenameDraft}
            onRenameCommit={(id, nextTitle) => {
              setSessions((prev) =>
                prev.map((s) => (s.id === id ? { ...s, title: nextTitle } : s))
              );
              setRenamingId(null);
            }}
            onRenameCancel={() => setRenamingId(null)}
            onCloseSession={(id) => {
              const target = sessions.find((x) => x.id === id);
              if (target) closedStackRef.current.push(target);
              invoke("db_delete_session", { id }).catch(() => {});
              setSessions((prev) => {
                const next = prev.filter((x) => x.id !== id);
                if (activeId === id) setActiveId(next[0]?.id ?? null);
                return next;
              });
              notify("Closed chat — Ctrl+Shift+T to restore");
            }}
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
                notify(`Added project: ${folderLabel(picked)}`);
              }
            }}
            onIsolateWorktree={isolateInWorktree}
            onToggleOverlay={(view) => setOverlay((o) => (o === view ? "none" : view))}
          />
        )}

        {/* Center Reading Column & Floating Pill Composer */}
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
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
              setIsNearBottom(dist < 120);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-6 py-6"
          >
            {!activeSession || activeSession.messages.length === 0 ? (
              <div className="mx-auto flex h-full max-w-2xl flex-col items-center justify-center text-center">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-900 text-accent-400 ring-1 ring-zinc-800">
                  <Bot size={22} />
                </div>
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
                  What should we build?
                </h1>
                <p className="mt-2 text-xs text-zinc-500">
                  {activeAgentMeta?.installed
                    ? `${activeAgentMeta.name} is ready in ${folderLabel(activeSession?.cwd ?? "E:\\Projects")}`
                    : `${activeAgentMeta?.name ?? "Agent"} CLI not found — sign in or install from Accounts`}
                </p>
                {activeSession && (
                  <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
                    {STARTER_PROMPTS.map((sp) => (
                      <button
                        key={sp}
                        onClick={() => dispatchPrompt(activeSession.id, sp, [])}
                        className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-3.5 py-2.5 text-left text-[11.5px] leading-snug text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
                      >
                        {sp}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="mx-auto max-w-[740px] space-y-6">
                {activeSession.messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="group flex flex-col items-end gap-1.5">
                      {m.attachments && m.attachments.length > 0 && (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {m.attachments.map((a) => (
                            <AttachmentChip key={a} path={a} compact />
                          ))}
                        </div>
                      )}
                      <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-4 py-2.5 text-[13px] leading-relaxed text-zinc-100 ring-1 ring-zinc-800/80">
                        {m.text}
                      </div>
                      <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(m.text);
                            notify("Copied prompt");
                          }}
                          className="rounded px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                          title="Copy prompt"
                        >
                          Copy
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDraft(m.text);
                            if (m.attachments && m.attachments.length > 0) {
                              setAttachments(m.attachments);
                            }
                            notify("Loaded into composer for editing");
                          }}
                          className="rounded px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200"
                          title="Edit & resend"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => dispatchPrompt(activeSession.id, m.text, m.attachments ?? [])}
                          className="rounded px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-zinc-900 hover:text-accent-300"
                          title="Retry prompt"
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="space-y-2.5 text-[13px] leading-relaxed text-zinc-200">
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

                      {m.tools && m.tools.length > 0 && (
                        <div className="space-y-1.5">
                          {m.tools.map((t, i) => (
                            <ToolCard key={i} name={t.name} input={t.input} />
                          ))}
                        </div>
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
                          {m.text ? <MarkdownView text={m.text} /> : null}
                          <div className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-400 ring-1 ring-zinc-800">
                            Stopped by user
                          </div>
                        </div>
                      ) : m.error ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 whitespace-pre-wrap">
                          {m.text}
                        </div>
                      ) : m.text ? (
                        <MarkdownView text={m.text} />
                      ) : activeSession.status === "running" ? (
                        <div className="inline-flex items-center gap-2 text-xs text-zinc-500">
                          <Loader2 size={12} className="animate-spin text-accent-400" />
                          Working…
                        </div>
                      ) : null}

                      {m.tools && m.tools.length > 0 && (() => {
                        const edited = extractEditedFiles(m.tools);
                        if (edited.length === 0) return null;
                        return (
                          <button
                            type="button"
                            onClick={() => onOpenChangedFile(edited[0])}
                            className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-zinc-900/60 px-3 py-2 text-left text-[11.5px] transition hover:border-zinc-700 hover:bg-zinc-900"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="font-semibold text-zinc-100">
                                {edited.length} file{edited.length === 1 ? "" : "s"} changed
                              </span>
                              <span className="truncate font-mono text-[10.5px] text-zinc-400">
                                {edited.map((p) => p.split(/[\\/]/).pop()).join(", ")}
                              </span>
                            </span>
                            <span className="shrink-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 text-[10.5px] font-medium text-zinc-200">
                              Review
                            </span>
                          </button>
                        );
                      })()}

                      {appPrefs.showTelemetry && (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 font-mono text-[10px] text-zinc-500">
                        {m.durationMs != null ? (
                          <span className="text-zinc-400">{(m.durationMs / 1000).toFixed(1)}s</span>
                        ) : m.startedAt &&
                          activeSession.status === "running" &&
                          m.id === activeSession.messages[activeSession.messages.length - 1]?.id ? (
                          <span className="text-accent-400">
                            {Math.max(0, (tickNow - m.startedAt) / 1000).toFixed(1)}s
                          </span>
                        ) : null}
                        {(m.inputTokens ?? 0) > 0 || (m.outputTokens ?? 0) > 0 ? (
                          <span className="text-zinc-400">
                            ↑ {(m.inputTokens ?? 0).toLocaleString()} ↓{" "}
                            {(m.outputTokens ?? 0).toLocaleString()}{" "}
                            <span className="text-zinc-600">
                              ({((m.inputTokens ?? 0) + (m.outputTokens ?? 0)).toLocaleString()} tok)
                            </span>
                            {(m.cachedTokens ?? 0) > 0 && (m.inputTokens ?? 0) > 0 && (
                              <span
                                className="ml-1.5 rounded bg-zinc-900 px-1.5 py-0.5 text-[9.5px] text-emerald-400/90"
                                title={`${(m.cachedTokens ?? 0).toLocaleString()} input tokens served from prompt cache`}
                              >
                                {Math.min(
                                  100,
                                  Math.round(((m.cachedTokens ?? 0) / (m.inputTokens ?? 1)) * 100)
                                )}
                                % cached
                              </span>
                            )}
                            {(m.thinkingTokens ?? 0) > 0 && (
                              <span
                                className="ml-1 rounded bg-zinc-900 px-1.5 py-0.5 text-[9.5px] text-zinc-400"
                                title="Internal thinking / reasoning output tokens"
                              >
                                {(m.thinkingTokens ?? 0).toLocaleString()} think
                              </span>
                            )}
                          </span>
                        ) : m.text && !m.error ? (
                          <span title="Estimated from response length (CLI did not report exact usage)">
                            ~{Math.max(1, Math.round(m.text.length / 4)).toLocaleString()} tok (est)
                          </span>
                        ) : null}
                        {m.provider && (
                          <span className="text-zinc-500">
                            {getProviderMeta(m.provider).label}
                          </span>
                        )}
                        {m.model && (
                          <span className="truncate text-zinc-600">
                            {formatModelName(m.model)}
                          </span>
                        )}
                        {m.effort && (
                          <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[9.5px] uppercase text-zinc-500">
                            {m.effort}
                          </span>
                        )}
                        {m.tools && m.tools.length > 0 && (
                          <span>
                            {m.tools.length} tool{m.tools.length === 1 ? "" : "s"}
                          </span>
                        )}
                        {m.thoughts && m.thoughts.length > 0 && (
                          <span>
                            {m.thoughts.length} thought{m.thoughts.length === 1 ? "" : "s"}
                          </span>
                        )}
                        <span className="text-zinc-600">
                          {new Date(m.ts).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                        {m.text && (
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(m.text);
                              notify("Copied response");
                            }}
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-200"
                            title="Copy response"
                          >
                            <Copy size={10} />
                          </button>
                        )}
                      </div>
                      )}
                    </div>
                  )
                )}
                <div ref={scrollEndRef} />
              </div>
            )}
          </div>
          {!isNearBottom && activeSession && activeSession.messages.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setIsNearBottom(true);
                scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
              }}
              className="absolute bottom-36 right-8 z-20 rounded-full border border-zinc-700 bg-zinc-900/95 px-3 py-1 text-[11px] font-medium text-zinc-200 shadow-xl hover:bg-zinc-800"
            >
              ↓ Jump to bottom
            </button>
          )}

          {/* Floating Pill Composer */}
          {activeSession && (
            <div className="shrink-0 px-6 pb-4 pt-2">
              <div className="mx-auto max-w-[740px]">
                {activeSession.queue.length > 0 && (
                  <div className="mb-2 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/90 text-[11px] shadow-lg">
                    <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-1.5">
                      <span className="flex items-center gap-2 font-medium text-amber-300">
                        Queued ({activeSession.queue.length})
                        {activeSession.status === "error" && (
                          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[9.5px] text-rose-300">
                            Paused on error
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {activeSession.status !== "running" && (
                          <button
                            type="button"
                            onClick={() => {
                              const head = activeSession.queue[0];
                              if (!head) return;
                              updateActiveSession({ queue: activeSession.queue.slice(1) });
                              dispatchPrompt(activeSession.id, head.text, head.attachments);
                            }}
                            className="rounded bg-accent-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-accent-500"
                          >
                            Resume
                          </button>
                        )}
                        {activeSession.queue.length > 1 && (
                          <button
                            type="button"
                            onClick={() => updateActiveSession({ queue: [] })}
                            className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-rose-300"
                          >
                            Clear all
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="max-h-40 divide-y divide-zinc-800/60 overflow-y-auto">
                      {activeSession.queue.map((q, idx) => (
                        <div
                          key={q.id}
                          className="flex items-center gap-2 px-3 py-1.5 hover:bg-zinc-800/40"
                        >
                          <span className="w-5 shrink-0 font-mono text-[10px] text-zinc-500">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-zinc-200">{q.text}</div>
                            {q.attachments.length > 0 && (
                              <div className="text-[9.5px] text-zinc-500">
                                {q.attachments.length} attachment{q.attachments.length === 1 ? "" : "s"}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            {idx > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = [...activeSession.queue];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  updateActiveSession({ queue: next });
                                }}
                                className="rounded px-1 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                title="Move up"
                              >
                                ↑
                              </button>
                            )}
                            {idx < activeSession.queue.length - 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const next = [...activeSession.queue];
                                  [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                  updateActiveSession({ queue: next });
                                }}
                                className="rounded px-1 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                                title="Move down"
                              >
                                ↓
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setDraft(q.text);
                                setAttachments(q.attachments);
                                updateActiveSession({
                                  queue: activeSession.queue.filter((x) => x.id !== q.id),
                                });
                              }}
                              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                              title="Edit in composer"
                            >
                              <Pencil size={10} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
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
                                  dispatchPrompt(activeSession.id, q.text, q.attachments);
                                }
                              }}
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-accent-300 hover:bg-zinc-800"
                              title="Send now"
                            >
                              Now
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                updateActiveSession({
                                  queue: activeSession.queue.filter((x) => x.id !== q.id),
                                })
                              }
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                              title="Remove from queue"
                            >
                              <X size={10} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {(() => {
                  const toolEdited = extractEditedFiles(
                    activeSession.messages.flatMap((m) => m.tools ?? [])
                  );
                  const gitPaths = changedFiles.map((l) => l.slice(3).trim()).filter(Boolean);
                  const merged = Array.from(new Set([...toolEdited, ...gitPaths]));
                  const key = `${activeSession.id}::${merged.join("|")}`;
                  if (merged.length === 0 || dismissedChangesKey === key) return null;
                  return (
                    <div className="mb-2 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/90 text-[11.5px] shadow-lg">
                      {changesExpanded && (
                        <div className="max-h-36 divide-y divide-zinc-800/60 overflow-y-auto border-b border-zinc-800/80">
                          {merged.map((fp) => {
                            const fullPath =
                              fp.includes(":") || fp.startsWith("/")
                                ? fp
                                : `${activeSession.cwd.replace(/[\\/]+$/, "")}\\${fp.replace(/\//g, "\\")}`;
                            const base = fp.split(/[\\/]/).pop() || fp;
                            return (
                              <button
                                key={fp}
                                type="button"
                                onClick={() => setEditingFile(fullPath)}
                                className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left transition hover:bg-zinc-800/60"
                              >
                                <span className="truncate font-mono text-[11px] font-medium text-zinc-200">
                                  {base}
                                </span>
                                <span className="truncate font-mono text-[10px] text-zinc-500">
                                  {fp}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
                        <button
                          type="button"
                          onClick={() => setChangesExpanded((v) => !v)}
                          className="flex items-center gap-1.5 font-medium text-zinc-200 hover:text-white"
                        >
                          <ChevronRight
                            size={12}
                            className={`text-zinc-500 transition-transform ${changesExpanded ? "rotate-90" : ""}`}
                          />
                          {merged.length} File{merged.length === 1 ? "" : "s"} With Changes
                          {(numStat.added > 0 || numStat.deleted > 0) && (
                            <span className="ml-1.5 font-mono text-[10.5px]">
                              <span className="text-emerald-400">+{numStat.added}</span>{" "}
                              <span className="text-rose-400">-{numStat.deleted}</span>
                            </span>
                          )}
                        </button>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setInspectorTab("files");
                              setInspectorOpen(true);
                            }}
                            className="rounded-md px-2 py-0.5 text-[10.5px] font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                          >
                            Review
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDismissedChangesKey(key);
                              setChangesExpanded(false);
                            }}
                            className="rounded-md bg-accent-600 px-2.5 py-0.5 text-[10.5px] font-semibold text-white hover:bg-accent-500"
                          >
                            Accept all
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <div className="relative rounded-2xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 shadow-2xl focus-within:border-zinc-600">
                  {pendingQuestion && pendingQuestion.session_id === activeSession.id && (
                    <div className="mb-2 space-y-2 rounded-xl border border-accent-500/40 bg-zinc-950/90 p-3 text-[11.5px]">
                      <div className="font-medium text-zinc-100">{pendingQuestion.question}</div>
                      {pendingQuestion.options.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {pendingQuestion.options.map((opt) => (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => {
                                const q = pendingQuestion;
                                setPendingQuestion(null);
                                dispatchPrompt(q.session_id, opt, []);
                              }}
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-accent-500 hover:bg-accent-500/15"
                            >
                              {opt}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <input
                          value={questionReply}
                          onChange={(e) => setQuestionReply(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && questionReply.trim()) {
                              const q = pendingQuestion;
                              const ans = questionReply.trim();
                              setPendingQuestion(null);
                              setQuestionReply("");
                              dispatchPrompt(q.session_id, ans, []);
                            }
                          }}
                          placeholder="Type your answer…"
                          className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-100 outline-none focus:border-accent-500"
                        />
                        <button
                          type="button"
                          disabled={!questionReply.trim()}
                          onClick={() => {
                            const q = pendingQuestion;
                            const ans = questionReply.trim();
                            setPendingQuestion(null);
                            setQuestionReply("");
                            dispatchPrompt(q.session_id, ans, []);
                          }}
                          className="rounded-md bg-accent-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-accent-500 disabled:opacity-40"
                        >
                          Reply
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingQuestion(null)}
                          className="rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-zinc-200"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  {pendingPerm && pendingPerm.session_id === activeSession.id && (
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                      <span className="min-w-0 truncate">
                        <strong>Approval requested:</strong> {pendingPerm.description}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            invoke("respond_permission", {
                              requestId: pendingPerm.request_id,
                              optionId: "allow_once",
                            }).catch(() => {});
                            setPendingPerm(null);
                          }}
                          className="rounded-md bg-emerald-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-emerald-500"
                        >
                          Allow
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            invoke("respond_permission", {
                              requestId: pendingPerm.request_id,
                              optionId: "reject_once",
                            }).catch(() => {});
                            setPendingPerm(null);
                          }}
                          className="rounded-md bg-rose-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-rose-500"
                        >
                          Deny
                        </button>
                      </div>
                    </div>
                  )}

                  {/@([^\s@]*)$/.test(draft) && cwdFiles.length > 0 && (() => {
                    const m = draft.match(/@([^\s@]*)$/);
                    const q = (m?.[1] ?? "").toLowerCase();
                    const matches = cwdFiles
                      .filter((f) => !q || f.name.toLowerCase().includes(q))
                      .slice(0, 7);
                    if (matches.length === 0) return null;
                    return (
                      <div className="absolute bottom-full left-0 right-0 z-[90] mb-1.5 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/98 p-1 shadow-2xl backdrop-blur-sm">
                        {matches.map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => {
                              setDraft((prev) => prev.replace(/@([^\s@]*)$/, `@${f.name} `));
                              if (!f.is_dir && !attachments.includes(f.path)) {
                                setAttachments((prev) => [...prev, f.path]);
                              }
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] hover:bg-zinc-800"
                          >
                            <span className="font-mono font-medium text-zinc-200">@{f.name}</span>
                            <span className="text-[10px] text-zinc-500">
                              {f.is_dir ? "folder" : "attach file"}
                            </span>
                          </button>
                        ))}
                      </div>
                    );
                  })()}

                  {draft.startsWith("/") && !draft.includes(" ") && (() => {
                    const q = draft.slice(1).toLowerCase();
                    const builtins = [
                      { cmd: "mcp", desc: "Open MCP, Skills & Plugins Hub" },
                      { cmd: "worktree", desc: "Isolate session in git worktree" },
                      { cmd: "palette", desc: "Open Ctrl+K Command Palette" },
                    ];
                    const skills = discoveredSkills.map((sk) => ({ cmd: sk.name, desc: sk.description || "Skill" }));
                    const runtime = (activeId ? (slashMapBySession[activeId] ?? []) : []).map((c) => ({ cmd: c, desc: "CLI command" }));
                    const seen = new Set<string>();
                    const items = [...builtins, ...runtime, ...skills]
                      .filter((it) => {
                        const k = it.cmd.toLowerCase();
                        if (seen.has(k)) return false;
                        if (q && !k.includes(q)) return false;
                        seen.add(k);
                        return true;
                      })
                      .slice(0, 8);
                    if (items.length === 0) return null;
                    return (
                      <div className="absolute bottom-full left-0 right-0 z-[90] mb-1.5 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/98 p-1 shadow-2xl backdrop-blur-sm">
                        {items.map((it) => (
                          <button
                            key={it.cmd}
                            type="button"
                            onClick={() => {
                              if (it.cmd === "mcp") {
                                setDraft("");
                                setOverlay("extensions");
                              } else if (it.cmd === "worktree") {
                                setDraft("");
                                isolateInWorktree();
                              } else if (it.cmd === "palette") {
                                setDraft("");
                                setPaletteOpen(true);
                              } else {
                                setDraft(`/${it.cmd} `);
                              }
                            }}
                            className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] hover:bg-zinc-800"
                          >
                            <span className="font-mono font-medium text-accent-300">/{it.cmd}</span>
                            <span className="truncate text-[10.5px] text-zinc-400">{it.desc}</span>
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                  {attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      {attachments.map((a) => (
                        <AttachmentChip
                          key={a}
                          path={a}
                          onRemove={() => setAttachments((p) => p.filter((x) => x !== a))}
                        />
                      ))}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    spellCheck={appPrefs.spellcheck}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onPaste={handleComposerPaste}
                    onKeyDown={(e) => {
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
                    className="w-full resize-none bg-transparent text-[13px] leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-500"
                  />

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        onClick={async () => {
                          const files = await invoke<string[]>("pick_files");
                          if (files.length > 0) setAttachments((p) => [...p, ...files]);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                        title="Attach images or files"
                      >
                        <Plus size={14} />
                      </button>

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

                      <div className="hidden items-center sm:flex">
                        <CustomSelect
                          ariaLabel="Thinking effort"
                          placement="up"
                          value={activeSession.effort}
                          onChange={(v) =>
                            updateActiveSession({ effort: v as EffortLevel })
                          }
                          menuClassName="min-w-[160px]"
                          options={[
                            { value: "low", label: "Low" },
                            { value: "medium", label: "Medium" },
                            { value: "high", label: "High" },
                            { value: "xhigh", label: "Extra High" },
                            { value: "max", label: "Max" },
                          ]}
                        />
                      </div>

                      <div className="hidden items-center md:flex">
                        <CustomSelect
                          ariaLabel="Permission mode"
                          placement="up"
                          value={activeSession.permission}
                          onChange={(v) =>
                            updateActiveSession({ permission: v as PermissionMode })
                          }
                          menuClassName="min-w-[180px]"
                          options={[
                            { value: "ask", label: "Ask", sub: "Confirm edits & commands" },
                            {
                              value: "auto-edit",
                              label: "Auto-Edit",
                              sub: "Edit files without asking",
                            },
                            {
                              value: "full-auto",
                              label: "Full Auto",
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

                    <div className="flex items-center gap-2">
                      {totalTokens > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setInspectorTab("tokens");
                            setInspectorOpen(true);
                          }}
                          className="rounded-md px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                          title="Session total usage & estimated cost — click to inspect"
                        >
                          {totalTokens.toLocaleString()} tok ·{" "}
                          {formatUsd(
                            estimateCostUsd(
                              activeSession.model,
                              activeSession.inputTokens,
                              activeSession.outputTokens,
                              activeSession.cachedTokens ?? 0
                            )
                          )}
                        </button>
                      )}
                      {activeSession.status === "running" && (
                        <button
                          onClick={() => {
                            invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                            notify("Stopping…");
                          }}
                          className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-500/20 text-rose-300 transition hover:bg-rose-500/35"
                          title="Stop turn"
                        >
                          <Square size={10} fill="currentColor" />
                        </button>
                      )}
                      <button
                        disabled={!draft.trim()}
                        onClick={handleSendOrQueue}
                        className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 transition hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-500"
                        title={activeSession.status === "running" ? "Queue prompt" : "Send"}
                      >
                        <ArrowUp size={14} strokeWidth={2.5} />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>

        {/* Optional Side-by-Side Split View Pane */}
        {splitMode && (
          <section className="hidden min-h-0 min-w-0 flex-1 flex-col border-l border-zinc-800/70 bg-zinc-950 lg:flex">
            <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/30 px-3">
              <div className="flex min-w-0 items-center gap-2">
                {secondarySession && (
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      secondarySession.status === "running"
                        ? "animate-pulse bg-accent-400"
                        : getProviderMeta(secondarySession.provider).dot
                    }`}
                  />
                )}
                <CustomSelect
                  ariaLabel="Secondary session"
                  placement="down"
                  value={secondarySession?.id ?? ""}
                  onChange={(v) => setSecondaryId(v)}
                  menuClassName="min-w-[240px]"
                  options={sessions
                    .filter((s) => s.id !== activeId)
                    .map((s) => ({
                      value: s.id,
                      label: s.title,
                      sub: getProviderMeta(s.provider).label,
                    }))}
                />
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {secondarySession && secondarySession.branch && activeSession && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!window.confirm(`Merge winning Arena branch "${secondarySession.branch}" into "${activeSession.cwd}"?`)) return;
                      invoke("git_merge_branch", {
                        repoPath: activeSession.cwd,
                        branchName: secondarySession.branch,
                      })
                        .then(() => notify(`Merged winner "${secondarySession.branch}"!`))
                        .catch((e) => notify(`Merge failed: ${String(e)}`));
                    }}
                    className="rounded-md border border-accent-500/40 bg-accent-500/10 px-2 py-1 text-[10.5px] font-medium text-accent-300 transition hover:bg-accent-500/20"
                    title="Merge this Arena branch as winner"
                  >
                    Keep Winner
                  </button>
                )}
                {secondarySession && (
                  <button
                    type="button"
                    onClick={() => {
                      const prevActive = activeId;
                      setActiveId(secondarySession.id);
                      setSecondaryId(prevActive);
                    }}
                    className="rounded-md px-2 py-1 text-[10.5px] font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
                    title="Swap with primary pane"
                  >
                    Focus
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSplitMode(false)}
                  className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
                  title="Close split pane"
                >
                  <X size={12} />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
              {!secondarySession ? (
                <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
                  <div>Open another session to watch two agents side by side.</div>
                  <button
                    type="button"
                    onClick={() => spawnSession("codex")}
                    className="mt-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-200 hover:bg-zinc-800"
                  >
                    + Start parallel session
                  </button>
                </div>
              ) : (
                <div className="mx-auto max-w-[680px] space-y-5">
                  {secondarySession.messages.map((m) =>
                    m.role === "user" ? (
                      <div key={m.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-3.5 py-2 text-[12.5px] leading-relaxed text-zinc-100 ring-1 ring-zinc-800/80">
                          {m.text}
                        </div>
                      </div>
                    ) : (
                      <div key={m.id} className="space-y-2 text-[12.5px] leading-relaxed text-zinc-200">
                        {m.tools && m.tools.length > 0 && (
                          <div className="space-y-1">
                            {m.tools.map((t, i) => (
                              <ToolCard key={i} name={t.name} input={t.input} />
                            ))}
                          </div>
                        )}
                        {m.text ? (
                          <MarkdownView text={m.text} />
                        ) : secondarySession.status === "running" ? (
                          <div className="inline-flex items-center gap-2 text-xs text-zinc-500">
                            <Loader2 size={12} className="animate-spin text-accent-400" />
                            Working…
                          </div>
                        ) : null}
                        {m.cancelled && (
                          <div className="inline-flex items-center rounded bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                            Stopped
                          </div>
                        )}
                      </div>
                    )
                  )}
                </div>
              )}
            </div>

            {secondarySession && (
              <div className="shrink-0 border-t border-zinc-800/70 bg-zinc-950 px-4 py-2.5">
                <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3 py-1.5 focus-within:border-zinc-600">
                  <input
                    value={secondaryDraft}
                    onChange={(e) => setSecondaryDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && secondaryDraft.trim()) {
                        e.preventDefault();
                        const txt = secondaryDraft.trim();
                        setSecondaryDraft("");
                        dispatchPrompt(secondarySession.id, txt, []);
                      }
                    }}
                    placeholder={`Message ${getProviderMeta(secondarySession.provider).label}…`}
                    className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500"
                  />
                  {secondarySession.status === "running" && (
                    <button
                      type="button"
                      onClick={() =>
                        invoke("stop_session", { sessionId: secondarySession.id }).catch(() => {})
                      }
                      className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/35"
                      title="Stop secondary agent"
                    >
                      <Square size={9} fill="currentColor" />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!secondaryDraft.trim()}
                    onClick={() => {
                      const txt = secondaryDraft.trim();
                      setSecondaryDraft("");
                      dispatchPrompt(secondarySession.id, txt, []);
                    }}
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 hover:bg-white disabled:bg-zinc-800 disabled:text-zinc-500"
                    title="Send to secondary agent"
                  >
                    <ArrowUp size={12} strokeWidth={2.5} />
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Extra Parallel Panes (3P / 4P) */}
        {splitMode &&
          paneCount > 2 &&
          sessions
            .filter((s) => s.id !== activeId && s.id !== secondarySession?.id)
            .slice(0, paneCount - 2)
            .map((ps) => {
              const pDraft = extraDrafts[ps.id] ?? "";
              return (
                <section
                  key={ps.id}
                  className="hidden min-h-0 min-w-0 flex-1 flex-col border-l border-zinc-800/70 bg-zinc-950 xl:flex"
                >
                  <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/30 px-3">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          ps.status === "running"
                            ? "animate-pulse bg-accent-400"
                            : getProviderMeta(ps.provider).dot
                        }`}
                      />
                      <span className="truncate text-[11.5px] font-medium text-zinc-200">
                        {ps.title}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveId(ps.id)}
                      className="rounded-md px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      Focus
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-4">
                    {ps.messages.map((m) =>
                      m.role === "user" ? (
                        <div key={m.id} className="flex justify-end">
                          <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-3 py-1.5 text-[12px] text-zinc-100 ring-1 ring-zinc-800/80">
                            {m.text}
                          </div>
                        </div>
                      ) : (
                        <div key={m.id} className="text-[12px] text-zinc-200">
                          {m.text ? (
                            <MarkdownView text={m.text} />
                          ) : ps.status === "running" ? (
                            <Loader2 size={12} className="animate-spin text-accent-400" />
                          ) : null}
                        </div>
                      )
                    )}
                  </div>
                  <div className="shrink-0 border-t border-zinc-800/70 px-3 py-2">
                    <div className="flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/90 px-2.5 py-1.5">
                      <input
                        value={pDraft}
                        onChange={(e) =>
                          setExtraDrafts((prev) => ({ ...prev, [ps.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey && pDraft.trim()) {
                            e.preventDefault();
                            setExtraDrafts((prev) => ({ ...prev, [ps.id]: "" }));
                            dispatchPrompt(ps.id, pDraft.trim(), []);
                          }
                        }}
                        placeholder={`Message ${getProviderMeta(ps.provider).label}…`}
                        className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-100 outline-none placeholder:text-zinc-500"
                      />
                      {ps.status === "running" && (
                        <button
                          type="button"
                          onClick={() => invoke("stop_session", { sessionId: ps.id }).catch(() => {})}
                          className="flex h-5 w-5 items-center justify-center rounded-full bg-rose-500/20 text-rose-300"
                        >
                          <Square size={8} fill="currentColor" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!pDraft.trim()}
                        onClick={() => {
                          setExtraDrafts((prev) => ({ ...prev, [ps.id]: "" }));
                          dispatchPrompt(ps.id, pDraft.trim(), []);
                        }}
                        className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 disabled:bg-zinc-800 disabled:text-zinc-500"
                      >
                        <ArrowUp size={11} strokeWidth={2.5} />
                      </button>
                    </div>
                  </div>
                </section>
              );
            })}

        {/* Right Collapsible Inspector with live colored DiffView */}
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
            allThoughts={allThoughts}
            allTools={allTools}
            totalTokens={totalTokens}
            wrapDiffs={appPrefs.wrapDiffs}
            onIsolateWorktree={isolateInWorktree}
            onOpenFile={(path) => setEditingFile(path)}
            onRefreshGit={() => refreshGitInfo(activeSession.cwd)}
            notify={notify}
          />
        )}
      </div>

      {/* Full-Screen Overlays */}
      {overlay === "accounts" && (
        <AccountsView
          agents={agents}
          cfg={cfg}
          onSaveConfig={persistConfig}
          onRedetect={redetect}
          onClose={() => setOverlay("none")}
          notify={notify}
        />
      )}
      {overlay === "extensions" && (
        <ExtensionsView
          workspaceCwd={activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects"}
          onOpenFile={(path) => setEditingFile(path)}
          onClose={() => setOverlay("none")}
          notify={notify}
        />
      )}
      {overlay === "guide" && (
        <GuideView
          onUsePrompt={(t) => {
            setDraft(t);
            setOverlay("none");
          }}
          onClose={() => setOverlay("none")}
          notify={notify}
        />
      )}
      {overlay === "settings" && (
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
          onClearSessions={() => {
            invoke("db_clear_sessions").catch(() => {});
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
                onClick={() => {
                  navigator.clipboard.writeText(activeSession.cwd);
                  notify(`Copied: ${activeSession.cwd}`);
                }}
                className="flex min-w-0 items-center gap-1 truncate font-mono hover:text-zinc-200"
                title="Copy workspace path"
              >
                <span className="truncate">{activeSession.cwd}</span>
                <Copy size={9} className="shrink-0" />
              </button>
              <button
                onClick={() =>
                  invoke("open_target", { target: activeSession.cwd, kind: "terminal" })
                }
                className="hidden items-center gap-1 hover:text-zinc-200 sm:flex"
              >
                <Terminal size={10} /> Terminal
              </button>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {agyQuota.length > 0 && (
            <button
              type="button"
              onClick={() => {
                refreshAgyQuota();
                notify("Refreshing Antigravity quota…");
              }}
              className="hidden items-center gap-1.5 rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 md:inline-flex"
              title={agyQuota.map((q) => `${q.label}: ${q.remaining_pct}% (resets ${q.resets_at})`).join("\n")}
            >
              <span>AGY:</span>
              {agyQuota.map((q) => (
                <span
                  key={q.label}
                  className={q.remaining_pct < 25 ? "text-amber-300" : "text-emerald-400"}
                >
                  {q.label.toLowerCase().includes("five") ? "5h" : "Wk"} {q.remaining_pct}%
                </span>
              ))}
            </button>
          )}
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
        <CommandPalette
          sessions={sessions}
          onSelectSession={(id) => {
            setActiveId(id);
            setOverlay("none");
          }}
          onAction={(action) => {
            if (action === "extensions") setOverlay("extensions");
            else if (action === "accounts") setOverlay("accounts");
            else if (action === "settings") setOverlay("settings");
            else if (action === "worktree") isolateInWorktree();
          }}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {manageModelsOpen && (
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
      )}

      {editingFile && (
        <FileEditorModal
          filePath={editingFile}
          onClose={() => setEditingFile(null)}
          notify={notify}
        />
      )}

      {toast && (
        <div className="fixed bottom-8 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900 px-4 py-1.5 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}

      <TooltipHost />
    </div>
  );
}
