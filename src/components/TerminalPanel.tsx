import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Eraser, Plus, Terminal as TerminalIcon, X } from "lucide-react";

interface TabItem {
  id: string;
  label: string;
  cwd: string;
  exited?: boolean;
}

interface Props {
  cwd: string;
  pendingCommand?: { id: number; command: string } | null;
  onPendingConsumed?: () => void;
  onOpenFile?: (path: string) => void;
  onClose: () => void;
}

export const TerminalPanel: React.FC<Props> = ({
  cwd,
  pendingCommand,
  onPendingConsumed,
  onOpenFile,
  onClose,
}) => {
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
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
        fontFamily: "'Geist Mono', ui-monospace, SFMono-Regular, monospace",
        fontSize: 12,
        lineHeight: 1.35,
        cursorBlink: true,
        theme: {
          background: "#0f100f",
          foreground: "#edf1ed",
          cursor: "#0fbf75",
          selectionBackground: "rgba(5, 168, 100, 0.3)",
          black: "#161816",
          green: "#0fbf75",
          brightGreen: "#2cd38c",
          blue: "#60a5fa",
          cyan: "#22d3ee",
          yellow: "#fbbf24",
          red: "#fb7185",
          magenta: "#c084fc",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(el);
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

  // Auto-resize on container resize
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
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
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [activeTabId]);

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

  return (
    <div className="flex h-[240px] shrink-0 flex-col border-t border-zinc-800 bg-[#0f100f]">
      <div className="flex h-[32px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/50 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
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

        <div className="flex shrink-0 items-center gap-1">
          <span className="hidden truncate font-mono text-[10px] text-zinc-500 md:inline">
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
