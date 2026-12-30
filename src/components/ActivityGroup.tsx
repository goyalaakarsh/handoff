import React, { useMemo, useState } from "react";
import { ChevronRight, Loader2 } from "lucide-react";
import type { MessageBlock, ToolCallItem } from "../types";
import { ToolCard } from "./ToolCard";

type ToolCategory =
  | "read"
  | "edit"
  | "shell"
  | "search"
  | "subagent"
  | "steps"
  | "other";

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

function extractField(raw: string, keys: string[]): string | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === "string" && obj.trim()) return obj.trim();
    for (const k of keys) {
      if (typeof obj?.[k] === "string" && obj[k].trim()) {
        return obj[k].trim();
      }
    }
    if (obj?.input && typeof obj.input === "object") {
      return extractField(JSON.stringify(obj.input), keys);
    }
    return null;
  } catch {
    return null;
  }
}

function classifyTool(tool: ToolCallItem): ToolCategory {
  if (tool.isSubagent) return "subagent";
  const n = tool.name.toLowerCase();
  if (n.includes("update_steps")) return "steps";
  if (
    tool.exitCode !== undefined ||
    n.includes("bash") ||
    n.includes("shell") ||
    n.includes("cmd") ||
    n.includes("exec") ||
    n.includes("run_command") ||
    n.includes("terminal") ||
    isShellLikeString(tool.name)
  ) {
    return "shell";
  }
  const cmd = extractField(tool.input, ["command", "CommandLine", "cmd"]);
  if (cmd && isShellLikeString(cmd)) return "shell";
  if (n.includes("edit") || n.includes("write") || n.includes("patch")) return "edit";
  if (n.includes("search") || n.includes("grep") || n.includes("glob") || n.includes("find"))
    return "search";
  if (n.includes("read") || n.includes("file") || n.includes("cat")) return "read";
  if (n.includes("subagent") || n.includes("agent")) return "subagent";
  return "other";
}

function baseName(filePath: string): string {
  const parts = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || filePath;
}

function truncate(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function describeSingleTool(tool: ToolCallItem, active: boolean): string {
  const cat = classifyTool(tool);
  const path = extractField(tool.input, ["file_path", "path", "Path", "TargetFile"]);
  const cmd =
    extractField(tool.input, ["command", "CommandLine", "cmd"]) ||
    (isShellLikeString(tool.name) ? tool.name : null);
  const query = extractField(tool.input, ["pattern", "query", "url"]);

  switch (cat) {
    case "read": {
      const target = path ? baseName(path) : baseName(tool.name.replace(/^file\s+/i, ""));
      return `${active ? "Reading" : "Read"} ${truncate(target || "file", 36)}`;
    }
    case "edit": {
      const target = path ? baseName(path) : "file";
      return `${active ? "Editing" : "Edited"} ${truncate(target, 36)}`;
    }
    case "shell": {
      const target = cmd ? truncate(cmd, 42) : "command";
      return `${active ? "Running" : "Ran"} ${target}`;
    }
    case "search": {
      const target = query ? `“${truncate(query, 28)}”` : "files";
      return `${active ? "Searching" : "Searched"} ${target}`;
    }
    case "subagent": {
      const role = tool.subagentRole || tool.name;
      return `${active ? "Running" : "Subagent"} · ${truncate(role, 32)}`;
    }
    case "steps":
      return active ? "Updating steps" : "Updated steps";
    default: {
      const label = tool.name.replace(/^file\s+/i, "");
      return truncate(label || "Used tool", 36);
    }
  }
}

function formatCountLabel(cat: ToolCategory, count: number): string {
  switch (cat) {
    case "read":
      return count === 1 ? "read 1 file" : `read ${count} files`;
    case "edit":
      return count === 1 ? "edited 1 file" : `edited ${count} files`;
    case "shell":
      return count === 1 ? "ran 1 command" : `ran ${count} commands`;
    case "search":
      return count === 1 ? "1 search" : `${count} searches`;
    case "subagent":
      return count === 1 ? "1 subagent" : `${count} subagents`;
    case "steps":
      return count === 1 ? "1 plan update" : `${count} plan updates`;
    default:
      return count === 1 ? "1 tool call" : `${count} tool calls`;
  }
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function buildSummary(tools: ToolCallItem[]): {
  label: string;
  running: boolean;
  runningLabel: string | null;
  errorCount: number;
  totalDurationMs: number;
} {
  const counts = new Map<ToolCategory, number>();
  let runningTool: ToolCallItem | null = null;
  let errorCount = 0;
  let totalDurationMs = 0;

  for (const t of tools) {
    const cat = classifyTool(t);
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
    if (t.status === "running") runningTool = t;
    if (t.status === "error" || (t.exitCode !== undefined && t.exitCode !== 0)) {
      errorCount++;
    }
    if (t.durationMs && t.durationMs > 0) {
      totalDurationMs += t.durationMs;
    }
  }

  const running = runningTool !== null;
  const runningLabel = runningTool ? describeSingleTool(runningTool, true) : null;

  if (tools.length === 1) {
    return {
      label: describeSingleTool(tools[0], running),
      running,
      runningLabel,
      errorCount,
      totalDurationMs,
    };
  }

  const order: ToolCategory[] = [
    "read",
    "edit",
    "search",
    "shell",
    "subagent",
    "steps",
    "other",
  ];
  const parts: string[] = [];
  let shownCount = 0;
  for (const cat of order) {
    const n = counts.get(cat) ?? 0;
    if (n === 0) continue;
    if (parts.length < 3) {
      parts.push(formatCountLabel(cat, n));
      shownCount += n;
    }
  }
  const remaining = tools.length - shownCount;
  if (remaining > 0) {
    parts.push(`+${remaining} more`);
  }

  const base = capitalize(parts.join(", "));
  return {
    label: base,
    running,
    runningLabel,
    errorCount,
    totalDurationMs,
  };
}

export type GroupedMessageBlock =
  | { type: "thought"; text: string; key: string }
  | { type: "text"; text: string; key: string }
  | { type: "tool_single"; tool: ToolCallItem; key: string }
  | { type: "tool_group"; tools: ToolCallItem[]; key: string };

export function groupMessageBlocks(blocks: MessageBlock[]): GroupedMessageBlock[] {
  const out: GroupedMessageBlock[] = [];
  let pendingTools: ToolCallItem[] = [];
  let pendingStartIdx = 0;

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    out.push({
      type: "tool_group",
      tools: pendingTools,
      key: pendingTools[0].id ? `tg-${pendingTools[0].id}` : `tg-${pendingStartIdx}`,
    });
    pendingTools = [];
  };

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "tool") {
      // Keep user-facing ask_question cards standalone
      if (b.tool.name.toLowerCase().includes("ask_question")) {
        flushTools();
        out.push({
          type: "tool_single",
          tool: b.tool,
          key: b.tool.id ?? `ts-${i}`,
        });
      } else {
        if (pendingTools.length === 0) pendingStartIdx = i;
        pendingTools.push(b.tool);
      }
    } else {
      flushTools();
      if (b.type === "thought") {
        out.push({ type: "thought", text: b.text, key: `th-${i}` });
      } else {
        out.push({ type: "text", text: b.text, key: `tx-${i}` });
      }
    }
  }
  flushTools();
  return out;
}

