import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Eraser, Plus, Terminal as TerminalIcon, X } from "lucide-react";
import { copyText } from "../clipboard";
import { getCurrentZoom } from "../zoom";
import {
  DEFAULT_TERMINAL_H,
  MAX_TERMINAL_H,
  MIN_TERMINAL_H,
} from "../hooks/useLayoutBudget";

interface TabItem {
  id: string;
  label: string;
  cwd: string;
  exited?: boolean;
}

interface Props {
  cwd: string;
  fontFamily?: string;
  pendingCommand?: { id: number; command: string } | null;
  onPendingConsumed?: () => void;
  onOpenFile?: (path: string) => void;
  maxAllowedHeight?: number;
  onClose: () => void;
}

function getTermTheme() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  if (isLight) {
    return {
      background: "#f7f7f8",
      foreground: "#111114",
      cursor: "#111114",
      cursorAccent: "#f7f7f8",
      selectionBackground: "rgba(59, 130, 246, 0.25)",
      selectionInactiveBackground: "rgba(59, 130, 246, 0.14)",
      black: "#dcdce0",
      green: "#047857",
      brightGreen: "#059669",
      blue: "#1d4ed8",
      cyan: "#0e7490",
      yellow: "#b45309",
      red: "#be123c",
      magenta: "#7e22ce",
    };
  }
  return {
    background: "#141416",
    foreground: "#e3e3e8",
    cursor: "#f2f2f5",
    cursorAccent: "#141416",
    selectionBackground: "rgba(161, 161, 170, 0.35)",
    selectionInactiveBackground: "rgba(161, 161, 170, 0.18)",
    black: "#28282e",
    green: "#34d399",
    brightGreen: "#6ee7b7",
    blue: "#60a5fa",
    cyan: "#22d3ee",
    yellow: "#fbbf24",
    red: "#fb7185",
    magenta: "#c084fc",
  };
}

