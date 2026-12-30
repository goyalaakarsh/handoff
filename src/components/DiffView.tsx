import React, { useEffect, useMemo, useRef, useState } from "react";
import { diffWordsWithSpace } from "diff";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  MessageSquarePlus,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { copyText } from "../clipboard";
import { highlightCodeLineTokens, langFromPath } from "./viewers/syntax";

interface Props {
  diff: string;
  filePath?: string;
  cwd?: string;
  diffMode?: "unstaged" | "staged" | "head" | "auto";
  maxLines?: number;
  wrap?: boolean;
  isUntracked?: boolean;
  totalSourceLines?: number;
  sourceTruncated?: boolean;
  onHunkChanged?: () => void;
  onOpenFileAtLine?: (line: number) => void;
  onAddComment?: (comment: { filePath: string; line: number; text: string }) => void;
  notify?: (msg: string) => void;
}

interface ParsedLine {
  kind: "meta" | "hunk" | "add" | "del" | "ctx";
  text: string;
  raw: string;
  oldNo: number | null;
  newNo: number | null;
  hunkIndex: number;
}

interface SplitRow {
  left: ParsedLine | null;
  right: ParsedLine | null;
  hunkText?: string;
  hunkIndex?: number;
  isMeta?: boolean;
}

function parseDiffLines(diff: string): {
  lines: ParsedLine[];
  fileHeader: string[];
  hunkPatches: Map<number, string>;
  totalAdds: number;
  totalDels: number;
} {
  const rawLines = diff.replace(/\r\n/g, "\n").split("\n");
  const lines: ParsedLine[] = [];
  const fileHeader: string[] = [];
  const hunkRawMap = new Map<number, string[]>();
  let oldNo = 0;
  let newNo = 0;
  let hunkIndex = -1;
  let totalAdds = 0;
  let totalDels = 0;

  for (const line of rawLines) {
    if (line.startsWith("@@")) {
      hunkIndex++;
      const m = line.match(/@@\s*-(\d+)(?:,\d+)?\s*\+(\d+)(?:,\d+)?\s*@@/);
      if (m) {
        oldNo = parseInt(m[1], 10);
        newNo = parseInt(m[2], 10);
      }
      hunkRawMap.set(hunkIndex, [line]);
      lines.push({ kind: "hunk", text: line, raw: line, oldNo: null, newNo: null, hunkIndex });
    } else if (
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("---") ||
      line.startsWith("+++")
    ) {
      if (hunkIndex === -1) fileHeader.push(line);
      lines.push({ kind: "meta", text: line, raw: line, oldNo: null, newNo: null, hunkIndex: -1 });
    } else if (line.startsWith("+")) {
      totalAdds++;
      if (hunkIndex >= 0) hunkRawMap.get(hunkIndex)?.push(line);
      lines.push({ kind: "add", text: line.slice(1), raw: line, oldNo: null, newNo: newNo++, hunkIndex });
    } else if (line.startsWith("-")) {
      totalDels++;
      if (hunkIndex >= 0) hunkRawMap.get(hunkIndex)?.push(line);
      lines.push({ kind: "del", text: line.slice(1), raw: line, oldNo: oldNo++, newNo: null, hunkIndex });
    } else {
      const body = line.startsWith(" ") ? line.slice(1) : line;
      if (hunkIndex >= 0 && (line.startsWith(" ") || line === "")) {
        hunkRawMap.get(hunkIndex)?.push(line.startsWith(" ") ? line : ` ${line}`);
      }
      lines.push({
        kind: "ctx",
        text: body,
        raw: line,
        oldNo: oldNo > 0 ? oldNo++ : null,
        newNo: newNo > 0 ? newNo++ : null,
        hunkIndex,
      });
    }
  }

  const hunkPatches = new Map<number, string>();
  const headerPrefix = fileHeader.join("\n");
  for (const [idx, hLines] of hunkRawMap.entries()) {
    const patch = headerPrefix
      ? `${headerPrefix}\n${hLines.join("\n")}\n`
      : `${hLines.join("\n")}\n`;
    hunkPatches.set(idx, patch);
  }

  return { lines, fileHeader, hunkPatches, totalAdds, totalDels };
}

