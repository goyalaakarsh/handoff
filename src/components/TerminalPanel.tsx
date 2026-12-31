import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ILink } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  Eraser,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  Search,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { copyText, readText } from "../clipboard";
import { getCurrentZoom } from "../zoom";
import {
  DEFAULT_TERMINAL_H,
  MAX_TERMINAL_H,
  MIN_TERMINAL_H,
} from "../hooks/useLayoutBudget";

export interface ShellProfile {
  id: string;
  label: string;
  program: string;
  args: string[];
  is_posix: boolean;
}

interface PtySpawnResult {
  tab_id: string;
  shell: ShellProfile;
  cwd: string;
}

interface PtyExitPayload {
  tab_id: string;
  code?: number | null;
  reason?: string;
}

/** A terminal lives in one of at most two side-by-side panes. */
type Pane = 0 | 1;

interface TabItem {
  id: string;
  label: string;
  customName?: boolean;
  cwd: string;
  shell: ShellProfile;
  pane: Pane;
  exited?: boolean;
  exitCode?: number | null;
  exitReason?: string;
  hasActivity?: boolean;
  bellFlash?: boolean;
  cols?: number;
  rows?: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  tabId: string;
}

export interface TerminalPrefs {
  shellId?: string;
  fontSize?: number;
  cursorStyle?: "bar" | "block" | "underline";
  cursorBlink?: boolean;
  scrollback?: number;
  lineHeight?: number;
  copyOnSelect?: boolean;
}

interface Props {
  cwd: string;
  fontFamily?: string;
  terminalPrefs?: TerminalPrefs;
  pendingCommand?: { id: number; command: string } | null;
  onPendingConsumed?: () => void;
  onOpenFile?: (path: string, line?: number) => void;
  maxAllowedHeight?: number;
  onClose: () => void;
}

const DEFAULT_FONT_SIZE = 12.5;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 20;

const SHELL_PREF_KEY = "ho_terminal_shell_v1";
const FONT_SIZE_KEY = "ho_terminal_fontsize_v1";

function heightStorageKey(cwd: string): string {
  const clean = cwd.trim().toLowerCase().replace(/[\\/]+$/, "");
  return clean ? `ho_terminal_h_v1:${clean}` : "ho_terminal_h_v1";
}

function loadSavedHeight(cwd: string): number {
  try {
    const raw =
      localStorage.getItem(heightStorageKey(cwd)) ??
      localStorage.getItem("ho_terminal_h_v1");
    const n = parseInt(raw || String(DEFAULT_TERMINAL_H), 10);
    return Number.isFinite(n)
      ? Math.min(MAX_TERMINAL_H, Math.max(MIN_TERMINAL_H, n))
      : DEFAULT_TERMINAL_H;
  } catch {
    return DEFAULT_TERMINAL_H;
  }
}

function saveHeight(cwd: string, h: number) {
  try {
    const val = String(Math.round(h));
    localStorage.setItem(heightStorageKey(cwd), val);
    localStorage.setItem("ho_terminal_h_v1", val);
  } catch {
    /* ignore */
  }
}

function getAccentRgb(): string {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue("--color-accent-500")
    .trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
    const r = parseInt(raw.slice(1, 3), 16);
    const g = parseInt(raw.slice(3, 5), 16);
    const b = parseInt(raw.slice(5, 7), 16);
    return `${r}, ${g}, ${b}`;
  }
  return "5, 168, 100";
}

function getTermTheme() {
  const isLight =
    document.documentElement.getAttribute("data-theme") === "light";
  const rgb = getAccentRgb();
  if (isLight) {
    return {
      background: "#f7f7f8",
      foreground: "#111114",
      cursor: `rgb(${rgb})`,
      cursorAccent: "#f7f7f8",
      selectionBackground: `rgba(${rgb}, 0.24)`,
      selectionInactiveBackground: `rgba(${rgb}, 0.12)`,
      black: "#27272a",
      red: "#be123c",
      green: "#047857",
      yellow: "#b45309",
      blue: "#1d4ed8",
      magenta: "#7e22ce",
      cyan: "#0e7490",
      white: "#52525b",
      brightBlack: "#686872",
      brightRed: "#e11d48",
      brightGreen: "#059669",
      brightYellow: "#d97706",
      brightBlue: "#2563eb",
      brightMagenta: "#9333ea",
      brightCyan: "#0891b2",
      brightWhite: "#111114",
    };
  }
  return {
    background: "#141416",
    foreground: "#e3e3e8",
    cursor: `rgb(${rgb})`,
    cursorAccent: "#141416",
    selectionBackground: `rgba(${rgb}, 0.30)`,
    selectionInactiveBackground: `rgba(${rgb}, 0.15)`,
    black: "#28282e",
    red: "#fb7185",
    green: "#34d399",
    yellow: "#fbbf24",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#cbcbd2",
    brightBlack: "#686872",
    brightRed: "#fda4af",
    brightGreen: "#6ee7b7",
    brightYellow: "#fcd34d",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#f2f2f5",
  };
}

function estimateGridSize(
  host: HTMLDivElement | null,
  fontSize: number,
  fontStack: string,
  lineHeight: number
): { cols: number; rows: number } {
  if (!host) return { cols: 100, rows: 14 };
  const rect = host.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return { cols: 100, rows: 14 };
  // Measure the real advance width instead of guessing `0.6em`, and use the
  // same ceil() xterm applies, so the shell is born at the right size and the
  // first prompt never has to reflow.
  let charW = fontSize * 0.6;
  const lineH = Math.ceil(fontSize * lineHeight);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.font = `${fontSize}px ${fontStack}`;
      const w = ctx.measureText("WWWWWWWWWW").width / 10;
      if (Number.isFinite(w) && w > 0) charW = w;
    }
  } catch {
    /* fall back to the 0.6em estimate */
  }
  const padX = 12; // px-1.5 on both sides
  const padY = 8; // py-1 on both sides
  const cols = Math.max(20, Math.min(400, Math.floor((rect.width - padX) / charW)));
  const rows = Math.max(6, Math.min(160, Math.floor((rect.height - padY) / lineH)));
  return { cols, rows };
}

