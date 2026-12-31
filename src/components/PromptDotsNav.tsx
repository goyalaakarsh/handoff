import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage } from "../types";

interface Props {
  title?: string;
  messages: ChatMessage[];
  activeIndex: number;
  onJump: (msgId: string, index: number) => void;
}

function cleanSnippet(raw: string): string {
  return raw
    .replace(/[#`*_\[\]()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatDateRange(firstTs: number, lastTs: number): string {
  const f = new Date(firstTs);
  const l = new Date(lastTs);
  const day = f.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  const t1 = f.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const t2 = l.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `${day}, ${t1} — ${t2}`;
}

export const PromptDotsNav: React.FC<Props> = ({ title, messages, activeIndex, onJump }) => {
  const [open, setOpen] = useState(false);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  const items = useMemo(() => {
    const out: {
      id: string;
      promptText: string;
      replySnippet: string;
      ts: number;
    }[] = [];
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (m.role !== "user") continue;
      const next = messages[i + 1];
      const reply =
        next && next.role === "assistant" && next.text ? cleanSnippet(next.text) : "";
      out.push({
        id: m.id,
        promptText: cleanSnippet(m.text),
        replySnippet: reply,
        ts: m.ts,
      });
    }
    return out;
  }, [messages]);

  useEffect(() => {
    if (open && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  if (items.length < 2) return null;

  const scheduleClose = () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setHoveredIdx(null);
    }, 160);
  };

  const cancelClose = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  // Cap visible rail dots to a compact window centered on the active prompt for very long chats.
  const MAX_DOTS = 14;
  let winStart = 0;
  let winEnd = items.length;
  if (items.length > MAX_DOTS) {
    const half = Math.floor(MAX_DOTS / 2);
    winStart = Math.max(0, Math.min(activeIndex - half, items.length - MAX_DOTS));
    winEnd = winStart + MAX_DOTS;
  }
  const railSlice = items.slice(winStart, winEnd);
  const firstTs = items[0].ts;
  const lastTs = items[items.length - 1].ts;

  return (
    <div
      className="pointer-events-auto absolute left-2 top-1/2 z-30 hidden -translate-y-1/2 @[880px]:flex items-center"
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
    >
      <div className="flex flex-col items-center gap-1.5 rounded-full py-2 px-1.5 transition hover:bg-zinc-900/60">
        {winStart > 0 && <span className="h-[3px] w-[3px] rounded-full bg-zinc-700" />}
        {railSlice.map((it, localIdx) => {
          const idx = winStart + localIdx;
          const isCurrent = idx === activeIndex;
          const isHovered = idx === hoveredIdx;
          const dist = Math.abs(idx - activeIndex);
          const heightCls = isCurrent
            ? "h-3.5 w-[5px] bg-zinc-100"
            : dist === 1
              ? "h-2 w-[4px] bg-zinc-400"
              : dist <= 3
                ? "h-[5px] w-[5px] bg-zinc-500"
                : "h-[4px] w-[4px] bg-zinc-600/80";
          return (
            <button
              key={it.id}
              type="button"
              onMouseEnter={() => setHoveredIdx(idx)}
              onClick={() => onJump(it.id, idx)}
              aria-label={`Jump to prompt ${idx + 1} of ${items.length}`}
              className="flex h-3 w-3 shrink-0 items-center justify-center rounded-full focus:outline-none"
            >
              <span
                className={`block rounded-full transition-all ${
                  isHovered ? "h-2.5 w-[5px] bg-accent-400" : heightCls
                }`}
              />
            </button>
          );
        })}
        {winEnd < items.length && <span className="h-[3px] w-[3px] rounded-full bg-zinc-700" />}
      </div>

      {open && (
        <div
          className="ml-2 w-[310px] rounded-2xl border border-zinc-700/80 bg-zinc-900/95 p-3 text-left shadow-2xl backdrop-blur-md"
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <div className="border-b border-zinc-800/80 px-1.5 pb-2.5">
            <div className="line-clamp-2 text-[13.5px] font-semibold leading-snug text-zinc-100">
              {title || "Conversation"}
            </div>
            <div className="mt-1 font-mono text-[10.5px] text-zinc-400">
              {formatDateRange(firstTs, lastTs)} · {items.length} turns
            </div>
          </div>

          <div className="mt-2 max-h-[280px] space-y-0.5 overflow-y-auto pr-1">
            {items.map((it, idx) => {
              const isCurrent = idx === activeIndex;
              const isHovered = idx === hoveredIdx;
              const timeStr = new Date(it.ts).toLocaleTimeString([], {
                hour: "numeric",
                minute: "2-digit",
              });
              return (
                <button
                  key={it.id}
                  ref={isCurrent ? activeRowRef : undefined}
                  type="button"
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={() => {
                    onJump(it.id, idx);
                    setOpen(false);
                  }}
                  className={`flex w-full items-baseline gap-2.5 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition ${
                    isCurrent
                      ? "bg-zinc-800 text-zinc-100"
                      : isHovered
                        ? "bg-zinc-800/60 text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-800/50"
                  }`}
                >
                  <span className="w-[54px] shrink-0 font-mono text-[10.5px] text-zinc-500">
                    {timeStr}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{it.promptText || "(empty)"}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