function buildSplitRows(lines: ParsedLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "meta" || l.kind === "hunk") {
      rows.push({
        left: null,
        right: null,
        hunkText: l.text,
        hunkIndex: l.kind === "hunk" ? l.hunkIndex : undefined,
        isMeta: l.kind === "meta",
      });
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

function renderSyntaxText(text: string, lang: string): React.ReactNode {
  if (!text) return " ";
  const spans = highlightCodeLineTokens(text, lang);
  if (spans.length === 0) return text;
  return spans.map((sp, i) =>
    sp.color || sp.italic || sp.bold ? (
      <span
        key={i}
        style={{
          color: sp.color,
          fontStyle: sp.italic ? "italic" : undefined,
          fontWeight: sp.bold ? 500 : undefined,
        }}
      >
        {sp.text}
      </span>
    ) : (
      sp.text
    )
  );
}

function renderWordDiff(
  oldText: string,
  newText: string,
  side: "old" | "new"
): React.ReactNode {
  if (oldText.length + newText.length > 600) {
    return side === "old" ? oldText : newText;
  }
  const parts = diffWordsWithSpace(oldText, newText);
  return parts.map((p, i) => {
    if (side === "old") {
      if (p.added) return null;
      return p.removed ? (
        <mark key={i} className="rounded-[2px] bg-rose-500/35 text-rose-100">
          {p.value}
        </mark>
      ) : (
        <span key={i}>{p.value}</span>
      );
    } else {
      if (p.removed) return null;
      return p.added ? (
        <mark key={i} className="rounded-[2px] bg-emerald-500/35 text-emerald-100">
          {p.value}
        </mark>
      ) : (
        <span key={i}>{p.value}</span>
      );
    }
  });
}

export const DiffView: React.FC<Props> = React.memo(({
  diff,
  filePath,
  cwd,
  diffMode = "unstaged",
  maxLines = 400,
  wrap = false,
  isUntracked = false,
  totalSourceLines,
  sourceTruncated = false,
  onHunkChanged,
  onOpenFileAtLine,
  onAddComment,
  notify,
}) => {
  const [mode, setMode] = useState<"unified" | "split">("unified");
  const [wrapLocal, setWrapLocal] = useState(wrap);
  const [showAll, setShowAll] = useState(false);
  const [copiedPatch, setCopiedPatch] = useState(false);
  const [activeHunk, setActiveHunk] = useState(0);
  const [commentLine, setCommentLine] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [isNarrow, setIsNarrow] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hunkRefs = useRef<Map<number, HTMLDivElement | null>>(new Map());

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 600;
      setIsNarrow(w < 520);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const effectiveMode: "unified" | "split" =
    mode === "split" && isNarrow ? "unified" : mode;

  const lang = useMemo(() => (filePath ? langFromPath(filePath) : "text"), [filePath]);

  const parsedFull = useMemo(
    () => (diff.trim() ? parseDiffLines(diff) : { lines: [], fileHeader: [], hunkPatches: new Map(), totalAdds: 0, totalDels: 0 }),
    [diff]
  );

  const effectiveMax = showAll ? parsedFull.lines.length : maxLines;
  const visibleLines = useMemo(
    () => parsedFull.lines.slice(0, effectiveMax),
    [parsedFull.lines, effectiveMax]
  );
  const truncated = parsedFull.lines.length > effectiveMax;
  const hunkCount = parsedFull.hunkPatches.size;

  const splitRows = useMemo(
    () => (effectiveMode === "split" ? buildSplitRows(visibleLines) : []),
    [effectiveMode, visibleLines]
  );

  // Pair adjacent single del+add lines for intra-line word diffs in unified mode
  const unifiedWordDiffMap = useMemo(() => {
    const map = new Map<number, React.ReactNode>();
    let i = 0;
    while (i < visibleLines.length) {
      if (visibleLines[i].kind === "del") {
        const dels: number[] = [];
        const adds: number[] = [];
        while (i < visibleLines.length && visibleLines[i].kind === "del") dels.push(i++);
        while (i < visibleLines.length && visibleLines[i].kind === "add") adds.push(i++);
        const pairs = Math.min(dels.length, adds.length);
        for (let k = 0; k < pairs; k++) {
          const di = dels[k];
          const ai = adds[k];
          map.set(di, renderWordDiff(visibleLines[di].text, visibleLines[ai].text, "old"));
          map.set(ai, renderWordDiff(visibleLines[di].text, visibleLines[ai].text, "new"));
        }
      } else {
        i++;
      }
    }
    return map;
  }, [visibleLines]);

  const jumpToHunk = (idx: number) => {
    if (hunkCount === 0) return;
    const clamped = ((idx % hunkCount) + hunkCount) % hunkCount;
    setActiveHunk(clamped);
    const el = hunkRefs.current.get(clamped);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const applyHunk = async (hunkIdx: number, action: "stage" | "unstage" | "discard") => {
    if (!cwd) return;
    const patch = parsedFull.hunkPatches.get(hunkIdx);
    if (!patch) return;
    const cmd =
      action === "stage"
        ? "git_stage_hunk"
        : action === "unstage"
          ? "git_unstage_hunk"
          : "git_discard_hunk";
    try {
      await invoke(cmd, { cwd, patch });
      onHunkChanged?.();
      notify?.(
        action === "stage" ? "Staged hunk" : action === "unstage" ? "Unstaged hunk" : "Discarded hunk"
      );
    } catch (e) {
      notify?.(String(e));
    }
  };

  const renderHunkActions = (hIdx: number, hunkText: string) => {
    const startMatch = hunkText.match(/\+(\d+)/);
    const startLine = startMatch ? parseInt(startMatch[1], 10) : 1;
    return (
      <div className="flex shrink-0 items-center gap-1">
        {cwd && !isUntracked && diffMode !== "head" && (
          <>
            {diffMode === "staged" ? (
              <button
                type="button"
                onClick={() => applyHunk(hIdx, "unstage")}
                className="inline-flex items-center gap-0.5 rounded bg-zinc-800/90 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-300 hover:bg-zinc-700"
                title="Unstage this hunk"
              >
                <Minus size={9} /> Unstage
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => applyHunk(hIdx, "stage")}
                  className="inline-flex items-center gap-0.5 rounded bg-zinc-800/90 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300 hover:bg-zinc-700"
                  title="Stage this hunk"
                >
                  <Plus size={9} /> Stage
                </button>
                <button
                  type="button"
                  onClick={() => applyHunk(hIdx, "discard")}
                  className="inline-flex items-center gap-0.5 rounded bg-zinc-800/90 px-1.5 py-0.5 text-[9.5px] font-medium text-rose-300 hover:bg-zinc-700"
                  title="Discard this hunk"
                >
                  <RotateCcw size={9} /> Discard
                </button>
              </>
            )}
          </>
        )}
        {onOpenFileAtLine && (
          <button
            type="button"
            onClick={() => onOpenFileAtLine(startLine)}
            className="inline-flex items-center gap-0.5 rounded bg-zinc-800/90 px-1.5 py-0.5 text-[9.5px] text-zinc-300 hover:bg-zinc-700"
            title={`Open file at line ${startLine}`}
          >
            <ExternalLink size={9} /> Open
          </button>
        )}
      </div>
    );
  };

  if (parsedFull.lines.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-800/80 bg-zinc-950 p-3 text-[11px] text-zinc-500">
        No text diff available (file may be untracked, empty, or binary).
      </div>
    );
  }

  return (
    <div ref={rootRef} className="overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/60 px-2.5 py-1 text-[10px]">
        <div className="flex items-center gap-2 font-mono">
          <span className="font-semibold text-emerald-400">+{parsedFull.totalAdds}</span>
          <span className="font-semibold text-rose-400">-{parsedFull.totalDels}</span>
          {hunkCount > 0 && (
            <div className="flex items-center gap-0.5 text-zinc-400">
              <button
                type="button"
                onClick={() => jumpToHunk(activeHunk - 1)}
                className="rounded p-0.5 hover:bg-zinc-800 hover:text-zinc-200"
                title="Previous hunk"
              >
                <ChevronUp size={11} />
              </button>
              <span className="px-0.5 text-[9.5px] tabular-nums">
                {activeHunk + 1}/{hunkCount}
              </span>
              <button
                type="button"
                onClick={() => jumpToHunk(activeHunk + 1)}
                className="rounded p-0.5 hover:bg-zinc-800 hover:text-zinc-200"
                title="Next hunk"
              >
                <ChevronDown size={11} />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setWrapLocal((w) => !w)}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              wrapLocal ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
            }`}
            title="Toggle line wrap"
          >
            Wrap
          </button>
          <button
            type="button"
            onClick={() => {
              copyText(diff);
              setCopiedPatch(true);
              window.setTimeout(() => setCopiedPatch(false), 1200);
            }}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            title="Copy patch"
          >
            {copiedPatch ? <Check size={10} className="text-emerald-400" /> : <Copy size={10} />}
          </button>
          <div className="flex rounded bg-zinc-950 p-0.5">
            {(["unified", "split"] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                disabled={m === "split" && isNarrow}
                title={
                  m === "split" && isNarrow
                    ? "Widen panel (>=520px) for Split diff"
                    : undefined
                }
                onClick={() => setMode(m)}
                className={`rounded px-1.5 py-0.5 font-medium capitalize transition disabled:opacity-35 ${
                  effectiveMode === m ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {sourceTruncated && (
        <div className="border-b border-amber-500/25 bg-amber-500/10 px-3 py-1 text-[10.5px] text-amber-200">
          Untracked file preview capped at 500 of {totalSourceLines?.toLocaleString() ?? "?"} lines. Open file to view all.
        </div>
      )}

      <div ref={scrollRef} className="max-h-[70vh] overflow-auto font-mono text-[10.5px] leading-[1.55]">
        {effectiveMode === "unified" ? (
          visibleLines.map((l, i) => {
            if (l.kind === "hunk") {
              return (
                <div
                  key={i}
                  ref={(el) => {
                    hunkRefs.current.set(l.hunkIndex, el);
                  }}
                  className="flex flex-wrap items-center justify-between gap-2 bg-sky-500/10 px-2.5 py-0.5 text-sky-300"
                >
                  <span className="min-w-0 truncate">{l.text}</span>
                  {renderHunkActions(l.hunkIndex, l.text)}
                </div>
              );
            }
            const rowCls =
              l.kind === "add"
                ? "bg-emerald-500/12 text-emerald-100"
                : l.kind === "del"
                  ? "bg-rose-500/12 text-rose-100"
                  : l.kind === "meta"
                    ? "bg-zinc-900/80 font-semibold text-zinc-300"
                    : "text-zinc-300";
            const prefix = l.kind === "add" ? "+" : l.kind === "del" ? "-" : l.kind === "ctx" ? " " : "";
            const lineNoForComment = l.newNo ?? l.oldNo;
            const wd = unifiedWordDiffMap.get(i);

            return (
              <React.Fragment key={i}>
                <div
                  className={`group flex ${wrapLocal ? "whitespace-pre-wrap break-all" : "whitespace-pre"} ${rowCls}`}
                >
                  <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                    {l.oldNo ?? ""}
                  </span>
                  <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                    {l.newNo ?? ""}
                  </span>
                  {onAddComment && filePath && lineNoForComment !== null ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCommentLine(commentLine === lineNoForComment ? null : lineNoForComment);
                        setCommentDraft("");
                      }}
                      className="flex w-5 shrink-0 items-center justify-center text-accent-400 opacity-0 transition group-hover:opacity-100"
                      title={`Add review comment on line ${lineNoForComment}`}
                    >
                      <MessageSquarePlus size={10} />
                    </button>
                  ) : null}
                  <span className="flex-1 pr-2.5">
                    <span
                      className={
                        l.kind === "add"
                          ? "text-emerald-400"
                          : l.kind === "del"
                            ? "text-rose-400"
                            : "text-zinc-600"
                      }
                    >
                      {prefix}
                    </span>
                    {wd ?? (l.kind === "meta" ? l.text : renderSyntaxText(l.text, lang))}
                  </span>
                </div>
                {commentLine !== null && commentLine === lineNoForComment && onAddComment && filePath && (
                  <div className="flex items-center gap-2 border-y border-zinc-800 bg-zinc-900/90 px-3 py-1.5">
                    <input
                      autoFocus
                      value={commentDraft}
                      onChange={(e) => setCommentDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && commentDraft.trim()) {
                          onAddComment({
                            filePath,
                            line: lineNoForComment,
                            text: commentDraft.trim(),
                          });
                          setCommentLine(null);
                          setCommentDraft("");
                        } else if (e.key === "Escape") {
                          setCommentLine(null);
                        }
                      }}
                      placeholder={`Review note for line ${lineNoForComment} (Enter to add)…`}
                      className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-100"
                    />
                    <button
                      type="button"
                      disabled={!commentDraft.trim()}
                      onClick={() => {
                        onAddComment({
                          filePath,
                          line: lineNoForComment,
                          text: commentDraft.trim(),
                        });
                        setCommentLine(null);
                        setCommentDraft("");
                      }}
                      className="rounded bg-accent-600 px-2 py-1 text-[10.5px] font-medium text-white disabled:opacity-40"
                    >
                      Add
                    </button>
                  </div>
                )}
              </React.Fragment>
            );
          })
        ) : (
          <div className={wrapLocal ? "w-full" : "w-max min-w-full"}>
            {splitRows.map((r, i) => {
              if (r.hunkText) {
                return (
                  <div
                    key={i}
                    ref={(el) => {
                      if (r.hunkIndex !== undefined) hunkRefs.current.set(r.hunkIndex, el);
                    }}
                    className={`flex items-center justify-between gap-2 px-2.5 py-0.5 ${
                      r.isMeta
                        ? "bg-zinc-900/80 font-semibold text-zinc-300"
                        : "bg-sky-500/10 text-sky-300"
                    }`}
                  >
                    <span className="whitespace-pre">{r.hunkText}</span>
                    {r.hunkIndex !== undefined && renderHunkActions(r.hunkIndex, r.hunkText)}
                  </div>
                );
              }
              const pairWordDiff =
                r.left?.kind === "del" && r.right?.kind === "add";
              return (
                <div
                  key={i}
                  className="grid grid-cols-2 border-b border-zinc-900/40"
                >
                  <div
                    className={`flex border-r border-zinc-800/70 pr-2 ${
                      wrapLocal ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                    } ${
                      r.left?.kind === "del"
                        ? "bg-rose-500/12 text-rose-100"
                        : "text-zinc-300"
                    }`}
                  >
                    <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                      {r.left?.oldNo ?? ""}
                    </span>
                    <span className="flex-1">
                      {r.left
                        ? pairWordDiff
                          ? renderWordDiff(r.left.text, r.right!.text, "old")
                          : renderSyntaxText(r.left.text, lang)
                        : " "}
                    </span>
                  </div>
                  <div
                    className={`flex pl-1 pr-2 ${
                      wrapLocal ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                    } ${
                      r.right?.kind === "add"
                        ? "bg-emerald-500/12 text-emerald-100"
                        : "text-zinc-300"
                    }`}
                  >
                    <span className="w-8 shrink-0 select-none pr-1.5 text-right text-zinc-500">
                      {r.right?.newNo ?? ""}
                    </span>
                    <span className="flex-1">
                      {r.right
                        ? pairWordDiff
                          ? renderWordDiff(r.left!.text, r.right.text, "new")
                          : renderSyntaxText(r.right.text, lang)
                        : " "}
                    </span>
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
            Showing first {effectiveMax.toLocaleString()} of {parsedFull.lines.length.toLocaleString()} diff lines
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
