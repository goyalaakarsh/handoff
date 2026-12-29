import React, { useEffect, useState } from "react";
import { HelpCircle } from "lucide-react";

export interface AskQuestionItem {
  question: string;
  options: string[];
  is_multi_select?: boolean;
}

export interface AskQuestionPayload {
  session_id: string;
  request_id: string;
  question: string;
  options: string[];
  questions?: AskQuestionItem[];
}

interface Props {
  payload: AskQuestionPayload;
  onAnswer: (answer: string) => void;
  onDismiss: () => void;
}

export const AskQuestionCard: React.FC<Props> = ({ payload, onAnswer, onDismiss }) => {
  const items: AskQuestionItem[] =
    payload.questions && payload.questions.length > 0
      ? payload.questions
      : [{ question: payload.question, options: payload.options, is_multi_select: false }];
  const isMultiQuestion = items.length > 1;

  const [reply, setReply] = useState("");
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});

  useEffect(() => {
    setReply("");
    setSelected({});
    setCustom({});
  }, [payload.request_id, payload.question]);

  const submitSingle = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    setReply("");
    onAnswer(clean);
  };

  const toggleOption = (qIdx: number, opt: string, multi: boolean) => {
    setSelected((prev) => {
      const cur = prev[qIdx] ?? [];
      if (!multi) {
        return { ...prev, [qIdx]: [opt] };
      }
      const next = cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt];
      return { ...prev, [qIdx]: next };
    });
    if (!multi) {
      setCustom((prev) => ({ ...prev, [qIdx]: "" }));
    }
  };

  const getAnswerText = (qIdx: number): string => {
    const picks = selected[qIdx] ?? [];
    const extra = (custom[qIdx] ?? "").trim();
    if (picks.length > 0 && extra) return `${picks.join(", ")} (${extra})`;
    if (picks.length > 0) return picks.join(", ");
    return extra;
  };

  const answeredCount = items.reduce(
    (acc, _, i) => (getAnswerText(i) ? acc + 1 : acc),
    0
  );

  const submitAll = () => {
    const lines = items
      .map((item, i) => {
        const ans = getAnswerText(i);
        return ans ? `${i + 1}. ${item.question} -> ${ans}` : "";
      })
      .filter(Boolean);
    if (lines.length === 0) return;
    onAnswer(lines.join("\n"));
  };

  if (!isMultiQuestion) {
    const item = items[0];
    return (
      <div className="mb-2 space-y-2 rounded-xl border border-accent-500/40 bg-zinc-950/90 p-3 text-[11.5px]">
        <div className="flex items-start gap-2 font-medium text-zinc-100">
          <HelpCircle size={14} className="mt-0.5 shrink-0 text-accent-400" />
          <div className="min-w-0 flex-1">{item.question}</div>
          {payload.request_id && (
            <span className="shrink-0 rounded bg-accent-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-accent-300">
              Waiting
            </span>
          )}
        </div>

        {item.options.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {item.options.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => submitSingle(opt)}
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
                submitSingle(reply);
              }
            }}
            placeholder="Type your answer…"
            aria-label="Your answer"
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-100 outline-none focus:border-accent-500"
          />
          <button
            type="button"
            disabled={!reply.trim()}
            onClick={() => submitSingle(reply)}
            className="rounded-lg bg-accent-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-accent-500 disabled:opacity-40"
          >
            Reply
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg px-2 py-1.5 text-[11px] text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
          >
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mb-2 space-y-2.5 rounded-xl border border-accent-500/40 bg-zinc-950/90 p-3 text-[11.5px]">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium text-zinc-100">
          <HelpCircle size={14} className="shrink-0 text-accent-400" />
          <span>{items.length} questions</span>
        </div>
        <span className="shrink-0 rounded bg-accent-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-accent-300">
          {answeredCount}/{items.length} answered
        </span>
      </div>

      <div className="max-h-60 space-y-2.5 overflow-y-auto pr-1">
        {items.map((item, qIdx) => {
          const picks = selected[qIdx] ?? [];
          const multi = Boolean(item.is_multi_select);
          return (
            <div
              key={`${qIdx}-${item.question}`}
              className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 p-2.5"
            >
              <div className="flex items-start justify-between gap-2 text-[11px] font-medium text-zinc-100">
                <span>
                  <span className="mr-1.5 font-mono text-[10px] text-zinc-500">{qIdx + 1}.</span>
                  {item.question}
                </span>
                {multi && (
                  <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9px] text-zinc-400">
                    multi
                  </span>
                )}
              </div>
              {item.options.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {item.options.map((opt) => {
                    const active = picks.includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleOption(qIdx, opt, multi)}
                        className={`rounded-lg border px-2.5 py-1 text-[11px] transition ${
                          active
                            ? "border-accent-500 bg-accent-500/20 text-accent-100"
                            : "border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-accent-500/70 hover:bg-accent-500/10"
                        }`}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                value={custom[qIdx] ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  setCustom((prev) => ({ ...prev, [qIdx]: val }));
                  if (!multi && val.trim()) {
                    setSelected((prev) => ({ ...prev, [qIdx]: [] }));
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && answeredCount > 0) {
                    e.preventDefault();
                    submitAll();
                  }
                }}
                aria-label={`Custom answer for question ${qIdx + 1}`}
                placeholder="Or type a custom answer… (Ctrl+Enter to submit)"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-100 outline-none focus:border-accent-500"
              />
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-md px-2 py-1 text-[10.5px] text-zinc-500 hover:text-zinc-200"
        >
          Dismiss
        </button>
        <button
          type="button"
          disabled={answeredCount === 0}
          onClick={submitAll}
          className="rounded-md bg-accent-600 px-3 py-1 text-[10.5px] font-semibold text-white hover:bg-accent-500 disabled:opacity-40"
        >
          Submit answers ({answeredCount}/{items.length})
        </button>
      </div>
    </div>
  );
};
