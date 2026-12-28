import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowUp,
  BookOpen,
  Bot,
  Brain,
  ChevronRight,
  Coins,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderOpen,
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
  Search,
  Settings,
  SlidersHorizontal,
  Split,
  Square,
  Sun,
  Terminal,
  Trash2,
  Users,
  Wrench,
  X,
} from "lucide-react";
import { AccountsView } from "./components/AccountsView";
import { CustomSelect } from "./components/CustomSelect";
import { GuideView } from "./components/GuideView";
import {
  formatModelName,
  getModelGroup,
  ManageModelsModal,
} from "./components/ManageModelsModal";
import { SettingsView } from "./components/SettingsView";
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

type OverlayView = "none" | "accounts" | "guide" | "settings";
type InspectorTab = "files" | "thoughts" | "tools" | "tokens";

const PROVIDER_META: Record<ProviderId, { label: string; dot: string }> = {
  agy: { label: "Antigravity", dot: "bg-emerald-400" },
  claude: { label: "Claude Code", dot: "bg-amber-400" },
  codex: { label: "Codex", dot: "bg-sky-400" },
  opencode: { label: "OpenCode", dot: "bg-violet-400" },
};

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

function relativeTime(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

const SESSIONS_KEY = "ho_sessions_v1";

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
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [changedFiles, setChangedFiles] = useState<string[]>([]);
  const [diffStat, setDiffStat] = useState("");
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
  const menuRef = useRef<HTMLDivElement | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const sessionsRef = useRef<AgentSession[]>([]);
  sessionsRef.current = sessions;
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
    try {
      localStorage.setItem("ho_send_key", sendKey);
    } catch {
      /* ignore */
    }
  }, [sendKey]);

  useEffect(() => {
    try {
      localStorage.setItem("ho_queue_behavior", queueBehavior);
    } catch {
      /* ignore */
    }
  }, [queueBehavior]);

  useEffect(() => {
    try {
      localStorage.setItem("ho_hidden_models_v1", JSON.stringify(hiddenModels));
    } catch {
      /* ignore */
    }
  }, [hiddenModels]);

  useEffect(() => {
    try {
      localStorage.setItem("ho_hidden_providers_v1", JSON.stringify(hiddenProviders));
    } catch {
      /* ignore */
    }
  }, [hiddenProviders]);

  useEffect(() => {
    try {
      localStorage.setItem("ho_sidebar_mode", sidebarMode);
    } catch {
      /* ignore */
    }
  }, [sidebarMode]);

  const anyRunning = sessions.some((s) => s.status === "running");
  useEffect(() => {
    if (!anyRunning) return;
    const id = window.setInterval(() => setTickNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [anyRunning]);

  useEffect(() => {
    if (sessions.length === 0) return;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions.slice(0, 50)));
      } catch {
        /* ignore quota errors */
      }
    }, 300);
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

  const persistConfig = useCallback((next: HandoffConfig) => {
    setCfg(next);
    invoke("save_config", { cfg: next }).catch(() => {});
  }, []);

  const redetect = useCallback(() => {
    invoke<AgentStatus[]>("detect_agents")
      .then((list) => setAgents(list))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedCfg, detected] = await Promise.all([
          invoke<HandoffConfig>("load_config"),
          invoke<AgentStatus[]>("detect_agents"),
        ]);
        if (cancelled) return;
        setCfg(loadedCfg);
        setAgents(detected);
        const saved = loadSavedSessions();
        if (saved.length > 0) {
          setSessions(saved);
          setActiveId(saved[0].id);
        } else {
          const firstInstalled =
            detected.find((a) => a.installed)?.id ?? (loadedCfg.default_provider as ProviderId);
          const initCwd = loadedCfg.workspaces[0] ?? "E:\\Projects";
          const initAcc =
            loadedCfg.accounts.find((a) => a.provider === firstInstalled)?.id ?? null;
          const s = makeSession(
            firstInstalled,
            initCwd,
            detected,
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

  const refreshGitInfo = useCallback((cwd: string) => {
    invoke<string[]>("git_changed_files", { cwd })
      .then(setChangedFiles)
      .catch(() => setChangedFiles([]));
    invoke<string>("git_diff_summary", { cwd })
      .then(setDiffStat)
      .catch(() => setDiffStat(""));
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
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                status: "running",
                updatedAt: Date.now(),
                title:
                  s.messages.length === 0
                    ? promptText.trim().slice(0, 42) || s.title
                    : s.title,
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
        await invoke("send_prompt", {
          req: {
            session_id: sessionId,
            provider: target.provider,
            cwd: target.cwd,
            prompt: promptText,
            model: target.model,
            effort: target.effort,
            permission: target.permission,
            config_dir: acc?.config_dir || null,
            attachments: attachList,
          },
        });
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

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    listen<AgentStreamEvent>("handoff-event", (ev) => {
      const p = ev.payload;
      setSessions((prev) => {
        let nextPrompt: { sid: string; text: string; attachments: string[] } | null = null;
        const updated = prev.map((s) => {
          if (s.id !== p.session_id) return s;
          if (p.kind === "done") {
            const nextQueue = [...s.queue];
            if (nextQueue.length > 0) {
              const head = nextQueue.shift()!;
              nextPrompt = { sid: s.id, text: head.text, attachments: head.attachments };
            }
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
                durationMs: p.duration_ms ?? last.durationMs ?? (last.startedAt ? Date.now() - last.startedAt : undefined),
              };
            }
            return {
              ...s,
              status: "idle" as const,
              messages: msgs,
              queue: nextQueue,
              lastDurationMs: p.duration_ms ?? s.lastDurationMs,
            };
          }
          if (p.kind === "usage") {
            const msgs = [...s.messages];
            const last = msgs[msgs.length - 1];
            if (last && last.role === "assistant") {
              msgs[msgs.length - 1] = {
                ...last,
                inputTokens: (last.inputTokens ?? 0) + (p.input_tokens ?? 0),
                outputTokens: (last.outputTokens ?? 0) + (p.output_tokens ?? 0),
              };
            }
            return {
              ...s,
              messages: msgs,
              inputTokens: s.inputTokens + (p.input_tokens ?? 0),
              outputTokens: s.outputTokens + (p.output_tokens ?? 0),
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
            msgs[msgs.length - 1] = {
              ...last,
              text: p.content,
              error: true,
              authError: true,
            };
          } else if (p.kind === "error") {
            msgs[msgs.length - 1] = {
              ...last,
              text: last.text ? `${last.text}\n${p.content}` : p.content,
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
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeSession?.messages.length, activeSession?.messages[activeSession.messages.length - 1]?.text]);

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOverlay("none");
        setMenuOpen(false);
        setRenamingId(null);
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

  const spawnSession = (provider: ProviderId) => {
    const cwd = activeSession?.cwd ?? cfg.workspaces[0] ?? "E:\\Projects";
    const acc = cfg.accounts.find((a) => a.provider === provider)?.id ?? null;
    const s = makeSession(
      provider,
      cwd,
      agents,
      acc,
      (cfg.default_effort as EffortLevel) || "medium",
      (cfg.default_permission as PermissionMode) || "ask"
    );
    setSessions((p) => [s, ...p]);
    setActiveId(s.id);
    setOverlay("none");
  };

  const forkSession = (src: AgentSession) => {
    const forked: AgentSession = {
      ...src,
      id: `${src.provider}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: `${src.title} (fork)`,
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
        invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
        window.setTimeout(() => dispatchPrompt(activeSession.id, text, attach), 120);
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
    setSessions((prev) => prev.map((s) => (s.id === activeSession.id ? { ...s, ...patch } : s)));
  };

  const switchProvider = (pid: ProviderId) => {
    if (!activeSession) return;
    const st = agents.find((a) => a.id === pid);
    const acc = cfg.accounts.find((a) => a.provider === pid)?.id ?? null;
    updateActiveSession({
      provider: pid,
      model: st?.models[0] ?? "default",
      accountId: acc,
    });
  };

  const activeAgentMeta = activeSession ? agents.find((a) => a.id === activeSession.provider) : null;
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
            PROVIDER_META[s.provider].label.toLowerCase().includes(q)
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

  const totalTokens = activeSession
    ? activeSession.inputTokens + activeSession.outputTokens
    : 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Minimal calm TopBar */}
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
              className="rounded-md px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-900"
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
                      setOverlay("settings");
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
                  >
                    <Settings size={12} className="text-zinc-400" /> Settings
                  </button>
                  {sessions.length > 1 && (
                    <>
                      <div className="my-1 border-t border-zinc-800" />
                      <button
                        onClick={() => {
                          setMenuOpen(false);
                          invoke("stop_session", { sessionId: activeSession.id }).catch(() => {});
                          setSessions((prev) => {
                            const next = prev.filter((x) => x.id !== activeSession.id);
                            setActiveId(next[0]?.id ?? null);
                            return next;
                          });
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-rose-400 hover:bg-rose-500/10"
                      >
                        <Trash2 size={12} /> Delete session
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
          <button
            onClick={() => setInspectorOpen((v) => !v)}
            aria-pressed={inspectorOpen}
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

      {/* Main Layout */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* OpenCode + Antigravity Hybrid Sidebar */}
        {sidebarOpen && (
          <aside className="flex w-[258px] shrink-0 flex-col border-r border-zinc-800/70 bg-zinc-900/30">
            {/* Compact borderless primary nav */}
            <div className="space-y-0.5 px-2 pt-2.5 pb-1.5 text-[12px]">
              <button
                onClick={() => spawnSession(activeSession?.provider ?? "claude")}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 font-medium text-zinc-200 transition hover:bg-zinc-800/70 hover:text-white"
              >
                <Plus size={14} className="text-accent-400" />
                <span>New session</span>
              </button>
              <div className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-zinc-400 transition focus-within:bg-zinc-800/60 focus-within:text-zinc-100 hover:bg-zinc-800/40">
                <Search size={13} className="shrink-0 text-zinc-500" />
                <input
                  value={sessionQuery}
                  onChange={(e) => setSessionQuery(e.target.value)}
                  placeholder="Search sessions"
                  className="w-full bg-transparent text-[12px] text-zinc-200 outline-none placeholder:text-zinc-500"
                />
                {sessionQuery && (
                  <button
                    onClick={() => setSessionQuery("")}
                    className="text-zinc-500 hover:text-zinc-200"
                    aria-label="Clear search"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <button
                onClick={() => setManageModelsOpen(true)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-zinc-400 transition hover:bg-zinc-800/60 hover:text-zinc-100"
              >
                <SlidersHorizontal size={13} className="text-zinc-500" />
                <span>Manage models</span>
              </button>
            </div>

            {/* Subtle view switch (By Status | By Project) */}
            <div className="flex items-center justify-between px-3.5 pb-1.5 pt-2">
              <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                {sidebarMode === "status" ? "Inbox" : "Projects"}
              </span>
              <div className="inline-flex rounded-md bg-zinc-900/90 p-0.5 ring-1 ring-zinc-800/80">
                <button
                  onClick={() => setSidebarMode("status")}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                    sidebarMode === "status"
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  Status
                </button>
                <button
                  onClick={() => setSidebarMode("project")}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                    sidebarMode === "project"
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  Folders
                </button>
              </div>
            </div>

            {/* Session List */}
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
              {sidebarMode === "status" ? (
                <div className="space-y-3.5">
                  {statusBuckets.map((bucket) => (
                    <div key={bucket.key}>
                      <div className="mb-1 px-2 text-[10.5px] font-medium text-zinc-500">
                        {bucket.label}
                      </div>
                      <div className="space-y-0.5">
                        {bucket.items.map((s) => {
                          const active = s.id === activeId;
                          const isRenaming = renamingId === s.id;
                          const folder = folderLabel(s.cwd);
                          const initial = (folder[0] || "P").toUpperCase();
                          return (
                            <div
                              key={s.id}
                              onClick={() => {
                                if (!isRenaming) setActiveId(s.id);
                              }}
                              onDoubleClick={() => {
                                setRenamingId(s.id);
                                setRenameDraft(s.title);
                              }}
                              className={`group flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 transition ${
                                active
                                  ? "bg-zinc-800/85 text-zinc-100"
                                  : "text-zinc-300 hover:bg-zinc-800/40"
                              }`}
                            >
                              <span
                                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[10px] font-semibold ring-1 ${
                                  active
                                    ? "bg-zinc-700 text-zinc-100 ring-zinc-600"
                                    : "bg-zinc-900 text-zinc-400 ring-zinc-800"
                                }`}
                              >
                                {initial}
                              </span>
                              <div className="min-w-0 flex-1">
                                {isRenaming ? (
                                  <input
                                    autoFocus
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    onBlur={() => {
                                      const trimmed = renameDraft.trim();
                                      if (trimmed) {
                                        setSessions((prev) =>
                                          prev.map((x) =>
                                            x.id === s.id ? { ...x, title: trimmed } : x
                                          )
                                        );
                                      }
                                      setRenamingId(null);
                                    }}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                      if (e.key === "Escape") setRenamingId(null);
                                    }}
                                    onClick={(e) => e.stopPropagation()}
                                    className="w-full rounded bg-zinc-950 px-1.5 py-0.5 text-[11.5px] text-zinc-100 outline-none ring-1 ring-accent-500/60"
                                  />
                                ) : (
                                  <div className="truncate text-[12px] font-medium leading-tight">
                                    {s.title}
                                  </div>
                                )}
                                <div className="mt-1 flex items-center justify-between gap-2 text-[10.5px] text-zinc-500">
                                  <span className="truncate">{folder}</span>
                                  <span className="flex shrink-0 items-center gap-1.5">
                                    {s.status === "running" ? (
                                      <Loader2 size={10} className="animate-spin text-accent-400" />
                                    ) : s.status === "error" ? (
                                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                                    ) : s.pinned ? (
                                      <Pin size={9} className="text-zinc-500" />
                                    ) : null}
                                    <span className="font-mono text-[9.5px] text-zinc-600 group-hover:hidden">
                                      {relativeTime(s.updatedAt ?? s.createdAt)}
                                    </span>
                                    {sessions.length > 1 && (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          invoke("stop_session", { sessionId: s.id }).catch(() => {});
                                          setSessions((prev) => {
                                            const next = prev.filter((x) => x.id !== s.id);
                                            if (activeId === s.id) setActiveId(next[0]?.id ?? null);
                                            return next;
                                          });
                                        }}
                                        className="hidden text-zinc-500 hover:text-rose-400 group-hover:inline-flex"
                                        aria-label="Close session"
                                      >
                                        <X size={10} />
                                      </button>
                                    )}
                                  </span>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-3">
                  {groupedSessions.map(([cwd, list]) => (
                    <div key={cwd}>
                      <div className="mb-1 flex items-center justify-between px-2 text-[10.5px] font-medium text-zinc-500">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <Folder size={11} className="shrink-0" />
                          <span className="truncate">{folderLabel(cwd)}</span>
                        </span>
                        <span className="font-mono text-[9.5px] text-zinc-600">{list.length}</span>
                      </div>
                      <div className="space-y-0.5">
                        {list.map((s) => {
                          const active = s.id === activeId;
                          const meta = PROVIDER_META[s.provider];
                          const isRenaming = renamingId === s.id;
                          return (
                            <div
                              key={s.id}
                              onClick={() => {
                                if (!isRenaming) setActiveId(s.id);
                              }}
                              onDoubleClick={() => {
                                setRenamingId(s.id);
                                setRenameDraft(s.title);
                              }}
                              className={`group flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] transition ${
                                active
                                  ? "bg-zinc-800/90 text-zinc-100"
                                  : "text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200"
                              }`}
                            >
                              {s.status === "running" ? (
                                <Loader2 size={11} className="shrink-0 animate-spin text-accent-400" />
                              ) : (
                                <span
                                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                    s.status === "error" ? "bg-amber-400" : meta.dot
                                  }`}
                                />
                              )}
                              {isRenaming ? (
                                <input
                                  autoFocus
                                  value={renameDraft}
                                  onChange={(e) => setRenameDraft(e.target.value)}
                                  onBlur={() => {
                                    const trimmed = renameDraft.trim();
                                    if (trimmed) {
                                      setSessions((prev) =>
                                        prev.map((x) =>
                                          x.id === s.id ? { ...x, title: trimmed } : x
                                        )
                                      );
                                    }
                                    setRenamingId(null);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                                    if (e.key === "Escape") setRenamingId(null);
                                  }}
                                  onClick={(e) => e.stopPropagation()}
                                  className="min-w-0 flex-1 rounded bg-zinc-950 px-1.5 py-0.5 text-[11.5px] text-zinc-100 outline-none ring-1 ring-accent-500/60"
                                />
                              ) : (
                                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                              )}
                              {!isRenaming && (
                                <span className="shrink-0 font-mono text-[9.5px] text-zinc-600 group-hover:hidden">
                                  {relativeTime(s.updatedAt ?? s.createdAt)}
                                </span>
                              )}
                              {sessions.length > 1 && !isRenaming && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    invoke("stop_session", { sessionId: s.id }).catch(() => {});
                                    setSessions((prev) => {
                                      const next = prev.filter((x) => x.id !== s.id);
                                      if (activeId === s.id) setActiveId(next[0]?.id ?? null);
                                      return next;
                                    });
                                  }}
                                  className="hidden text-zinc-500 transition hover:text-rose-400 group-hover:inline-flex"
                                  aria-label="Close session"
                                >
                                  <X size={11} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {filteredSessions.length === 0 && (
                <div className="px-3 py-8 text-center text-[11px] text-zinc-500">
                  No matching sessions
                </div>
              )}
            </div>

            {/* Clean Bottom Workspace + Nav */}
            <div className="border-t border-zinc-800/70 p-2 space-y-1 text-[11.5px]">
              {activeSession && (
                <div className="flex items-center gap-1 px-1 pb-1">
                  <button
                    onClick={async () => {
                      const picked = await invoke<string | null>("pick_folder", {
                        title: "Select Workspace Folder",
                      });
                      if (picked) updateActiveSession({ cwd: picked });
                    }}
                    className="flex flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                    title={activeSession.cwd}
                  >
                    <FolderOpen size={12} /> <span className="truncate">{folderLabel(activeSession.cwd)}</span>
                  </button>
                  <button
                    onClick={isolateInWorktree}
                    className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800/60 hover:text-accent-300"
                    title="Isolate session in new git worktree"
                  >
                    <GitBranch size={12} />
                  </button>
                </div>
              )}
              <button
                onClick={() => setOverlay((o) => (o === "accounts" ? "none" : "accounts"))}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
                  overlay === "accounts"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                }`}
              >
                <Users size={13} /> Accounts
              </button>
              <button
                onClick={() => setOverlay((o) => (o === "guide" ? "none" : "guide"))}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
                  overlay === "guide"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                }`}
              >
                <BookOpen size={13} /> Prompts & Guide
              </button>
              <button
                onClick={() => setOverlay((o) => (o === "settings" ? "none" : "settings"))}
                className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 transition ${
                  overlay === "settings"
                    ? "bg-zinc-800 text-zinc-100"
                    : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
                }`}
              >
                <Settings size={13} /> Settings
              </button>
            </div>
          </aside>
        )}

        {/* Center Airy Reading Column & Floating Pill Composer */}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-950">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            {!activeSession || activeSession.messages.length === 0 ? (
              <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center text-center">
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
              </div>
            ) : (
              <div className="mx-auto max-w-[740px] space-y-6">
                {activeSession.messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex flex-col items-end gap-1.5">
                      {m.attachments && m.attachments.length > 0 && (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {m.attachments.map((a) => (
                            <span
                              key={a}
                              className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2.5 py-0.5 font-mono text-[10px] text-zinc-300 ring-1 ring-zinc-800"
                            >
                              <Paperclip size={9} /> {a.split(/[\\/]/).pop()}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-4 py-2.5 text-[13px] leading-relaxed text-zinc-100 ring-1 ring-zinc-800/80">
                        {m.text}
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="space-y-2.5 text-[13px] leading-relaxed text-zinc-200">
                      {/* Clean borderless activity rows */}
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
                        <div className="space-y-1">
                          {m.tools.map((t, i) => (
                            <div
                              key={i}
                              className="flex items-center gap-2 font-mono text-[11px] text-zinc-400"
                            >
                              <Wrench size={10} className="shrink-0 text-zinc-600" />
                              <span className="font-medium text-zinc-300">{t.name}</span>
                              <span className="truncate text-zinc-500">{t.input}</span>
                            </div>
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
                              invoke("launch_login", { provider: activeSession.provider })
                                .then(() =>
                                  notify(
                                    `Opened ${PROVIDER_META[activeSession.provider].label} login terminal`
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
                              {PROVIDER_META[activeSession.provider].label} CLI isn’t set up yet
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
                                      `Installing ${PROVIDER_META[activeSession.provider].label}… click Re-detect once complete.`
                                    )
                                  )
                                  .catch((e) => notify(String(e)))
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-accent-500"
                            >
                              <Download size={11} /> Install{" "}
                              {PROVIDER_META[activeSession.provider].label}
                            </button>
                            <button
                              onClick={async () => {
                                const picked = await invoke<string | null>("pick_binary_file", {
                                  title: `Locate ${PROVIDER_META[activeSession.provider].label} binary`,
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
                              onClick={() => {
                                redetect();
                                notify("Re-detecting installed CLIs & models…");
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
                            >
                              <RefreshCw size={11} /> Re-detect
                            </button>
                          </div>
                        </div>
                      ) : m.error ? (
                        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
                          {m.text}
                        </div>
                      ) : m.text ? (
                        <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-6 text-zinc-200">
                          {m.text}
                        </pre>
                      ) : activeSession.status === "running" ? (
                        <div className="inline-flex items-center gap-2 text-xs text-zinc-500">
                          <Loader2 size={12} className="animate-spin text-accent-400" />
                          Working…
                        </div>
                      ) : null}

                      {/* Per-response telemetry strip (duration, tokens, model, copy) */}
                      {(m.durationMs != null ||
                        m.inputTokens != null ||
                        m.outputTokens != null ||
                        (m.text && !m.error) ||
                        (activeSession.status === "running" && m.id === activeSession.messages[activeSession.messages.length - 1]?.id)) && (
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 font-mono text-[10px] text-zinc-500">
                          {m.durationMs != null ? (
                            <span>{(m.durationMs / 1000).toFixed(1)}s</span>
                          ) : m.startedAt &&
                            activeSession.status === "running" &&
                            m.id === activeSession.messages[activeSession.messages.length - 1]?.id ? (
                            <span className="text-accent-400">
                              {Math.max(0, (tickNow - m.startedAt) / 1000).toFixed(1)}s
                            </span>
                          ) : null}
                          {((m.inputTokens ?? 0) > 0 || (m.outputTokens ?? 0) > 0) && (
                            <span>
                              ↑ {(m.inputTokens ?? 0).toLocaleString()} ↓{" "}
                              {(m.outputTokens ?? 0).toLocaleString()}
                              <span className="text-zinc-600">
                                {" "}
                                ({((m.inputTokens ?? 0) + (m.outputTokens ?? 0)).toLocaleString()} tok)
                              </span>
                            </span>
                          )}
                          {m.model && (
                            <span className="truncate text-zinc-600">
                              {formatModelName(m.model)}
                            </span>
                          )}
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

          {/* Floating Rounded Pill Composer */}
          {activeSession && (
            <div className="shrink-0 px-6 pb-4 pt-2">
              <div className="mx-auto max-w-[740px]">
                {/* Queued prompts pill strip */}
                {activeSession.queue.length > 0 && (
                  <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1 text-[11px]">
                    <span className="text-amber-300">Queued:</span>
                    {activeSession.queue.map((q) => (
                      <span
                        key={q.id}
                        className="inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-2.5 py-0.5 text-zinc-200 ring-1 ring-zinc-800"
                      >
                        <span className="max-w-[200px] truncate">{q.text}</span>
                        <button
                          onClick={() =>
                            updateActiveSession({
                              queue: activeSession.queue.filter((x) => x.id !== q.id),
                            })
                          }
                          className="text-zinc-500 hover:text-rose-400"
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="rounded-2xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 shadow-2xl focus-within:border-zinc-600">
                  {attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {attachments.map((a) => (
                        <span
                          key={a}
                          className="inline-flex items-center gap-1 rounded-full bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-accent-300 ring-1 ring-zinc-800"
                        >
                          <Paperclip size={9} /> {a.split(/[\\/]/).pop()}
                          <button
                            onClick={() => setAttachments((p) => p.filter((x) => x !== a))}
                            className="text-zinc-500 hover:text-rose-400"
                          >
                            <X size={9} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <textarea
                    rows={2}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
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
                    placeholder={`Ask ${PROVIDER_META[activeSession.provider].label} anything…`}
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

                      {/* Provider picker pill */}
                      <CustomSelect
                        ariaLabel="Agent provider"
                        placement="up"
                        value={activeSession.provider}
                        onChange={(v) => switchProvider(v as ProviderId)}
                        options={(["agy", "claude", "codex", "opencode"] as ProviderId[]).map(
                          (pid) => {
                            const st = agents.find((a) => a.id === pid);
                            return {
                              value: pid,
                              label: PROVIDER_META[pid].label,
                              badge: st?.installed ? "Ready" : "Missing",
                            };
                          }
                        )}
                      />

                      {/* Model pill (grouped & user-curated) */}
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
                          const aname = PROVIDER_META[aid].label;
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
                          // Always keep current model selectable even if hidden
                          if (!opts.some((o) => o.value === activeSession.model)) {
                            opts.unshift({
                              value: activeSession.model,
                              label: formatModelName(activeSession.model),
                              sub: activeSession.model.includes("/") ? activeSession.model : undefined,
                              group: undefined,
                            });
                          }
                          return opts;
                        })()}
                      />

                      {/* Effort pill */}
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

                      {/* Permission pill */}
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
                            { value: "auto-edit", label: "Auto-Edit", sub: "Edit files without asking" },
                            { value: "full-auto", label: "Full Auto", sub: "Unrestricted execution" },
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
                        <span className="font-mono text-[10px] text-zinc-500">
                          {totalTokens.toLocaleString()} tok
                        </span>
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

        {/* Right Collapsible Inspector */}
        {inspectorOpen && activeSession && (
          <aside className="flex w-72 shrink-0 flex-col border-l border-zinc-800/70 bg-zinc-900/40 text-xs">
            <div className="flex shrink-0 border-b border-zinc-800/80 text-[10.5px]">
              {(
                [
                  ["files", "Files", FolderGit2],
                  ["thoughts", "Think", Brain],
                  ["tools", "Tools", Wrench],
                  ["tokens", "Usage", Coins],
                ] as const
              ).map(([id, lbl, Icon]) => (
                <button
                  key={id}
                  onClick={() => setInspectorTab(id)}
                  className={`flex flex-1 items-center justify-center gap-1 border-b-2 py-2 font-medium transition ${
                    inspectorTab === id
                      ? "border-accent-500 text-zinc-100"
                      : "border-transparent text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  <Icon size={11} /> {lbl}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {inspectorTab === "files" && (
                <div className="space-y-3">
                  {/* OpenCode-style quick action cards */}
                  <div className="space-y-1.5">
                    {[
                      {
                        label: "Review in PushPull",
                        keys: "CTRL ALT R",
                        icon: FolderGit2,
                        run: () =>
                          invoke("open_target", { target: activeSession.cwd, kind: "pushpull" }).catch(
                            (e) => notify(String(e))
                          ),
                      },
                      {
                        label: "Terminal",
                        keys: "CTRL ALT T",
                        icon: Terminal,
                        run: () =>
                          invoke("open_target", { target: activeSession.cwd, kind: "terminal" }).catch(
                            (e) => notify(String(e))
                          ),
                      },
                      {
                        label: "New Worktree",
                        keys: "CTRL ALT W",
                        icon: GitBranch,
                        run: isolateInWorktree,
                      },
                    ].map((a) => {
                      const Icon = a.icon;
                      return (
                        <button
                          key={a.label}
                          onClick={a.run}
                          className="flex w-full items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/80 px-2.5 py-2 text-[11px] text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100"
                        >
                          <span className="flex items-center gap-2">
                            <Icon size={12} className="text-zinc-500" />
                            {a.label}
                          </span>
                          <kbd className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[9px] text-zinc-500">
                            {a.keys}
                          </kbd>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="font-medium text-zinc-300">
                      Changed ({changedFiles.length})
                    </span>
                    <button
                      onClick={() =>
                        invoke("open_target", { target: activeSession.cwd, kind: "pushpull" })
                      }
                      className="text-[10.5px] text-accent-400 hover:underline"
                    >
                      PushPull ↗
                    </button>
                  </div>
                  {changedFiles.length === 0 ? (
                    <div className="text-zinc-500">Clean working tree.</div>
                  ) : (
                    <div className="space-y-1 font-mono text-[10.5px]">
                      {changedFiles.map((f) => (
                        <div key={f} className="truncate rounded bg-zinc-950 px-2 py-1 text-zinc-300">
                          {f}
                        </div>
                      ))}
                    </div>
                  )}
                  {diffStat && (
                    <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-zinc-950 p-2 font-mono text-[10px] text-zinc-400">
                      {diffStat}
                    </pre>
                  )}
                </div>
              )}

              {inspectorTab === "thoughts" &&
                (allThoughts.length === 0 ? (
                  <div className="text-zinc-500">No reasoning yet.</div>
                ) : (
                  <div className="space-y-2">
                    {allThoughts.map((t, i) => (
                      <pre
                        key={i}
                        className="whitespace-pre-wrap rounded-lg bg-zinc-950 p-2.5 font-mono text-[10.5px] text-zinc-300"
                      >
                        {t}
                      </pre>
                    ))}
                  </div>
                ))}

              {inspectorTab === "tools" &&
                (allTools.length === 0 ? (
                  <div className="text-zinc-500">No tool calls yet.</div>
                ) : (
                  <div className="space-y-1.5">
                    {allTools.map((t, i) => (
                      <div key={i} className="rounded-lg bg-zinc-950 p-2">
                        <div className="font-mono text-[10.5px] font-semibold text-accent-300">
                          {t.name}
                        </div>
                        <pre className="mt-0.5 max-h-20 overflow-auto whitespace-pre-wrap font-mono text-[10px] text-zinc-500">
                          {t.input}
                        </pre>
                      </div>
                    ))}
                  </div>
                ))}

              {inspectorTab === "tokens" && (
                <div className="space-y-1.5">
                  {[
                    ["Input", activeSession.inputTokens.toLocaleString()],
                    ["Output", activeSession.outputTokens.toLocaleString()],
                    ["Total", totalTokens.toLocaleString()],
                    [
                      "Last turn",
                      activeSession.lastDurationMs > 0
                        ? `${(activeSession.lastDurationMs / 1000).toFixed(1)}s`
                        : "—",
                    ],
                  ].map(([k, v]) => (
                    <div
                      key={k}
                      className="flex items-center justify-between rounded-lg bg-zinc-950 px-3 py-2"
                    >
                      <span className="text-zinc-400">{k}</span>
                      <span className="font-mono font-semibold text-zinc-100">{v}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Full-Screen Views */}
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
          sendKey={sendKey}
          onSendKeyChange={setSendKey}
          queueBehavior={queueBehavior}
          onQueueBehaviorChange={setQueueBehavior}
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
                <span className={`h-1.5 w-1.5 rounded-full ${PROVIDER_META[activeSession.provider].dot}`} />
                {PROVIDER_META[activeSession.provider].label}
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
          {activeSession?.status === "running" && (
            <span className="flex items-center gap-1 text-accent-300">
              <Loader2 size={10} className="animate-spin" /> Working…
            </span>
          )}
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

      {toast && (
        <div className="fixed bottom-8 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-zinc-700 bg-zinc-900 px-4 py-1.5 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}

      <TooltipHost />
    </div>
  );
}
