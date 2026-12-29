import React from "react";
import { ArrowLeft, Copy } from "lucide-react";

const PROMPTS = [
  {
    title: "Architecture Audit",
    tag: "Review",
    body: "Audit this repository's architecture, hot paths, error handling, and security boundaries. Return a prioritized table of P0/P1/P2 findings with exact file paths.",
  },
  {
    title: "Minimal Safe Bugfix",
    tag: "Fix",
    body: "Reproduce the bug, identify the root cause, write the smallest possible fix with zero unrelated refactors, and run the relevant tests.",
  },
  {
    title: "UI Polish Pass",
    tag: "UX",
    body: "Review spacing, contrast, overflow behavior at 960px width, focus states, and loading indicators. Apply crisp improvements without adding bloat.",
  },
  {
    title: "Parallel Worktree Feature",
    tag: "Workflow",
    body: "Implement this feature cleanly inside the isolated git worktree branch. Keep commits focused and summarize every modified file when done.",
  },
];

interface Props {
  onUsePrompt: (text: string) => void;
  onClose: () => void;
  notify: (msg: string) => void;
  embedded?: boolean;
}

export const GuideView: React.FC<Props> = ({
  onUsePrompt,
  onClose,
  notify,
  embedded = false,
}) => {
  return (
    <div
      className={
        embedded
          ? "text-xs"
          : "fixed inset-x-0 top-[48px] bottom-[24px] z-40 overflow-y-auto bg-zinc-950 p-6 text-xs"
      }
    >
      <div className={embedded ? "w-full space-y-6" : "mx-auto max-w-5xl space-y-6"}>
        <div className="flex items-center gap-3">
          {!embedded && (
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
            >
              <ArrowLeft size={13} /> Back
            </button>
          )}
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Prompts & Guide</h2>
            <p className="mt-0.5 text-[11.5px] text-zinc-400">
              Reusable starter prompts and keyboard controls for running parallel agents fast.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {PROMPTS.map((p) => (
            <div
              key={p.title}
              className="flex flex-col justify-between rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-100">{p.title}</span>
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                    {p.tag}
                  </span>
                </div>
                <p className="mt-2 text-[11.5px] leading-relaxed text-zinc-400">{p.body}</p>
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  onClick={() => onUsePrompt(p.body)}
                  className="rounded-md bg-accent-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-accent-500"
                >
                  Insert in Composer
                </button>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(p.body);
                    notify("Copied prompt");
                  }}
                  className="flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                >
                  <Copy size={11} /> Copy
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
            Keyboard Shortcuts
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              ["Enter (or Ctrl+Enter)", "Send prompt (configurable in Settings)"],
              ["Ctrl + Shift + N", "New parallel agent session"],
              ["Ctrl + Plus / Minus / 0", "Zoom UI in / out / reset"],
              ["Esc", "Close active overlay view"],
            ].map(([k, d]) => (
              <div
                key={k}
                className="flex items-center justify-between rounded bg-zinc-950 px-3 py-1.5"
              >
                <span className="text-zinc-300">{d}</span>
                <kbd className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-accent-300">
                  {k}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