function parseOsc7Cwd(data: string): string | null {
  // Format: file://hostname/C:/Users/... or file:///home/user/...
  if (!data.startsWith("file://")) return null;
  try {
    const url = new URL(data);
    let path = decodeURIComponent(url.pathname);
    // Windows drive letter: /C:/foo -> C:\foo
    if (/^\/[A-Za-z]:/.test(path)) {
      path = path.slice(1).replace(/\//g, "\\");
    }
    return path || null;
  } catch {
    return null;
  }
}

function looksPosixOnly(cmd: string): boolean {
  return /(?:^|[;&|]\s*)(?:export\s+\w+=|mkdir\s+-p\b|rm\s+-rf?\b|ls\s+-[a-zA-Z]*l|\w+=\S+\s+\S+)/.test(
    cmd
  );
}

function resolveRelativePath(baseCwd: string, raw: string): string {
  const cleaned = raw.trim();
  if (/^[A-Za-z]:[\\/]/.test(cleaned) || cleaned.startsWith("/")) {
    return cleaned;
  }
  const sep = baseCwd.includes("\\") ? "\\" : "/";
  const base = baseCwd.replace(/[\\/]+$/, "");
  const rel = cleaned.replace(/^\.[\\/]/, "").replace(/[\\/]+/g, sep);
  return base ? `${base}${sep}${rel}` : rel;
}

const FILE_LINK_RE =
  /((?:[A-Za-z]:[\\/][^\s"'`<>|*?()[\]]+|\.{1,2}[\\/][^\s"'`<>|*?()[\]]+|[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+)(?::(\d+)(?::(\d+))?)?)/g;

interface TermEntry {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
}

export const TerminalPanel: React.FC<Props> = ({
  cwd,
  fontFamily,
  terminalPrefs,
  pendingCommand,
  onPendingConsumed,
  onOpenFile,
  maxAllowedHeight = MAX_TERMINAL_H,
  onClose,
}) => {
  const [tabs, setTabs] = useState<TabItem[]>([]);
  /** Which tab is showing in each pane (index = pane). */
  const [paneActive, setPaneActive] = useState<[string | null, string | null]>([null, null]);
  /** Which pane currently owns keyboard focus. */
  const [focusedPane, setFocusedPane] = useState<Pane>(0);
  const activeTabId = paneActive[focusedPane];
  const [splitOpen, setSplitOpenState] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [shells, setShells] = useState<ShellProfile[]>([]);
  const [defaultShellId, setDefaultShellId] = useState<string>(() => {
    if (terminalPrefs?.shellId) return terminalPrefs.shellId;
    try {
      return localStorage.getItem(SHELL_PREF_KEY) || "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    if (terminalPrefs?.shellId !== undefined) {
      setDefaultShellId(terminalPrefs.shellId);
    }
  }, [terminalPrefs?.shellId]);
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    if (typeof terminalPrefs?.fontSize === "number") return terminalPrefs.fontSize;
    try {
      const n = parseFloat(localStorage.getItem(FONT_SIZE_KEY) || String(DEFAULT_FONT_SIZE));
      return Number.isFinite(n)
        ? Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, n))
        : DEFAULT_FONT_SIZE;
    } catch {
      return DEFAULT_FONT_SIZE;
    }
  });
  useEffect(() => {
    if (typeof terminalPrefs?.fontSize === "number") {
      setFontSize(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, terminalPrefs.fontSize)));
    }
  }, [terminalPrefs?.fontSize]);
  const [panelHeight, setPanelHeight] = useState<number>(() => loadSavedHeight(cwd));
  const [maximized, setMaximized] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCase, setSearchCase] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const effectiveHeight = maximized
    ? maxAllowedHeight
    : Math.min(maxAllowedHeight, Math.max(MIN_TERMINAL_H, panelHeight));

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const paneHostRefs = useRef<(HTMLDivElement | null)[]>([null, null]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const shellMenuRef = useRef<HTMLDivElement | null>(null);
  const termsRef = useRef<Map<string, TermEntry>>(new Map());
  const spawnedIdsRef = useRef<Set<string>>(new Set());
  const tabCwdRef = useRef<Map<string, string>>(new Map());
  const tabsRef = useRef<TabItem[]>([]);
  const activeTabIdRef = useRef<string | null>(null);
  const paneActiveRef = useRef<[string | null, string | null]>([null, null]);
  const focusedPaneRef = useRef<Pane>(0);
  /** Mirrors `splitOpen` so callbacks can read it without a re-render. */
  const splitOpenRef = useRef(false);
  const counterRef = useRef(0);
  const initializedRef = useRef(false);
  const disposedRef = useRef(false);
  /** >0 while a `pty_spawn` is still in flight (prevents a 2nd shell). */
  const spawnInFlightRef = useRef(0);
  /** Commands handed over while the first shell is still coming up. */
  const queuedCmdsRef = useRef<string[]>([]);
  const consumedPendingIdRef = useRef<number | null>(null);
  const pendingOutputRef = useRef<Map<string, string>>(new Map());
  const flushRafRef = useRef<number | null>(null);
  const timeoutsRef = useRef<Set<number>>(new Set());
  const noticeTimerRef = useRef<number | null>(null);

  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  paneActiveRef.current = paneActive;
  focusedPaneRef.current = focusedPane;

  const setSplitOpen = useCallback((v: boolean) => {
    splitOpenRef.current = v;
    setSplitOpenState(v);
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4000);
  }, []);

  /**
   * Focus a tab, switching to the pane it lives in. `pane` may be supplied
   * when the tab has not been committed to `tabsRef` yet (fresh spawn).
   */
  const focusTab = useCallback((id: string | null, pane?: Pane) => {
    if (!id) return;
    const p: Pane =
      pane ?? (tabsRef.current.find((t) => t.id === id)?.pane ?? 0);
    setFocusedPane(p);
    setPaneActive((prev) =>
      prev[p] === id ? prev : p === 0 ? [id, prev[1]] : [prev[0], id]
    );
  }, []);

  // Load workspace-specific height when cwd changes
  useEffect(() => {
    setPanelHeight(loadSavedHeight(cwd));
  }, [cwd]);

  // Load available shell profiles
  useEffect(() => {
    let cancelled = false;
    invoke<ShellProfile[]>("pty_list_shells")
      .then((list) => {
        if (cancelled || !Array.isArray(list)) return;
        setShells(list);
        if (list.length > 0 && !defaultShellId) {
          setDefaultShellId(list[0].id);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [defaultShellId]);

  const scheduleTimeout = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timeoutsRef.current.delete(id);
      if (!disposedRef.current) fn();
    }, ms);
    timeoutsRef.current.add(id);
    return id;
  }, []);

  const closeTab = useCallback((tabId: string) => {
    spawnedIdsRef.current.delete(tabId);
    tabCwdRef.current.delete(tabId);
    pendingOutputRef.current.delete(tabId);
    invoke("pty_kill", { tabId }).catch(() => {});
    const inst = termsRef.current.get(tabId);
    if (inst) {
      inst.term.dispose();
      inst.el.remove();
      termsRef.current.delete(tabId);
    }
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === tabId);
      const closingPane: Pane = prev[idx]?.pane ?? 0;
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabIdRef.current === tabId) {
        // Stay inside the pane that lost the tab when it still has siblings.
        const siblings = next.filter((t) => t.pane === closingPane);
        const pick =
          siblings[Math.min(Math.max(idx, 0), siblings.length - 1)]?.id ??
          next[0]?.id ??
          null;
        focusTab(pick, closingPane);
      }
      return next;
    });
  }, [focusTab]);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const cycleTab = useCallback((delta: number) => {
    const pane = focusedPaneRef.current;
    const list = tabsRef.current.filter((t) => t.pane === pane);
    if (list.length < 2) return;
    const cur = list.findIndex((t) => t.id === activeTabIdRef.current);
    const next = (cur + delta + list.length) % list.length;
    focusTab(list[next].id, pane);
  }, [focusTab]);

  const attachTermInstance = useCallback(
    (tabId: string, initialCwd: string, shell: ShellProfile, pane: Pane = 0) => {
      const host = paneHostRefs.current[pane];
      if (!host || termsRef.current.has(tabId)) return termsRef.current.get(tabId);

      const el = document.createElement("div");
      el.className = "h-full w-full";
      el.dataset.termTabId = tabId;
      host.appendChild(el);

      const resolvedFont = fontFamily
        ? `'${fontFamily}', 'Geist Mono', ui-monospace, SFMono-Regular, monospace`
        : "'Geist Mono', ui-monospace, SFMono-Regular, monospace";

      const term = new Terminal({
        fontFamily: resolvedFont,
        fontSize,
        lineHeight: terminalPrefs?.lineHeight ?? 1.4,
        cursorBlink: terminalPrefs?.cursorBlink !== false,
        cursorStyle: terminalPrefs?.cursorStyle ?? "bar",
        cursorWidth: 2,
        cursorInactiveStyle: "outline",
        scrollback: terminalPrefs?.scrollback ?? 10000,
        smoothScrollDuration: 60,
        allowProposedApi: true,
        theme: getTermTheme(),
      });

      const fit = new FitAddon();
      const search = new SearchAddon();
      const unicode11 = new Unicode11Addon();

      term.loadAddon(fit);
      term.loadAddon(search);
      term.loadAddon(unicode11);
      term.unicode.activeVersion = "11";
      term.loadAddon(
        new WebLinksAddon((_ev, uri) => {
          invoke("open_target", { target: uri, kind: "browser" }).catch(() => {});
        })
      );

      // Real file path link provider with line:col and existence check
      if (onOpenFile) {
        term.registerLinkProvider({
          provideLinks(lineNumber, callback) {
            const line = term.buffer.active.getLine(lineNumber - 1);
            if (!line) {
              callback(undefined);
              return;
            }
            const text = line.translateToString(true);
            const links: ILink[] = [];
            FILE_LINK_RE.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = FILE_LINK_RE.exec(text)) !== null) {
              const fullMatch = m[1];
              const lineNo = m[2] ? parseInt(m[2], 10) : undefined;
              const startCol = m.index + 1;
              const endCol = m.index + fullMatch.length;
              // Strip trailing :line:col for filesystem check
              const rawPath = fullMatch.replace(/:\d+(?::\d+)?$/, "");
              if (!rawPath || /^https?:\/\//i.test(rawPath)) continue;
              const curCwd = tabCwdRef.current.get(tabId) || initialCwd;
              const resolved = resolveRelativePath(curCwd, rawPath);
              links.push({
                range: {
                  start: { x: startCol, y: lineNumber },
                  end: { x: endCol, y: lineNumber },
                },
                text: fullMatch,
                activate: async () => {
                  try {
                    const exists = await invoke<boolean>("pty_path_exists", {
                      path: resolved,
                    });
                    if (exists) {
                      onOpenFile(resolved, lineNo);
                    } else {
                      showNotice(`Path not found: ${rawPath}`);
                    }
                  } catch {
                    showNotice(`Could not open: ${rawPath}`);
                  }
                },
              });
            }
            callback(links.length > 0 ? links : undefined);
          },
        });
      }

      // OSC 0 / 2: window title tracking
      const onTitle = (title: string) => {
        const clean = title.trim();
        if (!clean) return;
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId && !t.customName ? { ...t, label: clean } : t))
        );
      };
      term.parser.registerOscHandler(0, (data) => {
        onTitle(data);
        return true;
      });
      term.parser.registerOscHandler(2, (data) => {
        onTitle(data);
        return true;
      });

      // OSC 7: live cwd tracking
      term.parser.registerOscHandler(7, (data) => {
        const nextCwd = parseOsc7Cwd(data);
        if (nextCwd) {
          tabCwdRef.current.set(tabId, nextCwd);
          setTabs((prev) =>
            prev.map((t) => (t.id === tabId ? { ...t, cwd: nextCwd } : t))
          );
        }
        return true;
      });

      // Visual bell flash
      term.onBell(() => {
        setTabs((prev) =>
          prev.map((t) => (t.id === tabId ? { ...t, bellFlash: true } : t))
        );
        scheduleTimeout(() => {
          setTabs((prev) =>
            prev.map((t) => (t.id === tabId ? { ...t, bellFlash: false } : t))
          );
        }, 650);
      });

      term.open(el);

      // Hardware-accelerated renderer. Falls back to the canvas renderer when
      // WebGL is unavailable (GPU-blocked / headless WebView2).
      try {
        term.loadAddon(new WebglAddon());
      } catch {
        /* keep the default renderer */
      }

      // Clean custom key handler:
      // - Ctrl+C copies selection AND clears it so next Ctrl+C sends SIGINT
      // - Ctrl+V is NOT intercepted so xterm handles native/bracketed paste exactly once!
      // - Ctrl+Shift+C copies selection; Ctrl+Shift+V pastes via term.paste()
      // - Terminal tab shortcuts (Ctrl+Shift+T/W/F, Ctrl+PgUp/PgDn)
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        const ctrl = ev.ctrlKey || ev.metaKey;
        const key = ev.key.toLowerCase();

        // Copy if selection exists (clear selection so next Ctrl+C interrupts)
        if (ctrl && !ev.shiftKey && key === "c" && term.hasSelection()) {
          copyText(term.getSelection());
          term.clearSelection();
          ev.preventDefault();
          return false;
        }
        if (ctrl && ev.shiftKey && key === "c") {
          if (term.hasSelection()) {
            copyText(term.getSelection());
          }
          ev.preventDefault();
          return false;
        }
        if (ctrl && ev.shiftKey && key === "v") {
          ev.preventDefault();
          readText().then((txt) => {
            if (txt) term.paste(txt);
          });
          return false;
        }
        if (ctrl && !ev.shiftKey && !ev.altKey && key === "f") {
          // xterm would swallow Ctrl+F as an ASCII control byte with no search
          // behind it — give it a real meaning inside the terminal.
          ev.preventDefault();
          openSearch();
          return false;
        }
        if (ctrl && ev.shiftKey && key === "f") {
          ev.preventDefault();
          openSearch();
          return false;
        }
        if (ctrl && ev.shiftKey && key === "t") {
          ev.preventDefault();
          // Custom event avoids a stale closure over `createTab`
          el.dispatchEvent(new CustomEvent("ho-term-new-tab", { bubbles: true }));
          return false;
        }
        if (ctrl && ev.key === "\\") {
          // Toggle the side-by-side split
          ev.preventDefault();
          el.dispatchEvent(new CustomEvent("ho-term-split", { bubbles: true }));
          return false;
        }
        if (ctrl && ev.shiftKey && key === "w") {
          ev.preventDefault();
          closeTab(tabId);
          return false;
        }
        if (ctrl && ev.key === "PageUp") {
          ev.preventDefault();
          cycleTab(-1);
          return false;
        }
        if (ctrl && ev.key === "PageDown") {
          ev.preventDefault();
          cycleTab(1);
          return false;
        }
        // Let Ctrl+` bubble to App toggle
        if (ctrl && ev.key === "`") {
          return false;
        }
        return true;
      });

      // Right-click custom context menu
      el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        setContextMenu({ x: ev.clientX, y: ev.clientY, tabId });
      });

      // Copy-on-select: wait for mouse-up so a drag never clobbers the
      // clipboard with a half-finished selection.
      if (terminalPrefs?.copyOnSelect) {
        el.addEventListener(
          "mouseup",
          () => {
            const sel = term.getSelection();
            if (sel) copyText(sel);
          },
          true
        );
      }

      // Middle-click paste (suppress the browser autoscroll first).
      el.addEventListener(
        "mousedown",
        (ev) => {
          if (ev.button === 1) ev.preventDefault();
        },
        true
      );
      el.addEventListener(
        "auxclick",
        (ev) => {
          if (ev.button !== 1) return;
          ev.preventDefault();
          readText().then((txt) => {
            if (txt) term.paste(txt);
          });
        },
        true
      );

      // Only send input if shell is still alive
      term.onData((data) => {
        const cur = tabsRef.current.find((t) => t.id === tabId);
        if (cur?.exited) return;
        invoke("pty_write", { tabId, data }).catch(() => {});
      });

      try {
        fit.fit();
      } catch {
        /* ignore */
      }

      const entry: TermEntry = { term, fit, search, el };
      termsRef.current.set(tabId, entry);
      // Store initial shell metadata on tab ref
      tabCwdRef.current.set(tabId, initialCwd);
      void shell;
      return entry;
    },
    [fontFamily, fontSize, onOpenFile, showNotice, scheduleTimeout, openSearch, closeTab, cycleTab]
  );

  const createTab = useCallback(
    async (opts?: { initialCmd?: string; shellId?: string; cwdOverride?: string; replaceTabId?: string; pane?: Pane }) => {
      spawnInFlightRef.current += 1;
      // Tabs land in the focused pane; a split opened just now targets pane 1.
      const pane: Pane =
        opts?.pane ??
        (opts?.replaceTabId
          ? tabsRef.current.find((t) => t.id === opts.replaceTabId)?.pane
          : undefined) ??
        (splitOpenRef.current ? focusedPaneRef.current : 0);
      const targetCwd =
        opts?.cwdOverride ||
        (activeTabIdRef.current ? tabCwdRef.current.get(activeTabIdRef.current) : undefined) ||
        cwd;
      const chosenShellId = opts?.shellId || defaultShellId || undefined;
      const fontStack = fontFamily
        ? `'${fontFamily}', 'Geist Mono', ui-monospace, SFMono-Regular, monospace`
        : "'Geist Mono', ui-monospace, SFMono-Regular, monospace";
      const dims = estimateGridSize(
        paneHostRefs.current[pane],
        fontSize,
        fontStack,
        terminalPrefs?.lineHeight ?? 1.4
      );

      if (opts?.initialCmd && looksPosixOnly(opts.initialCmd)) {
        const matched = shells.find((s) => s.id === chosenShellId) ?? shells[0];
        if (matched && !matched.is_posix) {
          showNotice(`POSIX syntax detected in command — ${matched.label} may need conversion or Git Bash/WSL`);
        }
      }

      try {
        const res = await invoke<PtySpawnResult>("pty_spawn", {
          cwd: targetCwd,
          cols: dims.cols,
          rows: dims.rows,
          initialCmd: opts?.initialCmd ?? null,
          shellId: chosenShellId ?? null,
        });

        if (disposedRef.current) {
          invoke("pty_kill", { tabId: res.tab_id }).catch(() => {});
          return null;
        }

        spawnedIdsRef.current.add(res.tab_id);
        tabCwdRef.current.set(res.tab_id, res.cwd);
        counterRef.current += 1;

        const newTab: TabItem = {
          id: res.tab_id,
          label: `${res.shell.label} ${counterRef.current}`,
          cwd: res.cwd,
          shell: res.shell,
          pane,
          cols: dims.cols,
          rows: dims.rows,
        };

        if (opts?.replaceTabId) {
          const oldId = opts.replaceTabId;
          spawnedIdsRef.current.delete(oldId);
          tabCwdRef.current.delete(oldId);
          pendingOutputRef.current.delete(oldId);
          // Always release the previous PTY — "Restart" on a live shell must
          // not orphan its process tree.
          invoke("pty_kill", { tabId: oldId }).catch(() => {});
          const oldInst = termsRef.current.get(oldId);
          if (oldInst) {
            oldInst.term.dispose();
            oldInst.el.remove();
            termsRef.current.delete(oldId);
          }
          setTabs((prev) => prev.map((t) => (t.id === oldId ? newTab : t)));
        } else {
          setTabs((prev) => [...prev, newTab]);
        }
        focusTab(res.tab_id, pane);

        // Commands queued while this shell was starting up.
        const queuedCmds = queuedCmdsRef.current.splice(0);
        if (queuedCmds.length > 0) {
          invoke("pty_write", {
            tabId: res.tab_id,
            data: queuedCmds.map((c) => `${c}\r\n`).join(""),
          }).catch(() => {});
        }

        scheduleTimeout(() => {
          // The pane host may not be in the DOM yet right after a split opens.
          const tryAttach = (attempt: number) => {
            const inst = attachTermInstance(res.tab_id, res.cwd, res.shell, pane);
            if (!inst) {
              if (attempt < 40 && !disposedRef.current) {
                scheduleTimeout(() => tryAttach(attempt + 1), 50);
              }
              return;
            }
            // Flush any buffered output that arrived before attach
            const buffered = pendingOutputRef.current.get(res.tab_id);
            if (buffered) {
              pendingOutputRef.current.delete(res.tab_id);
              inst.term.write(buffered);
            }
            try {
              inst.fit.fit();
              const nextCols = inst.term.cols;
              const nextRows = inst.term.rows;
              if (nextCols !== dims.cols || nextRows !== dims.rows) {
                invoke("pty_resize", {
                  tabId: res.tab_id,
                  cols: nextCols,
                  rows: nextRows,
                }).catch(() => {});
              }
              setTabs((prev) =>
                prev.map((t) =>
                  t.id === res.tab_id ? { ...t, cols: nextCols, rows: nextRows } : t
                )
              );
              inst.term.focus();
            } catch {
              /* ignore */
            }
          };
          tryAttach(0);
        }, 0);

        return res.tab_id;
      } catch (e) {
        showNotice(`Failed to spawn shell: ${String(e)}`);
        return null;
      } finally {
        spawnInFlightRef.current = Math.max(0, spawnInFlightRef.current - 1);
      }
    },
    [cwd, defaultShellId, fontSize, fontFamily, terminalPrefs?.lineHeight, shells, showNotice, attachTermInstance, scheduleTimeout, focusTab]
  );

  /** Fold the right-hand pane back into pane 0 without killing any shell. */
  const closeSplit = useCallback(() => {
    setSplitOpen(false);
    const host0 = paneHostRefs.current[0];
    setTabs((prev) =>
      prev.some((t) => t.pane === 1)
        ? prev.map((t) => (t.pane === 1 ? { ...t, pane: 0 } : t))
        : prev
    );
    // Move the live xterm elements across so their scrollback survives.
    if (host0) {
      for (const [id, inst] of termsRef.current) {
        if (tabsRef.current.find((t) => t.id === id)?.pane === 1) {
          host0.appendChild(inst.el);
        }
      }
    }
    const alive = (id: string | null) =>
      id && tabsRef.current.some((t) => t.id === id) ? id : null;
    const fallback =
      alive(paneActiveRef.current[0]) ??
      alive(paneActiveRef.current[1]) ??
      tabsRef.current[0]?.id ??
      null;
    setPaneActive([fallback, null]);
    setFocusedPane(0);
  }, [setSplitOpen]);

  const toggleSplit = useCallback(() => {
    if (splitOpenRef.current) {
      closeSplit();
      return;
    }
    setSplitOpen(true);
    void createTab({ pane: 1 });
  }, [closeSplit, createTab, setSplitOpen]);

  // A split with no shells in it is not a split — fold it away.
  useEffect(() => {
    if (!splitOpen) return;
    if (spawnInFlightRef.current > 0) return;
    if (tabs.some((t) => t.pane === 1)) return;
    closeSplit();
  }, [splitOpen, tabs, closeSplit]);

  // Pane 1 must never keep a stale focus slot once the split is gone.
  useEffect(() => {
    if (splitOpen) return;
    setFocusedPane(0);
    setPaneActive((prev) => {
      const alive = (id: string | null) =>
        id && tabsRef.current.some((t) => t.id === id) ? id : null;
      const keep =
        alive(prev[0]) ?? alive(prev[1]) ?? tabsRef.current[0]?.id ?? null;
      return prev[1] === null && prev[0] === keep ? prev : [keep, null];
    });
  }, [splitOpen]);

  // Listen for the custom events dispatched from the xterm key handler
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onNew = () => createTab();
    const onSplit = () => toggleSplit();
    vp.addEventListener("ho-term-new-tab", onNew);
    vp.addEventListener("ho-term-split", onSplit);
    return () => {
      vp.removeEventListener("ho-term-new-tab", onNew);
      vp.removeEventListener("ho-term-split", onSplit);
    };
  }, [createTab, toggleSplit]);

  // Single initialization path on mount (fixes cold-start double-spawn race!)
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    const initialCmd = pendingCommand?.command;
    if (pendingCommand) {
      consumedPendingIdRef.current = pendingCommand.id;
      onPendingConsumed?.();
    }
    createTab({ initialCmd });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Never leave a dead panel: if the last tab is closed, bring a shell back.
  useEffect(() => {
    if (!initializedRef.current || disposedRef.current) return;
    if (tabs.length > 0) return;
    if (spawnInFlightRef.current > 0) return;
    createTab({ pane: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.length]);

  // Subsequent pending commands (when already mounted)
  useEffect(() => {
    if (!pendingCommand) return;
    if (consumedPendingIdRef.current === pendingCommand.id) return;
    consumedPendingIdRef.current = pendingCommand.id;

    const targetId = activeTabIdRef.current;
    const activeTab = tabsRef.current.find((t) => t.id === targetId);
    if (targetId && activeTab && !activeTab.exited) {
      if (looksPosixOnly(pendingCommand.command) && !activeTab.shell.is_posix) {
        showNotice(
          `POSIX syntax detected — ${activeTab.shell.label} may need conversion or Git Bash/WSL`
        );
      }
      invoke("pty_write", {
        tabId: targetId,
        data: `${pendingCommand.command}\r\n`,
      }).catch(() => {});
      termsRef.current.get(targetId)?.term.focus();
    } else if (spawnInFlightRef.current > 0) {
      // A shell is still coming up — hand the command over once it is ready
      // instead of racing it with a second spawn.
      queuedCmdsRef.current.push(pendingCommand.command);
    } else {
      createTab({ initialCmd: pendingCommand.command });
    }
    onPendingConsumed?.();
  }, [pendingCommand, createTab, onPendingConsumed, showNotice]);

  // Listen to PTY data & exit streams with rAF batching and leak-proof cleanup
  useEffect(() => {
    let unData: (() => void) | null = null;
    let unExit: (() => void) | null = null;
    let cancelled = false;

    const flushPendingOutput = () => {
      flushRafRef.current = null;
      if (disposedRef.current) return;
      for (const [tid, chunk] of pendingOutputRef.current.entries()) {
        const inst = termsRef.current.get(tid);
        if (inst) {
          inst.term.write(chunk);
          pendingOutputRef.current.delete(tid);
        }
      }
    };

    listen<{ tab_id: string; data: string }>("handoff-pty-data", (ev) => {
      if (cancelled || disposedRef.current) return;
      const tid = ev.payload.tab_id;
      const prev = pendingOutputRef.current.get(tid) || "";
      pendingOutputRef.current.set(tid, prev + ev.payload.data);

      if (tid !== activeTabIdRef.current) {
        setTabs((list) =>
          list.map((t) => (t.id === tid && !t.hasActivity ? { ...t, hasActivity: true } : t))
        );
      }

      if (flushRafRef.current === null) {
        flushRafRef.current = window.requestAnimationFrame(flushPendingOutput);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unData = fn;
    });

    listen<PtyExitPayload>("handoff-pty-exit", (ev) => {
      if (cancelled || disposedRef.current) return;
      const { tab_id, code, reason } = ev.payload;
      setTabs((prev) =>
        prev.map((t) =>
          t.id === tab_id
            ? {
                ...t,
                exited: true,
                exitCode: code ?? null,
                exitReason: reason || "exit",
              }
            : t
        )
      );
      const inst = termsRef.current.get(tab_id);
      if (inst) {
        const codeLabel =
          typeof code === "number" ? ` (exit code ${code})` : "";
        inst.term.writeln(`\r\n\x1b[90m[process exited${codeLabel}]\x1b[0m`);
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unExit = fn;
    });

    return () => {
      cancelled = true;
      unData?.();
      unExit?.();
      if (flushRafRef.current !== null) {
        window.cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
    };
  }, []);

  // Show each pane's active tab, then fit & focus the focused one
  useEffect(() => {
    const activeOf = (p: Pane) => paneActiveRef.current[p];
    for (const [id, inst] of termsRef.current.entries()) {
      const pane: Pane = tabsRef.current.find((t) => t.id === id)?.pane ?? 0;
      inst.el.style.display = id === activeOf(pane) ? "block" : "none";
    }
    const tid = activeTabId;
    if (tid) {
      const inst = termsRef.current.get(tid);
      if (inst) {
        try {
          inst.fit.fit();
          invoke("pty_resize", {
            tabId: tid,
            cols: inst.term.cols,
            rows: inst.term.rows,
          }).catch(() => {});
          inst.term.focus();
        } catch {
          /* ignore */
        }
      }
      setTabs((prev) =>
        prev.map((t) => (t.id === tid && t.hasActivity ? { ...t, hasActivity: false } : t))
      );
    }
  }, [activeTabId, focusedPane, splitOpen]);

  // Auto-resize on container resize AND zoom changes
  useEffect(() => {
    const hosts = paneHostRefs.current.filter(Boolean) as HTMLDivElement[];
    if (hosts.length === 0) return;
    const refitPane = (p: Pane) => {
      const tid = paneActiveRef.current[p];
      if (!tid) return;
      const inst = termsRef.current.get(tid);
      if (!inst) return;
      try {
        inst.fit.fit();
        invoke("pty_resize", {
          tabId: tid,
          cols: inst.term.cols,
          rows: inst.term.rows,
        }).catch(() => {});
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tid ? { ...t, cols: inst.term.cols, rows: inst.term.rows } : t
          )
        );
      } catch {
        /* ignore */
      }
    };
    const refit = () => {
      refitPane(0);
      refitPane(1);
    };
    const ro = new ResizeObserver(refit);
    for (const h of hosts) ro.observe(h);
    const onZoom = () => window.requestAnimationFrame(refit);
    window.addEventListener("handoff-zoom-change", onZoom);
    return () => {
      ro.disconnect();
      window.removeEventListener("handoff-zoom-change", onZoom);
    };
  }, [splitOpen, splitRatio]);

  // Sync live font family, size, cursor, lineHeight & scrollback changes
  useEffect(() => {
    const nextFont = fontFamily
      ? `'${fontFamily}', 'Geist Mono', ui-monospace, SFMono-Regular, monospace`
      : "'Geist Mono', ui-monospace, SFMono-Regular, monospace";
    for (const inst of termsRef.current.values()) {
      inst.term.options.fontFamily = nextFont;
      inst.term.options.fontSize = fontSize;
      if (terminalPrefs?.lineHeight) inst.term.options.lineHeight = terminalPrefs.lineHeight;
      if (terminalPrefs?.cursorStyle) inst.term.options.cursorStyle = terminalPrefs.cursorStyle;
      if (typeof terminalPrefs?.cursorBlink === "boolean") {
        inst.term.options.cursorBlink = terminalPrefs.cursorBlink;
      }
      if (typeof terminalPrefs?.scrollback === "number") {
        inst.term.options.scrollback = terminalPrefs.scrollback;
      }
      try {
        inst.fit.fit();
      } catch {
        /* ignore */
      }
    }
    try {
      localStorage.setItem(FONT_SIZE_KEY, String(fontSize));
    } catch {
      /* ignore */
    }
  }, [
    fontFamily,
    fontSize,
    terminalPrefs?.lineHeight,
    terminalPrefs?.cursorStyle,
    terminalPrefs?.cursorBlink,
    terminalPrefs?.scrollback,
  ]);

  // Sync xterm theme when data-theme or data-accent changes
  useEffect(() => {
    const mo = new MutationObserver(() => {
      const next = getTermTheme();
      for (const inst of termsRef.current.values()) {
        inst.term.options.theme = next;
      }
    });
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-accent"],
    });
    return () => mo.disconnect();
  }, []);

  // Close menus on outside click
  useEffect(() => {
    if (!contextMenu && !shellMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (contextMenu) setContextMenu(null);
      if (
        shellMenuOpen &&
        shellMenuRef.current &&
        !shellMenuRef.current.contains(e.target as Node)
      ) {
        setShellMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [contextMenu, shellMenuOpen]);

  // Search execution
  useEffect(() => {
    if (!searchOpen || !activeTabId) return;
    const inst = termsRef.current.get(activeTabId);
    if (!inst) return;
    if (!searchQuery) {
      inst.search.clearDecorations();
      return;
    }
    try {
      inst.search.findNext(searchQuery, {
        caseSensitive: searchCase,
        regex: searchRegex,
        incremental: true,
      });
    } catch {
      /* invalid regex while typing */
    }
  }, [searchOpen, searchQuery, searchCase, searchRegex, activeTabId]);

  // Cleanup ALL spawned PTYs, timers, and instances on unmount
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const id of timeoutsRef.current) {
        window.clearTimeout(id);
      }
      timeoutsRef.current.clear();
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
      if (flushRafRef.current !== null) {
        window.cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
      for (const id of spawnedIdsRef.current) {
        invoke("pty_kill", { tabId: id }).catch(() => {});
      }
      spawnedIdsRef.current.clear();
      for (const inst of termsRef.current.values()) {
        inst.term.dispose();
        inst.el.remove();
      }
      termsRef.current.clear();
      tabCwdRef.current.clear();
      pendingOutputRef.current.clear();
    };
  }, []);

  const findStep = (dir: "next" | "prev") => {
    if (!activeTabId || !searchQuery) return;
    const inst = termsRef.current.get(activeTabId);
    if (!inst) return;
    const opts = { caseSensitive: searchCase, regex: searchRegex };
    if (dir === "next") inst.search.findNext(searchQuery, opts);
    else inst.search.findPrevious(searchQuery, opts);
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    if (maximized) setMaximized(false);
    const z = getCurrentZoom() || 1;
    const startY = e.clientY;
    const startH = effectiveHeight;
    let latest = startH;
    const onMove = (ev: MouseEvent) => {
      const delta = (startY - ev.clientY) / z;
      latest = Math.min(
        maxAllowedHeight,
        Math.max(MIN_TERMINAL_H, Math.round(startH + delta))
      );
      setPanelHeight(latest);
    };
    const onUp = () => {
      saveHeight(cwd, latest);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startSplitDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    const apply = (clientX: number) => {
      if (rect.width <= 0) return;
      const r = (clientX - rect.left) / rect.width;
      setSplitRatio(Math.min(0.8, Math.max(0.2, r)));
    };
    const onMove = (ev: MouseEvent) => apply(ev.clientX);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const resetHeight = () => {
    setMaximized(false);
    const next = Math.min(maxAllowedHeight, DEFAULT_TERMINAL_H);
    setPanelHeight(next);
    saveHeight(cwd, next);
  };

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  const commitRename = (tabId: string) => {
    const clean = renameDraft.trim();
    if (clean) {
      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, label: clean, customName: true } : t))
      );
    }
    setRenamingTabId(null);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === "ArrowRight") {
      e.preventDefault();
      const next = tabs[(idx + 1) % tabs.length];
      if (next) focusTab(next.id);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      const next = tabs[(idx - 1 + tabs.length) % tabs.length];
      if (next) focusTab(next.id);
    }
  };

  const pickShell = (shellId: string) => {
    setDefaultShellId(shellId);
    try {
      localStorage.setItem(SHELL_PREF_KEY, shellId);
    } catch {
      /* ignore */
    }
    setShellMenuOpen(false);
    createTab({ shellId });
  };

  return (
    <div
      role="region"
      aria-label="Integrated terminal"
      data-terminal-root="true"
      style={{ height: effectiveHeight }}
      className="relative flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950"
    >
      {/* Discoverable drag resize handle */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal (double-click to reset)"
        title="Drag to resize · Double-click to reset"
        onMouseDown={startResize}
        onDoubleClick={resetHeight}
        className="group/tres absolute inset-x-0 -top-1 z-20 flex h-2 cursor-row-resize items-center justify-center"
      >
        <span className="h-[2px] w-12 rounded-full bg-zinc-700/60 transition-all group-hover/tres:w-full group-hover/tres:bg-accent-500/80" />
      </div>

      {/* Header bar */}
      <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/60 px-2">
        <div
          role="tablist"
          aria-label="Terminal tabs"
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          <TerminalIcon size={12} className="ml-1 shrink-0 text-accent-400" />
          {tabs.map((t, idx) => (
            <React.Fragment key={t.id}>
              {splitOpen && t.pane === 1 && tabs[idx - 1]?.pane === 0 && (
                <span
                  aria-hidden
                  className="mx-0.5 h-4 w-px shrink-0 bg-zinc-700"
                  title="Split boundary"
                />
              )}
            <div
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  closeTab(t.id);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setContextMenu({ x: e.clientX, y: e.clientY, tabId: t.id });
              }}
              className={`group flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] transition ${
                t.bellFlash
                  ? "bg-amber-500/20 text-amber-200"
                  : t.id === activeTabId
                  ? "bg-zinc-800 text-zinc-100"
                  : paneActive[t.pane] === t.id
                  ? "bg-zinc-800/50 text-zinc-300"
                  : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
              }`}
            >
              {renamingTabId === t.id ? (
                <input
                  autoFocus
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => commitRename(t.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename(t.id);
                    else if (e.key === "Escape") setRenamingTabId(null);
                  }}
                  className="w-24 rounded bg-zinc-950 px-1 text-[11px] text-zinc-100 outline-none"
                />
              ) : (
                <button
                  type="button"
                  role="tab"
                  aria-selected={t.id === activeTabId}
                  onClick={() => focusTab(t.id)}
                  onDoubleClick={() => {
                    setRenamingTabId(t.id);
                    setRenameDraft(t.label);
                  }}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className="flex items-center gap-1.5"
                  title={`${t.shell.label} — ${t.cwd} (double-click to rename, middle-click to close)`}
                >
                  {t.hasActivity && t.id !== activeTabId && (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent-400" />
                  )}
                  <span className="max-w-[140px] truncate">{t.label}</span>
                  {t.exited && (
                    <span className="rounded bg-rose-500/20 px-1 text-[9px] text-rose-300">
                      {typeof t.exitCode === "number" ? `exit ${t.exitCode}` : t.exitReason || "exit"}
                    </span>
                  )}
                </button>
              )}
              {t.exited && (
                <button
                  type="button"
                  onClick={() =>
                    createTab({
                      shellId: t.shell.id,
                      cwdOverride: t.cwd,
                      replaceTabId: t.id,
                    })
                  }
                  className="rounded p-0.5 text-emerald-400 hover:bg-zinc-700"
                  title="Restart shell"
                >
                  <RotateCw size={10} />
                </button>
              )}
              <button
                type="button"
                onClick={() => closeTab(t.id)}
                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200"
                title="Close terminal tab (Ctrl+Shift+W)"
              >
                <X size={10} />
              </button>
            </div>
            </React.Fragment>
          ))}

          {/* New tab + shell selector */}
          <div className="relative flex shrink-0 items-center" ref={shellMenuRef}>
            <button
              type="button"
              onClick={() => createTab()}
              className="rounded-l p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="New terminal tab (Ctrl+Shift+T)"
            >
              <Plus size={12} />
            </button>
            {shells.length > 1 && (
              <button
                type="button"
                onClick={() => setShellMenuOpen((v) => !v)}
                className="rounded-r px-0.5 py-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                title="Choose shell profile"
              >
                <ChevronDown size={11} />
              </button>
            )}
            {shellMenuOpen && (
              <div className="absolute left-0 top-full z-40 mt-1 min-w-[170px] rounded-lg border border-zinc-800 bg-zinc-900 py-1 shadow-xl">
                {shells.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => pickShell(s.id)}
                    className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] hover:bg-zinc-800 ${
                      s.id === defaultShellId ? "text-accent-400" : "text-zinc-200"
                    }`}
                  >
                    <span>{s.label}</span>
                    {s.is_posix && (
                      <span className="rounded bg-zinc-800 px-1 text-[9px] text-zinc-400">
                        POSIX
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right controls */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setFontSize((s) => Math.max(MIN_FONT_SIZE, s - 1))}
            className="rounded px-1 py-0.5 font-mono text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Decrease terminal font size"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((s) => Math.min(MAX_FONT_SIZE, s + 1))}
            className="rounded px-1 py-0.5 font-mono text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Increase terminal font size"
          >
            A+
          </button>
          <button
            type="button"
            onClick={() => (searchOpen ? setSearchOpen(false) : openSearch())}
            className={`rounded p-1 transition ${
              searchOpen
                ? "bg-zinc-800 text-accent-400"
                : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
            title="Find in terminal (Ctrl+Shift+F)"
          >
            <Search size={11} />
          </button>
          <button
            type="button"
            onClick={toggleSplit}
            className={`rounded p-1 transition ${
              splitOpen
                ? "bg-zinc-800 text-accent-400"
                : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            }`}
            title={
              splitOpen
                ? "Close split (Ctrl+\\)"
                : "Split terminal side-by-side (Ctrl+\\)"
            }
            aria-pressed={splitOpen}
          >
            <Columns2 size={11} />
          </button>
          <button
            type="button"
            onClick={() => {
              if (activeTabId) termsRef.current.get(activeTabId)?.term.clear();
            }}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Clear terminal"
          >
            <Eraser size={11} />
          </button>
          <button
            type="button"
            onClick={() => setMaximized((v) => !v)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title={maximized ? "Restore terminal height" : "Maximize terminal"}
          >
            {maximized ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Hide terminal (Ctrl+`)"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      {/* Inline Search Bar */}
      {searchOpen && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px]">
          <Search size={11} className="shrink-0 text-zinc-500" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                findStep(e.shiftKey ? "prev" : "next");
              } else if (e.key === "Escape") {
                setSearchOpen(false);
                if (activeTabId) {
                  termsRef.current.get(activeTabId)?.search.clearDecorations();
                  termsRef.current.get(activeTabId)?.term.focus();
                }
              }
            }}
            placeholder="Find in terminal output..."
            className="min-w-0 flex-1 bg-transparent font-mono text-[11px] text-zinc-100 placeholder-zinc-500 outline-none"
          />
          <button
            type="button"
            onClick={() => setSearchCase((v) => !v)}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              searchCase ? "bg-accent-500/20 text-accent-300" : "text-zinc-400 hover:bg-zinc-800"
            }`}
            title="Match case"
          >
            Aa
          </button>
          <button
            type="button"
            onClick={() => setSearchRegex((v) => !v)}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
              searchRegex ? "bg-accent-500/20 text-accent-300" : "text-zinc-400 hover:bg-zinc-800"
            }`}
            title="Regular expression"
          >
            .*
          </button>
          <button
            type="button"
            onClick={() => findStep("prev")}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Previous match (Shift+Enter)"
          >
            <ChevronUp size={12} />
          </button>
          <button
            type="button"
            onClick={() => findStep("next")}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Next match (Enter)"
          >
            <ChevronDown size={12} />
          </button>
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              if (activeTabId) {
                termsRef.current.get(activeTabId)?.search.clearDecorations();
                termsRef.current.get(activeTabId)?.term.focus();
              }
            }}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Close search (Esc)"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* Inline notice banner (POSIX warning / missing path / spawn error) */}
      {notice && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-200">
          <span className="truncate">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 hover:bg-amber-500/20"
          >
            <X size={10} />
          </button>
        </div>
      )}

      {/* Terminal viewport (one or two side-by-side panes) */}
      <div ref={viewportRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={(el) => {
            paneHostRefs.current[0] = el;
          }}
          style={splitOpen ? { width: `${Math.round(splitRatio * 100)}%` } : undefined}
          className={`min-h-0 overflow-hidden px-1.5 py-1 ${splitOpen ? "shrink-0" : "flex-1"}`}
        />
        {splitOpen && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize terminal split (double-click to reset)"
              title="Drag to resize split · Double-click to reset"
              onMouseDown={startSplitDrag}
              onDoubleClick={() => setSplitRatio(0.5)}
              className="group/vspl w-1 shrink-0 cursor-col-resize bg-zinc-800/80 hover:bg-accent-500/70"
            />
            <div
              ref={(el) => {
                paneHostRefs.current[1] = el;
              }}
              className="min-h-0 flex-1 overflow-hidden px-1.5 py-1"
            />
          </>
        )}
      </div>

      {/* Compact status line */}
      <div className="flex h-[20px] shrink-0 items-center justify-between gap-2 border-t border-zinc-800/70 bg-zinc-900/40 px-2.5 font-mono text-[10px] text-zinc-500">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              activeTab?.exited ? "bg-rose-400" : "bg-emerald-400"
            }`}
          />
          <span className="shrink-0 text-zinc-400">{activeTab?.shell.label ?? "Shell"}</span>
          <span className="truncate">{activeTab?.cwd || cwd}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          {activeTab?.exited && (
            <button
              type="button"
              onClick={() =>
                createTab({
                  shellId: activeTab.shell.id,
                  cwdOverride: activeTab.cwd,
                  replaceTabId: activeTab.id,
                })
              }
              className="text-emerald-400 hover:underline"
            >
              Restart
            </button>
          )}
          {activeTab?.cols && activeTab?.rows && (
            <span>
              {activeTab.cols}×{activeTab.rows}
            </span>
          )}
          <span>UTF-8</span>
          <span>{Math.round(fontSize * 10) / 10}px</span>
        </div>
      </div>

      {/* Custom right-click context menu */}
      {contextMenu && (
        <div
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 170),
            top: Math.min(contextMenu.y, window.innerHeight - 230),
          }}
          className="fixed z-50 min-w-[160px] rounded-lg border border-zinc-800 bg-zinc-900 py-1 text-[11px] text-zinc-200 shadow-2xl"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const inst = termsRef.current.get(contextMenu.tabId);
              if (inst?.term.hasSelection()) {
                copyText(inst.term.getSelection());
                inst.term.clearSelection();
              }
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between px-3 py-1.5 hover:bg-zinc-800"
          >
            <span className="flex items-center gap-1.5">
              <Copy size={11} /> Copy
            </span>
            <span className="text-[10px] text-zinc-500">Ctrl+C</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const inst = termsRef.current.get(contextMenu.tabId);
              readText().then((txt) => {
                if (txt) inst?.term.paste(txt);
              });
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between px-3 py-1.5 hover:bg-zinc-800"
          >
            <span>Paste</span>
            <span className="text-[10px] text-zinc-500">Ctrl+V</span>
          </button>
          <button
            type="button"
            onClick={() => {
              termsRef.current.get(contextMenu.tabId)?.term.selectAll();
              setContextMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 hover:bg-zinc-800"
          >
            Select All
          </button>
          <button
            type="button"
            onClick={() => {
              focusTab(contextMenu.tabId);
              openSearch();
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between px-3 py-1.5 hover:bg-zinc-800"
          >
            <span>Find…</span>
            <span className="text-[10px] text-zinc-500">Ctrl+Shift+F</span>
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            onClick={() => {
              termsRef.current.get(contextMenu.tabId)?.term.clear();
              setContextMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 hover:bg-zinc-800"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => {
              const t = tabs.find((x) => x.id === contextMenu.tabId);
              createTab({ shellId: t?.shell.id, cwdOverride: t?.cwd, pane: t?.pane });
              setContextMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 hover:bg-zinc-800"
          >
            Duplicate Tab
          </button>
          <button
            type="button"
            onClick={() => {
              const t = tabs.find((x) => x.id === contextMenu.tabId);
              if (t) {
                createTab({
                  shellId: t.shell.id,
                  cwdOverride: t.cwd,
                  replaceTabId: t.id,
                });
              }
              setContextMenu(null);
            }}
            className="flex w-full items-center px-3 py-1.5 hover:bg-zinc-800"
          >
            Restart Shell
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            onClick={() => {
              closeTab(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between px-3 py-1.5 text-rose-300 hover:bg-zinc-800"
          >
            <span>Close Tab</span>
            <span className="text-[10px] text-zinc-500">Ctrl+Shift+W</span>
          </button>
        </div>
      )}
    </div>
  );
};
