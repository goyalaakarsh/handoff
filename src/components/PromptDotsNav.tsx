import React, { useMemo, useState } from "react";
import type { ChatMessage } from "../types";

interface Props {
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

export const PromptDotsNav: React.FC<Props> = ({ messages, activeIndex, onJump }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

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

  if (items.length < 2) return null;

  const hovered = hoveredIdx !== null ? items[hoveredIdx] : null;

  return (
    <div
      className="pointer-events-auto absolute left-2.5 top-1/2 z-20 hidden -translate-y-1/2 @[880px]:block"
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <div className="flex flex-col items-center gap-1 py-1.5 px-1">
        {items.map((it, idx) => {
          const isCurrent = idx === activeIndex;
          const isHovered = idx === hoveredIdx;
          return (
            <button
              key={it.id}
              type="button"
              onMouseEnter={() => setHoveredIdx(idx)}
              onClick={() => onJump(it.id, idx)}
              aria-label={`Jump to prompt ${idx + 1} of ${items.length}`}
              className="flex h-2.5 w-2.5 shrink-0 items-center justify-center rounded-full focus:outline-none"
            >
              <span
                className={`block h-[5px] w-[5px] rounded-full transition-colors ${
                  isHovered
                    ? "bg-zinc-100"
                    : isCurrent
                      ? "bg-zinc-300"
                      : "bg-zinc-600/80"
                }`}
              />
            </button>
          );
        })}
      </div>

      {hovered && hoveredIdx !== null && (
        <div className="pointer-events-none absolute left-full top-1/2 ml-2 w-72 -translate-y-1/2 rounded-xl border border-zinc-700/90 bg-zinc-900/95 p-3.5 text-left shadow-2xl backdrop-blur-sm">
          <div className="line-clamp-2 text-[12px] font-semibold leading-snug text-zinc-100">
            {hovered.promptText}
          </div>
          {hovered.replySnippet && (
            <div className="mt-1.5 line-clamp-3 text-[11px] leading-relaxed text-zinc-400">
              {hovered.replySnippet}
            </div>
          )}
          <div className="mt-2.5 flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[10.5px] text-zinc-500">
            <span>
              {hoveredIdx + 1} of {items.length}
            </span>
            <span className="font-mono">
              {new Date(hovered.ts).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
