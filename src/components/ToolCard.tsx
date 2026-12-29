import React, { useMemo, useState } from "react";
import { ChevronRight, FileText, Pencil, Search, Terminal, Wrench } from "lucide-react";

interface Props {
  name: string;
  input: string;
  output?: string;
}

function isDangerousCommand(name: string, raw: string): boolean {
  const n = name.toLowerCase();
  if (!n.includes("bash") && !n.includes("shell") && !n.includes("cmd") && !n.includes("run") && !n.includes("exec")) {
    return false;
  }
  return /\b(rm\s+-rf|git\s+reset\s+--hard|git\s+clean\s+-fd|drop\s+table|format\s+[a-z]:|del\s+\/s|remove-item\s+.*-recurse)\b/i.test(raw);
}

function summarizeInput(raw: string): string {
  if (!raw) return "";
  try {
    const obj = JSON.parse(raw);
    if (typeof obj === "string") return obj;
    for (const key of ["command", "CommandLine", "file_path", "path", "Path", "pattern", "query", "url", "description"]) {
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

function prettyInput(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function pickIcon(name: string) {
  const n = name.toLowerCase();
  if (n.includes("bash") || n.includes("shell") || n.includes("cmd") || n.includes("run")) return Terminal;
  if (n.includes("read") || n.includes("file") || n.includes("cat")) return FileText;
  if (n.includes("edit") || n.includes("write") || n.includes("patch")) return Pencil;
  if (n.includes("search") || n.includes("grep") || n.includes("glob") || n.includes("find")) return Search;
  return Wrench;
}

export const ToolCard: React.FC<Props> = ({ name, input, output }) => {
  const [open, setOpen] = useState(false);
  const summary = useMemo(() => summarizeInput(input), [input]);
  const dangerous = useMemo(() => isDangerousCommand(name, input), [name, input]);
  const Icon = pickIcon(name);

  return (
    <div
      className={`rounded-lg border ${
        dangerous
          ? "border-rose-500/40 bg-rose-500/10"
          : "border-zinc-800/70 bg-zinc-900/35"
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] transition hover:bg-zinc-900/70"
      >
        <ChevronRight
          size={11}
          className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <Icon size={11} className={`shrink-0 ${dangerous ? "text-rose-400" : "text-accent-400/80"}`} />
        <span className="shrink-0 font-mono font-medium text-zinc-200">{name}</span>
        {dangerous && (
          <span className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-rose-300">
            Risky
          </span>
        )}
        {summary && (
          <span className="min-w-0 truncate font-mono text-[10.5px] text-zinc-500">
            {summary}
          </span>
        )}
      </button>
      {open && (input || output) && (
        <div className="divide-y divide-zinc-800/70 border-t border-zinc-800/70 bg-zinc-950/90">
          {input && (
            <pre className="max-h-48 overflow-auto p-2.5 font-mono text-[10px] leading-5 text-zinc-400">
              {prettyInput(input)}
            </pre>
          )}
          {output && (
            <pre className="max-h-48 overflow-auto p-2.5 font-mono text-[10px] leading-5 text-emerald-300/85">
              {output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};
