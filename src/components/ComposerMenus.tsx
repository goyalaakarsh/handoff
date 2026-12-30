import React, { useEffect, useRef, useState } from "react";
import {
  Bookmark,
  FileCode2,
  FileDiff,
  Folder,
  FolderTree,
  GitCommitHorizontal,
  Link2,
  MessageSquare,
  Paperclip,
  Pin,
  Plus,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { PromptPreset } from "../types";
import { formatTokensCompact } from "../utils/promptTemplates";

export interface SlashMenuItem {
  id: string;
  cmd: string;
  label: string;
  desc: string;
  group: "Presets" | "Workflows" | "CLI" | "Skills";
  preset?: PromptPreset;
}

export interface MentionMenuItem {
  id: string;
  label: string;
  sub: string;
  meta?: string;
  group: "Smart Context" | "Saved Links" | "Sessions" | "Workspace Files";
  kind: "diff" | "git" | "folder" | "url" | "session" | "saved_link" | "file" | "dir";
  value: string;
  estTokens?: number;
}

export const SlashMenu: React.FC<{
  items: SlashMenuItem[];
  activeIdx: number;
  onHover: (idx: number) => void;
  onSelect: (item: SlashMenuItem) => void;
}> = ({ items, activeIdx, onHover, onSelect }) => {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    refs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  if (items.length === 0) return null;

  let lastGroup = "";
  return (
    <div
      role="listbox"
      aria-label="Slash commands and prompt presets"
      className="absolute bottom-full left-0 right-0 z-[95] mb-1.5 max-h-[300px] overflow-y-auto rounded-xl border border-zinc-700/80 bg-[#18181b]/98 p-1 shadow-2xl backdrop-blur-sm"
    >
      {items.map((it, idx) => {
        const showHeader = it.group !== lastGroup;
        lastGroup = it.group;
        const active = idx === activeIdx;
        const Icon =
          it.group === "Presets"
            ? Sparkles
            : it.group === "Workflows"
            ? Wrench
            : it.group === "CLI"
            ? Terminal
            : Bookmark;
        return (
          <React.Fragment key={it.id}>
            {showHeader && (
              <div className="px-2.5 pb-0.5 pt-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                {it.group}
              </div>
            )}
            <button
              ref={(el) => {
                refs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={active}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(it);
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
                active ? "bg-zinc-800 text-white" : "text-zinc-200 hover:bg-zinc-800/70"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon
                  size={12}
                  className={it.group === "Presets" ? "shrink-0 text-accent-400" : "shrink-0 text-zinc-400"}
                />
                <span className="shrink-0 font-mono font-medium text-accent-300">/{it.cmd}</span>
                {it.group === "Presets" && (
                  <span className="truncate text-[11px] text-zinc-300">{it.label}</span>
                )}
              </span>
              <span className="max-w-[46%] truncate text-[10.5px] text-zinc-500">{it.desc}</span>
            </button>
          </React.Fragment>
        );
      })}
      <div className="flex items-center justify-between border-t border-zinc-800/80 px-2.5 py-1 text-[9.5px] text-zinc-500">
        <span>↑↓ navigate · Enter/Tab insert · Esc dismiss</span>
        <span className="font-mono">{items.length}</span>
      </div>
    </div>
  );
};

export const MentionMenu: React.FC<{
  items: MentionMenuItem[];
  activeIdx: number;
  loading?: boolean;
  onHover: (idx: number) => void;
  onSelect: (item: MentionMenuItem) => void;
}> = ({ items, activeIdx, loading, onHover, onSelect }) => {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  useEffect(() => {
    refs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  if (items.length === 0 && !loading) return null;

  let lastGroup = "";
  return (
    <div
      role="listbox"
      aria-label="Context mentions"
      className="absolute bottom-full left-0 right-0 z-[95] mb-1.5 max-h-[310px] overflow-y-auto rounded-xl border border-zinc-700/80 bg-[#18181b]/98 p-1 shadow-2xl backdrop-blur-sm"
    >
      {items.map((it, idx) => {
        const showHeader = it.group !== lastGroup;
        lastGroup = it.group;
        const active = idx === activeIdx;
        const Icon =
          it.kind === "diff"
            ? FileDiff
            : it.kind === "git"
            ? GitCommitHorizontal
            : it.kind === "folder"
            ? FolderTree
            : it.kind === "url" || it.kind === "saved_link"
            ? Link2
            : it.kind === "session"
            ? MessageSquare
            : it.kind === "dir"
            ? Folder
            : FileCode2;
        const tok = it.estTokens ? formatTokensCompact(it.estTokens) : "";
        return (
          <React.Fragment key={it.id}>
            {showHeader && (
              <div className="px-2.5 pb-0.5 pt-1.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                {it.group}
              </div>
            )}
            <button
              ref={(el) => {
                refs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={active}
              onMouseEnter={() => onHover(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(it);
              }}
              className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
                active ? "bg-zinc-800 text-white" : "text-zinc-200 hover:bg-zinc-800/70"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <Icon
                  size={12}
                  className={
                    it.group === "Smart Context" || it.group === "Saved Links"
                      ? "shrink-0 text-accent-400"
                      : "shrink-0 text-zinc-400"
                  }
                />
                <span className="truncate font-mono font-medium">{it.label}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-[10px] text-zinc-500">
                {tok && <span className="font-mono text-zinc-500">{tok}</span>}
                <span className="max-w-[160px] truncate">{it.meta || it.sub}</span>
              </span>
            </button>
          </React.Fragment>
        );
      })}
      {loading && (
        <div className="px-2.5 py-1.5 text-[10.5px] text-zinc-500">Searching workspace…</div>
      )}
      <div className="flex items-center justify-between border-t border-zinc-800/80 px-2.5 py-1 text-[9.5px] text-zinc-500">
        <span>↑↓ navigate · Enter/Tab attach · Esc dismiss</span>
        <span className="font-mono">{items.length}</span>
      </div>
    </div>
  );
};

export const AttachContextPopover: React.FC<{
  onPickFiles: () => void;
  onInsertMention: () => void;
  onAttachDiff: () => void;
  onAttachGitLog: () => void;
  onAttachFolderTree: () => void;
  onAttachUrl: () => void;
  onOpenSessions: () => void;
  onOpenPresets: () => void;
  onOpenLinks: () => void;
  onClose: () => void;
}> = ({
  onPickFiles,
  onInsertMention,
  onAttachDiff,
  onAttachGitLog,
  onAttachFolderTree,
  onAttachUrl,
  onOpenSessions,
  onOpenPresets,
  onOpenLinks,
  onClose,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const rows: { label: string; hint: string; icon: React.ElementType; action: () => void; divider?: boolean }[] = [
    { label: "Files & Images…", hint: "OS picker", icon: Paperclip, action: onPickFiles },
    { label: "Workspace File", hint: "@file", icon: FileCode2, action: onInsertMention },
    { label: "Folder Tree", hint: "@folder", icon: FolderTree, action: onAttachFolderTree },
    { label: "Git Diff (HEAD)", hint: "@diff", icon: FileDiff, action: onAttachDiff, divider: true },
    { label: "Git Status & Log", hint: "@git", icon: GitCommitHorizontal, action: onAttachGitLog },
    { label: "Web / Doc URL…", hint: "@url", icon: Link2, action: onAttachUrl },
    { label: "Another Session", hint: "@session", icon: MessageSquare, action: onOpenSessions },
    { label: "Prompt Presets…", hint: "/", icon: Sparkles, action: onOpenPresets, divider: true },
    { label: "Saved Doc Links…", hint: "Manage", icon: Bookmark, action: onOpenLinks },
  ];

  return (
    <div
      ref={ref}
      className="absolute bottom-full left-0 z-[95] mb-2 w-[238px] overflow-hidden rounded-xl border border-zinc-700/80 bg-[#18181b] p-1 shadow-2xl"
    >
      {rows.map((r) => {
        const Icon = r.icon;
        return (
          <React.Fragment key={r.label}>
            {r.divider && <div className="my-1 border-t border-zinc-800" />}
            <button
              type="button"
              onClick={() => {
                onClose();
                r.action();
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 hover:bg-zinc-800"
            >
              <span className="flex items-center gap-2">
                <Icon size={12.5} className="text-zinc-400" />
                <span>{r.label}</span>
              </span>
              <span className="font-mono text-[10px] text-zinc-500">{r.hint}</span>
            </button>
          </React.Fragment>
        );
      })}
    </div>
  );
};

export const QuickPresetsPopover: React.FC<{
  prompts: PromptPreset[];
  onSelect: (p: PromptPreset) => void;
  onManage: () => void;
  onClose: () => void;
}> = ({ prompts, onSelect, onManage, onClose }) => {
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [onClose]);

  const ql = q.trim().toLowerCase();
  const list = prompts
    .filter(
      (p) =>
        !ql ||
        p.title.toLowerCase().includes(ql) ||
        p.trigger.toLowerCase().includes(ql) ||
        p.text.toLowerCase().includes(ql)
    )
    .slice(0, 10);

  return (
    <div
      ref={ref}
      className="absolute bottom-full left-0 z-[95] mb-2 w-[290px] overflow-hidden rounded-xl border border-zinc-700/80 bg-[#18181b] shadow-2xl"
    >
      <div className="flex items-center gap-1.5 border-b border-zinc-800 px-2.5 py-2">
        <Search size={12} className="shrink-0 text-zinc-500" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search presets…"
          className="min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-100 outline-none placeholder:text-zinc-500"
        />
      </div>
      <div className="max-h-[240px] overflow-y-auto p-1">
        {list.length === 0 ? (
          <div className="px-2.5 py-5 text-center text-[11px] text-zinc-500">
            No matching presets
          </div>
        ) : (
          list.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                onClose();
                onSelect(p);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 hover:bg-zinc-800"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                {p.pinned && <Pin size={10} className="shrink-0 text-accent-400" />}
                <span className="truncate font-medium">{p.title}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px] text-zinc-500">/{p.trigger}</span>
            </button>
          ))
        )}
      </div>
      <div className="border-t border-zinc-800 p-1">
        <button
          type="button"
          onClick={() => {
            onClose();
            onManage();
          }}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800"
        >
          <span className="inline-flex items-center gap-1.5">
            <Plus size={11} className="text-accent-400" />
            Manage / Create Presets…
          </span>
          <span className="font-mono text-[9.5px] text-zinc-500">Parrot sync</span>
        </button>
      </div>
    </div>
  );
};
