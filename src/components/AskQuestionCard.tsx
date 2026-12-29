import React, { useState } from "react";
import { HelpCircle } from "lucide-react";

export interface AskQuestionPayload {
  session_id: string;
  request_id: string;
  question: string;
  options: string[];
}

interface Props {
  payload: AskQuestionPayload;
  onAnswer: (answer: string) => void;
  onDismiss: () => void;
}

export const AskQuestionCard: React.FC<Props> = ({ payload, onAnswer, onDismiss }) => {
  const [reply, setReply] = useState("");

  const submit = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    setReply("");
    onAnswer(clean);
  };

  return (
    <div className="mb-2 space-y-2 rounded-xl border border-accent-500/40 bg-zinc-950/90 p-3 text-[11.5px]">
      <div className="flex items-start gap-2 font-medium text-zinc-100">
        <HelpCircle size={14} className="mt-0.5 shrink-0 text-accent-400" />
        <div className="min-w-0 flex-1">{payload.question}</div>
        {payload.request_id && (
          <span className="shrink-0 rounded bg-accent-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-accent-300">
            Waiting
          </span>
        )}
      </div>

      {payload.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {payload.options.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => submit(opt)}
              className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 transition hover:border-accent-500 hover:bg-accent-500/15"
            >
              {opt}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <input
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && reply.trim()) {
              submit(reply);
            }
          }}
          placeholder="Type your answer…"
          className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-100 outline-none focus:border-accent-500"
        />
        <button
          type="button"
          disabled={!reply.trim()}
          onClick={() => submit(reply)}
          className="rounded-md bg-accent-600 px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-accent-500 disabled:opacity-40"
        >
          Reply
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-zinc-200"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
};
