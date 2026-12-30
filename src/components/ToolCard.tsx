import React, { useMemo, useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronRight,
  Circle,
  FileText,
  HelpCircle,
  ListChecks,
  Loader2,
  Pencil,
  Play,
  Search,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { DiffView } from "./DiffView";

interface Props {
  name: string;
  input: string;
  output?: string;
  status?: "running" | "done" | "error";
  exitCode?: number;
  durationMs?: number;
  diff?: string;
  isSubagent?: boolean;
  subagentRole?: string;
  compact?: boolean;
  onRunInTerminal?: (command: string) => void;
}

const OUTPUT_TRUNCATE_LIMIT = 2400;

function isShellLikeString(s: string): boolean {
  const t = s.trim().toLowerCase();
  return (
    t.startsWith("node ") ||
    t.startsWith("npm ") ||
    t.startsWith("pnpm ") ||
    t.startsWith("npx ") ||
    t.startsWith("yarn ") ||
    t.startsWith("python ") ||
    t.startsWith("python3 ") ||
    t.startsWith("git ") ||
    t.startsWith("cargo ") ||
    t.startsWith("rustc ") ||
    t.startsWith("powershell ") ||
    t.startsWith("select-string ") ||
    t.startsWith("get-content ") ||
    t.startsWith("get-childitem ") ||
    t.startsWith("dir ") ||
    t.startsWith("ls ") ||
    t.startsWith("cat ") ||
    t.startsWith("echo ") ||
    t.startsWith("curl ") ||
    t.startsWith("rg ")
  );
}

function isShellTool(name: string, input: string, exitCode?: number): boolean {
  if (exitCode !== undefined) return true;
  const n = name.toLowerCase();
  if (
    n.includes("bash") ||
    n.includes("shell") ||
    n.includes("cmd") ||
    n.includes("exec") ||
    n.includes("run_command") ||
    n.includes("terminal")
  ) {
    return true;
  }
  if (isShellLikeString(name)) return true;
  const cmd = extractCommand(input);
  if (cmd && isShellLikeString(cmd)) return true;
  return false;
}

function isDangerousCommand(shell: boolean, raw: string): boolean {
  if (!shell) return false;
  return /\b(rm\s+-rf|git\s+reset\s+--hard|git\s+clean\s+-fd|drop\s+table|format\s+[a-z]:|del\s+\/s|remove-item\s+.*-recurse)\b/i.test(
    raw
  );
}

function extractCommand(raw: string): string | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === "string" && obj.trim()) return obj.trim();
    for (const key of ["command", "CommandLine", "cmd"]) {
      if (typeof obj?.[key] === "string" && obj[key].trim()) {
        return obj[key].trim();
      }
    }
    if (obj?.input && typeof obj.input === "object") {
      return extractCommand(JSON.stringify(obj.input));
    }
    return null;
  } catch {
    return isShellLikeString(raw) ? raw.trim() : null;
  }
}

function summarizeInput(raw: string): string {
  if (!raw) return "";
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === "string") return obj;
    for (const key of [
      "command",
      "CommandLine",
      "file_path",
      "path",
      "Path",
      "TargetFile",
      "pattern",
      "query",
      "url",
      "description",
      "Role",
    ]) {
      if (typeof obj?.[key] === "string" && obj[key].trim()) {
        return obj[key].trim();
      }
    }
    if (obj?.input && typeof obj.input === "object") {
      return summarizeInput(JSON.stringify(obj.input));
    }
    return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
  } catch {
    return raw.length > 90 ? `${raw.slice(0, 90)}…` : raw;
  }
}

function parseStepsPayload(raw: string): { title: string; status: string }[] | null {
  try {
    const obj = JSON.parse(raw);
    const arr = Array.isArray(obj?.steps) ? obj.steps : null;
    if (!arr || arr.length === 0) return null;
    return arr
      .filter((s: unknown) => typeof s === "object" && s !== null)
      .map((s: Record<string, unknown>) => ({
        title: String(s.title ?? s.content ?? "Step"),
        status: String(s.status ?? "pending"),
      }));
  } catch {
    return null;
  }
}

