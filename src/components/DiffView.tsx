import React, { useMemo, useState } from "react";

interface Props {
  diff: string;
  maxLines?: number;
  wrap?: boolean;
}

interface ParsedLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

interface SplitRow {
  left: ParsedLine | null;
  right: ParsedLine | null;
  hunkText?: string;
}

function parseDiff(diff: string, maxLines: number): ParsedLine[] {
  const rawLines = diff.replace(/\r\n/g, "\n").split("\n").slice(0, maxLines);
  const out: ParsedLine[] = [];
  let oldNo = 0;
  let newNo = 0;

  for (const line of rawLines) {
    if (line.startsWith("@@")) {
      const m = line.match(/@@\s*-(\d+)(?:,\d+)?\s*\+(\d+)(?:,\d+)?\s*@@/);
      if (m) {
        oldNo = parseInt(m[1], 10);
        newNo = parseInt(m[2], 10);
      }
      out.push({ kind: "hunk", text: line, oldNo: null, newNo: null });
    } else if (
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("---") ||
      line.startsWith("+++")
    ) {
      out.push({ kind: "meta", text: line, oldNo: null, newNo: null });
    } else if (line.startsWith("+")) {
      out.push({ kind: "add", text: line.slice(1), oldNo: null, newNo: newNo++ });
    } else if (line.startsWith("-")) {
      out.push({ kind: "del", text: line.slice(1), oldNo: oldNo++, newNo: null });
    } else {
      const body = line.startsWith(" ") ? line.slice(1) : line;
      out.push({ kind: "ctx", text: body, oldNo: oldNo > 0 ? oldNo++ : null, newNo: newNo > 0 ? newNo++ : null });
    }
  }
  return out;
}

function buildSplitRows(lines: ParsedLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "meta" || l.kind === "hunk") {
      rows.push({ left: null, right: null, hunkText: l.text });
      i++;
    } else if (l.kind === "ctx") {
      rows.push({ left: l, right: l });
      i++;
    } else if (l.kind === "del" || l.kind === "add") {
      const dels: ParsedLine[] = [];
      const adds: ParsedLine[] = [];
      while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
      while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);
      const count = Math.max(dels.length, adds.length);
      for (let k = 0; k < count; k++) {
        rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
      }
    } else {
      i++;
    }
  }
  return rows;
}

export const DiffView: React.FC<Props> = React.memo(({ diff, maxLines = 300, wrap = false }) => {
  const [mode, setMode] = useState<"unified" | "split">("unified");

  const [showAll, setShowAll] = useState(false);
  const totalLines = useMemo(() => (diff.trim() ? diff.replace(/\r\n/g, "\n").split("\n").length : 0), [diff]);
  const effectiveMax = showAll ? totalLines : maxLines;
  const truncated = totalLines > effectiveMax;

  const parsed = useMemo(() => (diff.trim() ? parseDiff(diff, effectiveMax) : []), [diff, effectiveMax]);
  const splitRows = useMemo(() => (mode === "split" ? buildSplitRows(parsed) : []), [mode, parsed]);

  const stats = useMemo(() => {
    let adds = 0;
    let dels = 0;
    for (const l of parsed) {
      if (l.kind === "add") adds++;
      if (l.kind === "del") dels++;
    }
    return { adds, dels };
  }, [parsed]);

  if (parsed.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950 p-3 text-[11px] text-zinc-500">
        No unstaged text diff available (file may be untracked or binary).
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900/60 px-2.5 py-1 text-[10px]">
        <div className="flex items-center gap-2 font-mono">
          <span className="text-emerald-400">+{stats.adds}</span>
          <span className="text-rose-400">-{stats.dels}</span>
        </div>
        <div className="flex rounded bg-zinc-950 p-0.5">
          {(["unified", "split"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`rounded px-1.5 py-0.5 font-medium capitalize transition ${
                mode === m ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-96 overflow-auto font-mono text-[10.5px] leading-[1.55]">
        {mode === "unified" ? (
          parsed.map((l, i) => {
            const rowCls =
              l.kind === "add"
                ? "bg-emerald-500/12 text-emerald-300"
                : l.kind === "del"
                  ? "bg-rose-500/12 text-rose-300"
                  : l.kind === "hunk"
                    ? "bg-sky-500/10 text-sky-300"
                    : l.kind === "meta"
                      ? "bg-zinc-900/80 font-semibold text-zinc-300"
                      : "text-zinc-400";
            const prefix = l.kind === "add" ? "+" : l.kind === "del" ? "-" : l.kind === "ctx" ? " " : "";
            return (
              <div
                key={i}
                className={`flex ${wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"} ${rowCls}`}
              >
                <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                  {l.oldNo ?? ""}
                </span>
                <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                  {l.newNo ?? ""}
                </span>
                <span className="flex-1 pr-2.5">
                  {prefix}
                  {l.text || " "}
                </span>
              </div>
            );
          })
        ) : (
          <div className="min-w-[460px]">
            {splitRows.map((r, i) => {
              if (r.hunkText) {
                return (
                  <div
                    key={i}
                    className="whitespace-pre bg-sky-500/10 px-2.5 text-sky-300"
                  >
                    {r.hunkText}
                  </div>
                );
              }
              return (
                <div key={i} className="grid grid-cols-2 border-b border-zinc-900/40">
                  <div
                    className={`flex whitespace-pre border-r border-zinc-800/70 pr-1.5 ${
                      r.left?.kind === "del"
                        ? "bg-rose-500/12 text-rose-300"
                        : "text-zinc-400"
                    }`}
                  >
                    <span className="w-7 shrink-0 select-none pr-1 text-right text-zinc-500">
                      {r.left?.oldNo ?? ""}
                    </span>
                    <span className="truncate">{r.left?.text ?? " "}</span>
                  </div>
                  <div
                    className={`flex whitespace-pre pl-1 pr-1.5 ${
                      r.right?.kind === "add"
                        ? "bg-emerald-500/12 text-emerald-300"
                        : "text-zinc-400"
                    }`}
                  >
                    <span className="w-7 shrink-0 select-none pr-1 text-right text-zinc-500">
                      {r.right?.newNo ?? ""}
                    </span>
                    <span className="truncate">{r.right?.text ?? " "}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {truncated && (
        <div className="flex items-center justify-between border-t border-zinc-800/80 bg-zinc-900/70 px-3 py-1.5 text-[11px] text-zinc-400">
          <span>
            Showing first {effectiveMax.toLocaleString()} of {totalLines.toLocaleString()} lines
          </span>
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="rounded-md bg-zinc-800 px-2 py-0.5 font-medium text-zinc-200 transition hover:bg-zinc-700"
          >
            Show full diff
          </button>
        </div>
      )}
    </div>
  );
});
