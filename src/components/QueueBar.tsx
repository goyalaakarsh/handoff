import React from "react";
import { ArrowDown, ArrowUp, Pencil, X } from "lucide-react";
import type { QueuedPrompt } from "../types";

interface Props {
  queue: QueuedPrompt[];
  status: "idle" | "running" | "error";
  onResume: () => void;
  onClearAll: () => void;
  onMove: (fromIdx: number, toIdx: number) => void;
  onEdit: (item: QueuedPrompt) => void;
  onSendNow: (item: QueuedPrompt) => void;
  onRemove: (id: string) => void;
}

export const QueueBar: React.FC<Props> = ({
  queue,
  status,
  onResume,
  onClearAll,
  onMove,
  onEdit,
  onSendNow,
  onRemove,
}) => {
  if (queue.length === 0) return null;

  return (
    <div className="mb-2 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/90 text-[11px] shadow-lg">
      <div className="flex items-center justify-between border-b border-zinc-800/80 px-3 py-1.5">
        <span className="flex items-center gap-2 font-medium text-amber-300">
          Queued ({queue.length})
          {status === "error" && (
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[9.5px] text-rose-300">
              Paused on error
            </span>
          )}
        </span>
        <div className="flex items-center gap-1.5">
          {status !== "running" && (
            <button
              type="button"
              onClick={onResume}
              className="rounded bg-accent-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-accent-500"
            >
              Resume
            </button>
          )}
          {queue.length > 1 && (
            <button
              type="button"
              onClick={onClearAll}
              className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-rose-300"
            >
              Clear all
            </button>
          )}
        </div>
      </div>
      <div className="max-h-40 divide-y divide-zinc-800/60 overflow-y-auto">
        {queue.map((q, idx) => (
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
                  onClick={() => onMove(idx, idx - 1)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label="Move up"
                  title="Move up"
                >
                  <ArrowUp size={11} />
                </button>
              )}
              {idx < queue.length - 1 && (
                <button
                  type="button"
                  onClick={() => onMove(idx, idx + 1)}
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  aria-label="Move down"
                  title="Move down"
                >
                  <ArrowDown size={11} />
                </button>
              )}
              <button
                type="button"
                onClick={() => onEdit(q)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                title="Edit in composer"
              >
                <Pencil size={10} />
              </button>
              <button
                type="button"
                onClick={() => onSendNow(q)}
                className="rounded px-1.5 py-0.5 text-[10px] font-medium text-accent-300 hover:bg-zinc-800"
                title="Send now"
              >
                Now
              </button>
              <button
                type="button"
                onClick={() => onRemove(q.id)}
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
  );
};