function parseAskQuestionPayload(
  raw: string
): { question: string; options: string[] } | null {
  try {
    const obj = JSON.parse(raw);
    const first = Array.isArray(obj?.questions) ? obj.questions[0] : obj;
    if (!first || typeof first.question !== "string") return null;
    const opts = Array.isArray(first.options)
      ? first.options.map((o: unknown) =>
          typeof o === "string"
            ? o
            : String((o as Record<string, unknown>)?.label ?? "")
        )
      : [];
    return { question: first.question, options: opts.filter(Boolean) };
  } catch {
    return null;
  }
}

function prettyInput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function pickIcon(name: string, shell: boolean, isSubagent?: boolean) {
  if (isSubagent) return Bot;
  if (shell) return Terminal;
  const n = name.toLowerCase();
  if (n.includes("read") || n.includes("file") || n.includes("cat")) return FileText;
  if (n.includes("edit") || n.includes("write") || n.includes("patch")) return Pencil;
  if (n.includes("search") || n.includes("grep") || n.includes("glob") || n.includes("find"))
    return Search;
  if (n.includes("subagent") || n.includes("agent")) return Bot;
  return Wrench;
}

export const ToolCard: React.FC<Props> = React.memo(({
  name,
  input,
  output,
  status,
  exitCode,
  durationMs,
  diff,
  isSubagent,
  subagentRole,
  compact,
  onRunInTerminal,
}) => {
  const [open, setOpen] = useState(false);
  const [showFullOutput, setShowFullOutput] = useState(false);

  const lowerName = name.toLowerCase();
  const isStepsTool = lowerName.includes("update_steps");
  const isAskQuestionTool = lowerName.includes("ask_question");

  const stepsList = useMemo(
    () => (isStepsTool ? parseStepsPayload(input) : null),
    [isStepsTool, input]
  );
  const askData = useMemo(
    () => (isAskQuestionTool ? parseAskQuestionPayload(input) : null),
    [isAskQuestionTool, input]
  );

  const shell = useMemo(
    () => !isStepsTool && !isAskQuestionTool && isShellTool(name, input, exitCode),
    [isStepsTool, isAskQuestionTool, name, input, exitCode]
  );
  const summary = useMemo(() => summarizeInput(input), [input]);
  const dangerous = useMemo(() => isDangerousCommand(shell, input || name), [shell, input, name]);
  const shellCmd = useMemo(
    () => (shell ? extractCommand(input) || (isShellLikeString(name) ? name : null) : null),
    [shell, input, name]
  );

  // Deduplicate when ACP sends the full command string as `name`
  const { displayLabel, displaySummary } = useMemo(() => {
    const trimmedName = name.trim();
    const trimmedSum = summary.trim();
    if (
      shell &&
      (trimmedName.length > 28 ||
        trimmedName === trimmedSum ||
        (trimmedSum && trimmedName.includes(trimmedSum.slice(0, 20))))
    ) {
      return { displayLabel: "Shell", displaySummary: trimmedSum || trimmedName };
    }
    if (trimmedSum && trimmedSum === trimmedName) {
      return { displayLabel: shell ? "Shell" : trimmedName, displaySummary: shell ? trimmedSum : "" };
    }
    // Avoid duplicating path when name already contains the relative suffix of summary (e.g. "File handoff/src/App.tsx" + "E:\Projects\handoff\src\App.tsx")
    const normName = trimmedName.replace(/\\/g, "/").replace(/^file\s+/i, "").trim().toLowerCase();
    const normSum = trimmedSum.replace(/\\/g, "/").trim().toLowerCase();
    if (normName && normSum && (normSum === normName || normSum.endsWith(`/${normName}`) || normName.endsWith(`/${normSum}`))) {
      return {
        displayLabel: subagentRole ? `${trimmedName} · ${subagentRole}` : trimmedName,
        displaySummary: "",
      };
    }
    return {
      displayLabel: subagentRole ? `${trimmedName} · ${subagentRole}` : trimmedName,
      displaySummary: trimmedSum,
    };
  }, [name, summary, shell, subagentRole]);

  const Icon = pickIcon(name, shell, isSubagent);
  const isErr = status === "error" || (exitCode !== undefined && exitCode !== 0);
  const isTruncated = Boolean(output && output.length > OUTPUT_TRUNCATE_LIMIT && !showFullOutput);
  const renderedOutput =
    output && isTruncated ? `${output.slice(0, OUTPUT_TRUNCATE_LIMIT)}\n…` : output;

  // Compact `update_steps` checklist pill
  if (isStepsTool && stepsList) {
    const doneCount = stepsList.filter((s) => s.status === "done").length;
    return (
      <div className="overflow-hidden rounded-lg border border-zinc-800/70 bg-zinc-900/30">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] hover:bg-zinc-900/60"
        >
          <ChevronRight
            size={11}
            className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <ListChecks size={11} className="shrink-0 text-accent-400/80" />
          <span className="font-medium text-zinc-200">Steps</span>
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-300">
            {doneCount}/{stepsList.length} done
          </span>
        </button>
        {open && (
          <div className="space-y-1 border-t border-zinc-800/60 bg-zinc-950/70 px-3 py-2 text-[11px]">
            {stepsList.map((st, idx) => (
              <div key={idx} className="flex items-center gap-2">
                {st.status === "done" ? (
                  <CheckCircle2 size={11} className="shrink-0 text-emerald-400" />
                ) : st.status === "in_progress" ? (
                  <Loader2 size={11} className="shrink-0 animate-spin text-accent-400" />
                ) : st.status === "failed" ? (
                  <XCircle size={11} className="shrink-0 text-rose-400" />
                ) : (
                  <Circle size={11} className="shrink-0 text-zinc-600" />
                )}
                <span
                  className={
                    st.status === "done" ? "text-zinc-400 line-through" : "text-zinc-200"
                  }
                >
                  {st.title}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Compact `ask_question` tool summary (never shows a dead spinning row)
  if (isAskQuestionTool && askData) {
    return (
      <div className="overflow-hidden rounded-lg border border-accent-500/30 bg-accent-500/5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] hover:bg-zinc-900/50"
        >
          <ChevronRight
            size={11}
            className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <HelpCircle size={11} className="shrink-0 text-accent-400" />
          <span className="shrink-0 font-medium text-accent-200">Asked user</span>
          <span className="min-w-0 flex-1 truncate text-[10.5px] text-zinc-400">
            {askData.question}
          </span>
        </button>
        {open && (
          <div className="space-y-1.5 border-t border-accent-500/20 bg-zinc-950/70 px-3 py-2 text-[11px]">
            <div className="text-zinc-200">{askData.question}</div>
            {askData.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {askData.options.map((opt) => (
                  <span
                    key={opt}
                    className="rounded border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300"
                  >
                    {opt}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // Distinct nested card layout for subagents / delegation
  if (isSubagent) {
    return (
      <div className="overflow-hidden rounded-xl border border-accent-500/35 bg-accent-500/5">
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left text-[11.5px]"
          >
            <ChevronRight
              size={11}
              className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-90" : ""}`}
            />
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent-500/15 text-accent-300">
              <Bot size={11} />
            </span>
            <span className="min-w-0 truncate font-semibold text-zinc-100">
              {subagentRole || name}
            </span>
            <span className="shrink-0 rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-400">
              Subagent
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-1.5 font-mono text-[9.5px]">
            {durationMs !== undefined && durationMs > 0 && (
              <span className="text-zinc-500">{(durationMs / 1000).toFixed(1)}s</span>
            )}
            {status === "running" ? (
              <span className="inline-flex items-center gap-1 rounded bg-accent-500/15 px-1.5 py-0.5 text-accent-300">
                <Loader2 size={9} className="animate-spin" /> Running
              </span>
            ) : isErr ? (
              <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300">Failed</span>
            ) : (
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">Done</span>
            )}
          </div>
        </div>
        {open && (input || output) && (
          <div className="divide-y divide-zinc-800/70 border-t border-accent-500/20 bg-zinc-950/85">
            {renderedOutput && (
              <pre className="max-h-56 overflow-auto whitespace-pre-wrap p-2.5 font-mono text-[10px] leading-5 text-zinc-200">
                {renderedOutput}
              </pre>
            )}
            {input && (
              <pre className="max-h-40 overflow-auto p-2.5 font-mono text-[10px] leading-5 text-zinc-400">
                {prettyInput(input)}
              </pre>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`overflow-hidden rounded-lg transition-colors ${
        dangerous || isErr
          ? "border border-rose-500/40 bg-rose-500/10"
          : status === "running"
            ? "border border-accent-500/35 bg-accent-500/5"
            : open
              ? "border border-zinc-800 bg-zinc-900/50"
              : compact
                ? "border border-transparent hover:bg-zinc-900/45"
                : "border border-zinc-800/40 bg-zinc-900/20 hover:border-zinc-800"
      }`}
    >
      <div className="flex w-full items-center gap-1 overflow-hidden pr-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden px-2.5 py-1.5 text-left text-[11px] transition hover:bg-zinc-900/70"
        >
          <ChevronRight
            size={11}
            className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-90" : ""}`}
          />
          <Icon
            size={11}
            className={`shrink-0 ${
              dangerous || isErr ? "text-rose-400" : "text-accent-400/80"
            }`}
          />
          <span
            className={`${
              displaySummary ? "max-w-[160px] shrink-0" : "min-w-0 flex-1"
            } truncate font-mono font-medium text-zinc-200`}
            title={displayLabel}
          >
            {displayLabel}
          </span>
          {dangerous && (
            <span className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-rose-300">
              Risky
            </span>
          )}
          {displaySummary && (
            <span
              className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-zinc-500"
              title={displaySummary}
            >
              {displaySummary}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[9.5px]">
          {durationMs !== undefined && durationMs > 0 && (
            <span className="text-zinc-500">{(durationMs / 1000).toFixed(1)}s</span>
          )}
          {exitCode !== undefined && (
            <span
              className={`rounded px-1 py-0.5 ${
                exitCode === 0
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              exit {exitCode}
            </span>
          )}
          {status === "running" && (
            <Loader2 size={10} className="animate-spin text-accent-400" />
          )}
          {status === "done" && exitCode === undefined && (
            <CheckCircle2 size={10} className="text-emerald-400/80" />
          )}
          {isErr && exitCode === undefined && (
            <XCircle size={10} className="text-rose-400" />
          )}
          {shellCmd && onRunInTerminal && (
            <button
              type="button"
              onClick={() => onRunInTerminal(shellCmd)}
              className="inline-flex items-center gap-0.5 rounded bg-zinc-800 px-1.5 py-0.5 text-[9.5px] text-zinc-300 hover:bg-zinc-700 hover:text-white"
              title="Run command in embedded terminal"
            >
              <Play size={8} /> Run
            </button>
          )}
        </div>
      </div>

      {open && (input || output || diff) && (
        <div className="divide-y divide-zinc-800/70 border-t border-zinc-800/70 bg-zinc-950/90">
          {input && (
            <pre className="max-h-48 overflow-auto p-2.5 font-mono text-[10px] leading-5 text-zinc-400">
              {prettyInput(input)}
            </pre>
          )}
          {diff && (
            <div className="p-2">
              <DiffView diff={diff} maxLines={160} wrap />
            </div>
          )}
          {renderedOutput && (
            <div>
              <pre
                className={`max-h-60 overflow-auto p-2.5 font-mono text-[10px] leading-5 ${
                  isErr ? "text-rose-300/90" : "text-emerald-300/85"
                }`}
              >
                {renderedOutput}
              </pre>
              {output && output.length > OUTPUT_TRUNCATE_LIMIT && (
                <button
                  type="button"
                  onClick={() => setShowFullOutput((v) => !v)}
                  className="w-full border-t border-zinc-800/60 py-1 text-center text-[10px] text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                >
                  {showFullOutput
                    ? "Collapse output"
                    : `Show full output (${output.length.toLocaleString()} chars)`}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
