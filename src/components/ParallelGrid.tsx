import React from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUp, ChevronRight, Loader2, Square, X } from "lucide-react";
import { CustomSelect } from "./CustomSelect";
import { MarkdownView } from "./MarkdownView";
import { getProviderMeta } from "./Sidebar";
import { ToolCard } from "./ToolCard";
import { ConfirmButton } from "./ui";
import type { AgentSession, ProviderId } from "../types";

interface Props {
  activeSession: AgentSession | null;
  secondarySession: AgentSession | null;
  sessions: AgentSession[];
  activeId: string | null;
  secondaryDraft: string;
  onDraftChange: (v: string) => void;
  onSelectSecondary: (id: string) => void;
  onSwapWithPrimary: (secondaryId: string) => void;
  onClose: () => void;
  onSpawnSession: (provider: ProviderId) => void;
  onDispatchPrompt: (sessionId: string, text: string, attachments: string[]) => void;
  onRunInTerminal?: (command: string) => void;
  notify: (msg: string) => void;
}

export const ParallelGrid: React.FC<Props> = ({
  activeSession,
  secondarySession,
  sessions,
  activeId,
  secondaryDraft,
  onDraftChange,
  onSelectSecondary,
  onSwapWithPrimary,
  onClose,
  onSpawnSession,
  onDispatchPrompt,
  onRunInTerminal,
  notify,
}) => {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-zinc-800/70 bg-zinc-950">
      <div className="flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-900/30 px-3">
        <div className="flex min-w-0 items-center gap-2">
          {secondarySession && (
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                secondarySession.status === "running"
                  ? "animate-pulse bg-accent-400"
                  : getProviderMeta(secondarySession.provider).dot
              }`}
            />
          )}
          <CustomSelect
            ariaLabel="Secondary session"
            placement="down"
            value={secondarySession?.id ?? ""}
            onChange={onSelectSecondary}
            menuClassName="min-w-[240px]"
            options={sessions
              .filter((s) => s.id !== activeId)
              .map((s) => ({
                value: s.id,
                label: s.title,
                sub: getProviderMeta(s.provider).label,
              }))}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {secondarySession && secondarySession.branch && activeSession && (
            <ConfirmButton
              confirmLabel="Merge"
              confirmClassName="rounded-md bg-accent-600 px-2 py-1 text-[10.5px] font-medium text-white hover:bg-accent-500"
              onConfirm={() => {
                invoke("git_merge_branch", {
                  repoPath: activeSession.cwd,
                  branchName: secondarySession.branch,
                })
                  .then(() => notify(`Merged winner "${secondarySession.branch}"!`))
                  .catch((e) => notify(`Merge failed: ${String(e)}`));
              }}
              className="rounded-md border border-accent-500/40 bg-accent-500/10 px-2 py-1 text-[10.5px] font-medium text-accent-300 transition hover:bg-accent-500/20"
              title="Merge this Arena branch as winner"
            >
              Keep Winner
            </ConfirmButton>
          )}
          {secondarySession && (
            <button
              type="button"
              onClick={() => onSwapWithPrimary(secondarySession.id)}
              className="rounded-md px-2 py-1 text-[10.5px] font-medium text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
              title="Swap with primary pane"
            >
              Focus
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            title="Close split pane"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {!secondarySession ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-xs text-zinc-500">
            <div>Open another session to watch two agents side by side.</div>
            <button
              type="button"
              onClick={() => onSpawnSession("codex")}
              className="mt-3 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-200 hover:bg-zinc-800"
            >
              + Start parallel session
            </button>
          </div>
        ) : (
          <div className="mx-auto max-w-[680px] space-y-5">
            {secondarySession.messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl bg-zinc-900 px-3.5 py-2 text-[12.5px] leading-relaxed text-zinc-100 ring-1 ring-zinc-800/80">
                    {m.text}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="space-y-2 text-[12.5px] leading-relaxed text-zinc-200">
                  {m.blocks && m.blocks.length > 0 ? (
                    <div className="space-y-2">
                      {m.blocks.map((b, bi) =>
                        b.type === "thought" ? (
                          <details key={`th-${bi}`} className="group text-[11.5px] text-zinc-500">
                            <summary className="inline-flex cursor-pointer list-none items-center gap-1 hover:text-zinc-300">
                              <ChevronRight size={12} className="transition group-open:rotate-90" />
                              <span>Thought</span>
                            </summary>
                            <pre className="mt-1.5 whitespace-pre-wrap border-l border-zinc-800 pl-3 font-mono text-[11px] leading-5 text-zinc-400">
                              {b.text}
                            </pre>
                          </details>
                        ) : b.type === "tool" ? (
                          <ToolCard
                            key={b.tool.id ?? `tc-${bi}`}
                            name={b.tool.name}
                            input={b.tool.input}
                            output={b.tool.output}
                            status={b.tool.status}
                            exitCode={b.tool.exitCode}
                            durationMs={b.tool.durationMs}
                            diff={b.tool.diff}
                            isSubagent={b.tool.isSubagent}
                            subagentRole={b.tool.subagentRole}
                            onRunInTerminal={onRunInTerminal}
                          />
                        ) : (
                          <MarkdownView key={`tx-${bi}`} text={b.text} />
                        )
                      )}
                    </div>
                  ) : (
                    <>
                      {m.tools && m.tools.length > 0 && (
                        <div className="space-y-1">
                          {m.tools.map((t, i) => (
                            <ToolCard
                              key={t.id ?? i}
                              name={t.name}
                              input={t.input}
                              output={t.output}
                              status={t.status}
                              exitCode={t.exitCode}
                              durationMs={t.durationMs}
                              diff={t.diff}
                              isSubagent={t.isSubagent}
                              subagentRole={t.subagentRole}
                              onRunInTerminal={onRunInTerminal}
                            />
                          ))}
                        </div>
                      )}
                      {m.text ? (
                        <MarkdownView text={m.text} />
                      ) : secondarySession.status === "running" ? (
                        <div className="inline-flex items-center gap-2 text-xs text-zinc-500">
                          <Loader2 size={12} className="animate-spin text-accent-400" />
                          Working…
                        </div>
                      ) : null}
                    </>
                  )}
                  {m.cancelled && (
                    <div className="inline-flex items-center rounded bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-400 ring-1 ring-zinc-800">
                      Stopped
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </div>

      {secondarySession && (
        <div className="shrink-0 border-t border-zinc-800/70 bg-zinc-950 px-4 py-2.5">
          <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/90 px-3 py-1.5 focus-within:border-zinc-600">
            <input
              value={secondaryDraft}
              onChange={(e) => onDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && secondaryDraft.trim()) {
                  e.preventDefault();
                  const txt = secondaryDraft.trim();
                  onDraftChange("");
                  onDispatchPrompt(secondarySession.id, txt, []);
                }
              }}
              placeholder={`Message ${getProviderMeta(secondarySession.provider).label}…`}
              className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500"
            />
            {secondarySession.status === "running" && (
              <button
                type="button"
                onClick={() =>
                  invoke("stop_session", { sessionId: secondarySession.id }).catch(() => {})
                }
                className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-500/20 text-rose-300 hover:bg-rose-500/35"
                title="Stop secondary agent"
              >
                <Square size={9} fill="currentColor" />
              </button>
            )}
            <button
              type="button"
              disabled={!secondaryDraft.trim()}
              onClick={() => {
                const txt = secondaryDraft.trim();
                onDraftChange("");
                onDispatchPrompt(secondarySession.id, txt, []);
              }}
              className="flex h-6 w-6 items-center justify-center rounded-full bg-zinc-100 text-zinc-950 transition hover:opacity-90 disabled:bg-zinc-800 disabled:text-zinc-500"
              title="Send to secondary agent"
            >
              <ArrowUp size={12} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