interface Props {
  tools: ToolCallItem[];
  defaultOpen?: boolean;
  onRunInTerminal?: (command: string) => void;
}

export const ActivityGroup: React.FC<Props> = React.memo(({
  tools,
  defaultOpen = false,
  onRunInTerminal,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  const summary = useMemo(() => buildSummary(tools), [tools]);

  if (tools.length === 0) return null;

  const durationText =
    summary.totalDurationMs >= 100
      ? `${(summary.totalDurationMs / 1000).toFixed(1)}s`
      : null;

  return (
    <div className="text-[11.5px] text-zinc-500">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="group inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 -ml-1 text-left transition-colors hover:bg-zinc-900/50 hover:text-zinc-300"
      >
        <ChevronRight
          size={12}
          className={`shrink-0 text-zinc-500 transition-transform duration-150 ${
            open ? "rotate-90" : ""
          }`}
        />
        {summary.running && (
          <Loader2
            size={11}
            className="shrink-0 animate-spin text-accent-400/80"
          />
        )}
        <span
          className={`truncate ${
            summary.running ? "text-zinc-400" : "text-zinc-500 group-hover:text-zinc-300"
          }`}
        >
          {summary.running && summary.runningLabel
            ? tools.length > 1
              ? `${summary.label} · ${summary.runningLabel}`
              : summary.runningLabel
            : summary.label}
        </span>
        {durationText && !summary.running && (
          <span className="shrink-0 font-mono text-[10px] text-zinc-600">
            · {durationText}
          </span>
        )}
        {summary.errorCount > 0 && (
          <span className="shrink-0 font-mono text-[10px] text-rose-400/90">
            · {summary.errorCount} failed
          </span>
        )}
      </button>

      {open && (
        <div className="mt-1.5 ml-1.5 space-y-1 border-l border-zinc-800/80 pl-3">
          {tools.map((t, i) => (
            <ToolCard
              key={t.id ?? `at-${i}`}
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
              compact
            />
          ))}
        </div>
      )}
    </div>
  );
});