export const TerminalPanel: React.FC<Props> = ({
  cwd,
  fontFamily,
  pendingCommand,
  onPendingConsumed,
  onOpenFile,
  maxAllowedHeight = MAX_TERMINAL_H,
  onClose,
}) => {
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [panelHeight, setPanelHeight] = useState<number>(() => {
    try {
      const n = parseInt(localStorage.getItem("ho_terminal_h_v1") || String(DEFAULT_TERMINAL_H), 10);
      return Number.isFinite(n)
        ? Math.min(MAX_TERMINAL_H, Math.max(MIN_TERMINAL_H, n))
        : DEFAULT_TERMINAL_H;
    } catch {
      return DEFAULT_TERMINAL_H;
    }
  });
  const effectiveHeight = Math.min(maxAllowedHeight, Math.max(MIN_TERMINAL_H, panelHeight));
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termsRef = useRef<
    Map<string, { term: Terminal; fit: FitAddon; el: HTMLDivElement }>
  >(new Map());
  const counterRef = useRef(0);

  const attachTermInstance = useCallback(
    (tabId: string) => {
      const host = hostRef.current;
      if (!host || termsRef.current.has(tabId)) return;

      const el = document.createElement("div");
      el.className = "h-full w-full";
      host.appendChild(el);

      const term = new Terminal({
        fontFamily: fontFamily
          ? `'${fontFamily}', 'Geist Mono', ui-monospace, SFMono-Regular, monospace`
          : "'Geist Mono', ui-monospace, SFMono-Regular, monospace",
        fontSize: 12.5,
        lineHeight: 1.4,
        cursorBlink: true,
        cursorStyle: "bar",
        cursorWidth: 2,
        cursorInactiveStyle: "outline",
        scrollback: 5000,
        smoothScrollDuration: 60,
        allowProposedApi: true,
        theme: getTermTheme(),
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(el);

      // Standard terminal Ctrl+C (copy if selection) / Ctrl+V (paste)
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "c" && term.hasSelection()) {
          copyText(term.getSelection());
          return false;
        }
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "v") {
          navigator.clipboard.readText().then((txt) => {
            if (txt) invoke("pty_write", { tabId, data: txt }).catch(() => {});
          }).catch(() => {});
          return false;
        }
        return true;
      });
      try {
        fit.fit();
      } catch {
        /* ignore */
      }

      term.onData((data) => {
        invoke("pty_write", { tabId, data }).catch(() => {});
      });

      // Clickable local file path handler (Ctrl+Click)
      el.addEventListener("click", (ev) => {
        if (!ev.ctrlKey || !onOpenFile) return;
        const sel = term.getSelection().trim();
        if (sel && (sel.includes("\\") || sel.includes("/") || sel.includes("."))) {
          const full =
            sel.includes(":") || sel.startsWith("/")
              ? sel
              : `${cwd.replace(/[\\/]+$/, "")}\\${sel.replace(/\//g, "\\")}`;
          onOpenFile(full);
        }
      });

      termsRef.current.set(tabId, { term, fit, el });
      return { term, fit, el };
    },
    [cwd, onOpenFile]
  );

  const createTab = useCallback(
    async (initialCmd?: string) => {
      try {
        const cols = 100;
        const rows = 14;
        const tabId = await invoke<string>("pty_spawn", {
          cwd,
          cols,
          rows,
          initialCmd: initialCmd ?? null,
        });
        counterRef.current += 1;
        const label = `Shell ${counterRef.current}`;
        setTabs((prev) => [...prev, { id: tabId, label, cwd }]);
        setActiveTabId(tabId);
        window.setTimeout(() => {
          const inst = attachTermInstance(tabId);
          if (inst) {
            inst.fit.fit();
            invoke("pty_resize", {
              tabId,
              cols: inst.term.cols,
              rows: inst.term.rows,
            }).catch(() => {});
            inst.term.focus();
          }
        }, 20);
      } catch (e) {
        console.error("pty_spawn failed:", e);
      }
    },
    [cwd, attachTermInstance]
  );

  // Initial tab on mount
  useEffect(() => {
    if (tabs.length === 0) {
      createTab();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Run pending command requested by ToolCard / MarkdownView
  useEffect(() => {
    if (!pendingCommand) return;
    if (activeTabId) {
      invoke("pty_write", {
        tabId: activeTabId,
        data: `${pendingCommand.command}\r\n`,
      }).catch(() => {});
      termsRef.current.get(activeTabId)?.term.focus();
    } else {
      createTab(pendingCommand.command);
    }
    onPendingConsumed?.();
  }, [pendingCommand, activeTabId, createTab, onPendingConsumed]);

  // Listen to PTY data & exit streams
  useEffect(() => {
    let unData: (() => void) | null = null;
    let unExit: (() => void) | null = null;
    listen<{ tab_id: string; data: string }>("handoff-pty-data", (ev) => {
      const inst = termsRef.current.get(ev.payload.tab_id);
      inst?.term.write(ev.payload.data);
    }).then((fn) => {
      unData = fn;
    });
    listen<{ tab_id: string }>("handoff-pty-exit", (ev) => {
      setTabs((prev) =>
        prev.map((t) => (t.id === ev.payload.tab_id ? { ...t, exited: true } : t))
      );
    }).then((fn) => {
      unExit = fn;
    });
    return () => {
      unData?.();
      unExit?.();
    };
  }, []);

  // Switch visible tab element & resize
  useEffect(() => {
    for (const [id, inst] of termsRef.current.entries()) {
      inst.el.style.display = id === activeTabId ? "block" : "none";
      if (id === activeTabId) {
        try {
          inst.fit.fit();
          invoke("pty_resize", {
            tabId: id,
            cols: inst.term.cols,
            rows: inst.term.rows,
          }).catch(() => {});
          inst.term.focus();
        } catch {
          /* ignore */
        }
      }
    }
  }, [activeTabId]);

  // Auto-resize on container resize AND zoom changes
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const refit = () => {
      if (!activeTabId) return;
      const inst = termsRef.current.get(activeTabId);
      if (!inst) return;
      try {
        inst.fit.fit();
        invoke("pty_resize", {
          tabId: activeTabId,
          cols: inst.term.cols,
          rows: inst.term.rows,
        }).catch(() => {});
      } catch {
        /* ignore */
      }
    };
    const ro = new ResizeObserver(refit);
    ro.observe(host);
    const onZoom = () => window.requestAnimationFrame(refit);
    window.addEventListener("handoff-zoom-change", onZoom);
    return () => {
      ro.disconnect();
      window.removeEventListener("handoff-zoom-change", onZoom);
    };
  }, [activeTabId]);

  // Sync live font family changes from Settings
  useEffect(() => {
    const nextFont = fontFamily
      ? `'${fontFamily}', 'Geist Mono', ui-monospace, SFMono-Regular, monospace`
      : "'Geist Mono', ui-monospace, SFMono-Regular, monospace";
    for (const inst of termsRef.current.values()) {
      inst.term.options.fontFamily = nextFont;
      try {
        inst.fit.fit();
      } catch {
        /* ignore */
      }
    }
  }, [fontFamily]);

  // Sync xterm theme when data-theme changes
  useEffect(() => {
    const mo = new MutationObserver(() => {
      const next = getTermTheme();
      for (const inst of termsRef.current.values()) {
        inst.term.options.theme = next;
      }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  // Cleanup all PTY instances on unmount
  useEffect(() => {
    return () => {
      for (const [id, inst] of termsRef.current.entries()) {
        invoke("pty_kill", { tabId: id }).catch(() => {});
        inst.term.dispose();
        inst.el.remove();
      }
      termsRef.current.clear();
    };
  }, []);

  const closeTab = (tabId: string) => {
    invoke("pty_kill", { tabId }).catch(() => {});
    const inst = termsRef.current.get(tabId);
    if (inst) {
      inst.term.dispose();
      inst.el.remove();
      termsRef.current.delete(tabId);
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (activeTabId === tabId) {
        setActiveTabId(next[next.length - 1]?.id ?? null);
      }
      return next;
    });
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const z = getCurrentZoom() || 1;
    const startY = e.clientY;
    const startH = effectiveHeight;
    let latest = startH;
    const onMove = (ev: MouseEvent) => {
      const delta = (startY - ev.clientY) / z;
      latest = Math.min(maxAllowedHeight, Math.max(MIN_TERMINAL_H, Math.round(startH + delta)));
      setPanelHeight(latest);
    };
    const onUp = () => {
      try {
        localStorage.setItem("ho_terminal_h_v1", String(latest));
      } catch {
        /* ignore */
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const resetHeight = () => {
    const next = Math.min(maxAllowedHeight, DEFAULT_TERMINAL_H);
    setPanelHeight(next);
    try {
      localStorage.setItem("ho_terminal_h_v1", String(next));
    } catch {
      /* ignore */
    }
  };

  return (
    <div
      style={{ height: effectiveHeight }}
      className="relative flex shrink-0 flex-col border-t border-zinc-800 bg-zinc-950"
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal (double-click to reset)"
        title="Drag to resize · Double-click to reset"
        onMouseDown={startResize}
        onDoubleClick={resetHeight}
        className="group/tres absolute inset-x-0 -top-1 z-10 flex h-2 cursor-row-resize items-center justify-center"
      >
        <span className="h-[1px] w-full bg-transparent transition-colors group-hover/tres:h-[2px] group-hover/tres:bg-zinc-500/70" />
      </div>
      <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/50 px-2">
        <div role="tablist" aria-label="Terminal tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          <TerminalIcon size={12} className="ml-1 shrink-0 text-accent-400" />
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`group flex shrink-0 items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] transition ${
                t.id === activeTabId
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200"
              }`}
            >
              <button
                type="button"
                role="tab"
                aria-selected={t.id === activeTabId}
                onClick={() => setActiveTabId(t.id)}
                className="flex items-center gap-1"
              >
                <span>{t.label}</span>
                {t.exited && (
                  <span className="rounded bg-zinc-700 px-1 text-[9px] text-zinc-400">
                    exit
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => closeTab(t.id)}
                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-200"
                title="Close terminal tab"
              >
                <X size={10} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => createTab()}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="New terminal tab"
          >
            <Plus size={12} />
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="hidden truncate font-mono text-[11px] text-zinc-500 lg:inline">
            Ctrl+Click path to open
          </span>
          <span className="hidden truncate font-mono text-[11px] text-zinc-500 md:inline">
            {cwd}
          </span>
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
            onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="Hide terminal (Ctrl+`)"
          >
            <X size={12} />
          </button>
        </div>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden px-1.5 py-1" />
    </div>
  );
};
