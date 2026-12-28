import React, { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Check,
  FolderOpen,
  Keyboard,
  Moon,
  Palette,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from "lucide-react";
import { CustomSelect } from "./CustomSelect";
import type { HandoffConfig } from "../types";

const ACCENTS = [
  { key: "emerald", label: "Emerald", hex: "#05a864" },
  { key: "cobalt", label: "Cobalt Blue", hex: "#3b82f6" },
  { key: "violet", label: "Violet", hex: "#8b5cf6" },
  { key: "amber", label: "Amber", hex: "#f59e0b" },
  { key: "rose", label: "Rose", hex: "#f43f5e" },
  { key: "cyan", label: "Cyan", hex: "#06b6d4" },
] as const;

type SettingsTab = "general" | "appearance" | "agent" | "workspaces" | "shortcuts";

interface Props {
  cfg: HandoffConfig;
  onSaveConfig: (next: HandoffConfig) => void;
  theme: "dark" | "light";
  onThemeChange: (t: "dark" | "light") => void;
  accent: string;
  onAccentChange: (a: string) => void;
  sendKey: "enter" | "ctrl+enter";
  onSendKeyChange: (k: "enter" | "ctrl+enter") => void;
  queueBehavior: "queue" | "immediate";
  onQueueBehaviorChange: (b: "queue" | "immediate") => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

const NAV_GROUPS: {
  heading: string;
  items: { id: SettingsTab; label: string; icon: React.FC<{ size?: number; className?: string }> }[];
}[] = [
  {
    heading: "Preferences",
    items: [
      { id: "general", label: "General", icon: SlidersHorizontal },
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "shortcuts", label: "Keyboard Shortcuts", icon: Keyboard },
    ],
  },
  {
    heading: "Agent",
    items: [
      { id: "agent", label: "Defaults & Binaries", icon: Sparkles },
      { id: "workspaces", label: "Workspaces", icon: FolderOpen },
    ],
  },
];

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={`rounded-md px-3 py-1 text-[11px] font-medium transition ${
              active
                ? "bg-zinc-800 text-zinc-100 shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export const SettingsView: React.FC<Props> = ({
  cfg,
  onSaveConfig,
  theme,
  onThemeChange,
  accent,
  onAccentChange,
  sendKey,
  onSendKeyChange,
  queueBehavior,
  onQueueBehaviorChange,
  onClose,
  notify,
}) => {
  const [tab, setTab] = useState<SettingsTab>("general");

  return (
    <div className="fixed inset-x-0 top-[48px] bottom-[24px] z-40 flex overflow-hidden bg-zinc-950 text-xs">
      {/* Left category navigation (Antigravity / OpenCode inspired) */}
      <aside className="flex w-[224px] shrink-0 flex-col border-r border-zinc-800/80 bg-zinc-900/35 p-3">
        <button
          onClick={onClose}
          className="mb-4 flex w-fit items-center gap-1.5 rounded-lg px-2 py-1.5 text-[11.5px] font-medium text-zinc-400 transition hover:bg-zinc-800/70 hover:text-zinc-100"
        >
          <ArrowLeft size={13} /> Back to app
        </button>

        <nav className="space-y-4">
          {NAV_GROUPS.map((g) => (
            <div key={g.heading}>
              <div className="mb-1.5 px-2.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                {g.heading}
              </div>
              <div className="space-y-0.5">
                {g.items.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => setTab(item.id)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition ${
                        active
                          ? "bg-zinc-800/90 text-zinc-100"
                          : "text-zinc-400 hover:bg-zinc-800/40 hover:text-zinc-200"
                      }`}
                    >
                      <Icon size={13} className={active ? "text-accent-400" : "text-zinc-500"} />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      {/* Right settings content */}
      <div className="min-h-0 flex-1 overflow-y-auto px-10 py-8">
        <div className="mx-auto max-w-2xl space-y-6">
          {tab === "general" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">General</h2>
                <p className="mt-1 text-[12px] text-zinc-400">
                  Configure composer behavior, message queueing, and conversation defaults.
                </p>
              </div>

              <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Queued messages</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Choose whether follow-ups queue until the turn ends or interrupt immediately.
                    </div>
                  </div>
                  <Segmented
                    value={queueBehavior}
                    onChange={onQueueBehaviorChange}
                    options={[
                      { value: "queue", label: "Queue" },
                      { value: "immediate", label: "Send Immediately" },
                    ]}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Send message</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Choose which key submits a prompt in the chat composer.
                    </div>
                  </div>
                  <Segmented
                    value={sendKey}
                    onChange={onSendKeyChange}
                    options={[
                      { value: "enter", label: "Enter" },
                      { value: "ctrl+enter", label: "Ctrl+Enter" },
                    ]}
                  />
                </div>
              </div>
            </>
          )}

          {tab === "appearance" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Appearance</h2>
                <p className="mt-1 text-[12px] text-zinc-400">
                  Customize theme polarity and accent highlight color.
                </p>
              </div>

              <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Theme</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Switch between minimal dark and daylight light surfaces.
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {(
                      [
                        ["dark", "Dark", Moon],
                        ["light", "Light", Sun],
                      ] as const
                    ).map(([k, lbl, Icon]) => {
                      const sel = theme === k;
                      return (
                        <button
                          key={k}
                          onClick={() => onThemeChange(k)}
                          className={`flex items-center gap-2 rounded-lg border px-3.5 py-1.5 font-medium transition ${
                            sel
                              ? "border-accent-500/60 bg-accent-600/20 text-accent-300"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          <Icon size={12} /> {lbl} {sel && <Check size={11} />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="px-4 py-3.5">
                  <div className="mb-2.5 text-[12.5px] font-medium text-zinc-100">Accent Color</div>
                  <div className="flex flex-wrap gap-2">
                    {ACCENTS.map((a) => {
                      const sel = accent === a.key;
                      return (
                        <button
                          key={a.key}
                          onClick={() => onAccentChange(a.key)}
                          className={`flex items-center gap-2 rounded-lg border px-3 py-1.5 font-medium transition ${
                            sel
                              ? "border-white/40 bg-zinc-800 text-white"
                              : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200"
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: a.hex }}
                          />
                          {a.label}
                          {sel && <Check size={11} className="text-emerald-400" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === "agent" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  Defaults & Binaries
                </h2>
                <p className="mt-1 text-[12px] text-zinc-400">
                  Set defaults for new sessions and override CLI binary paths if not on PATH.
                </p>
              </div>

              <div className="divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-900/40">
                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Default provider</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Used when launching a session if available.
                    </div>
                  </div>
                  <CustomSelect
                    value={cfg.default_provider}
                    onChange={(v) => onSaveConfig({ ...cfg, default_provider: v })}
                    ariaLabel="Default provider"
                    options={[
                      { value: "agy", label: "Antigravity" },
                      { value: "claude", label: "Claude Code" },
                      { value: "codex", label: "Codex CLI" },
                      { value: "opencode", label: "OpenCode" },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Default thinking effort</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Initial reasoning budget for new conversations.
                    </div>
                  </div>
                  <CustomSelect
                    value={cfg.default_effort}
                    onChange={(v) => onSaveConfig({ ...cfg, default_effort: v })}
                    ariaLabel="Default thinking effort"
                    options={[
                      { value: "low", label: "Low" },
                      { value: "medium", label: "Medium" },
                      { value: "high", label: "High" },
                      { value: "xhigh", label: "Extra High" },
                      { value: "max", label: "Max" },
                    ]}
                  />
                </div>

                <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                  <div>
                    <div className="text-[12.5px] font-medium text-zinc-100">Default permission</div>
                    <div className="mt-0.5 text-[11px] text-zinc-500">
                      Approval policy applied to new agent sessions.
                    </div>
                  </div>
                  <CustomSelect
                    value={cfg.default_permission}
                    onChange={(v) => onSaveConfig({ ...cfg, default_permission: v })}
                    ariaLabel="Default permission mode"
                    options={[
                      { value: "ask", label: "Ask" },
                      { value: "auto-edit", label: "Auto-Edit" },
                      { value: "full-auto", label: "Full Auto" },
                    ]}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4 space-y-3">
                <h3 className="text-[12.5px] font-semibold text-zinc-200">Binary Path Overrides</h3>
                <div className="space-y-2">
                  {(["agy", "claude", "codex", "opencode"] as const).map((id) => (
                    <div key={id} className="flex items-center gap-3">
                      <span className="w-20 font-mono text-[11px] uppercase text-zinc-400">
                        {id}
                      </span>
                      <input
                        value={cfg.binary_overrides[id] ?? ""}
                        onChange={(e) =>
                          onSaveConfig({
                            ...cfg,
                            binary_overrides: { ...cfg.binary_overrides, [id]: e.target.value },
                          })
                        }
                        placeholder={`Auto-detect ${id} from PATH`}
                        className="flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-accent-500"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "workspaces" && (
            <>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Workspaces</h2>
                  <p className="mt-1 text-[12px] text-zinc-400">
                    Saved repository roots used when starting new sessions.
                  </p>
                </div>
                <button
                  onClick={async () => {
                    const picked = await invoke<string | null>("pick_folder", {
                      title: "Add Workspace Folder",
                    });
                    if (picked && !cfg.workspaces.includes(picked)) {
                      onSaveConfig({ ...cfg, workspaces: [...cfg.workspaces, picked] });
                      notify(`Added workspace: ${picked}`);
                    }
                  }}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800"
                >
                  <FolderOpen size={12} /> Add Folder
                </button>
              </div>

              <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40 divide-y divide-zinc-800/80">
                {cfg.workspaces.length === 0 ? (
                  <div className="px-4 py-6 text-center text-zinc-500">
                    No saved workspaces yet.
                  </div>
                ) : (
                  cfg.workspaces.map((w) => (
                    <div
                      key={w}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 font-mono text-[11px]"
                    >
                      <span className="truncate text-zinc-200">{w}</span>
                      <button
                        onClick={() =>
                          onSaveConfig({
                            ...cfg,
                            workspaces: cfg.workspaces.filter((x) => x !== w),
                          })
                        }
                        className="shrink-0 text-rose-400 hover:text-rose-300"
                      >
                        Remove
                      </button>
                    </div>
                  ))
                )}
              </div>
            </>
          )}

          {tab === "shortcuts" && (
            <>
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-zinc-100">
                  Keyboard Shortcuts
                </h2>
                <p className="mt-1 text-[12px] text-zinc-400">
                  Global navigation and parallel workflow bindings.
                </p>
              </div>

              <div className="divide-y divide-zinc-800/80 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
                {[
                  ["New session", "Ctrl + Shift + N"],
                  ["Review changes in PushPull", "Ctrl + Alt + R"],
                  ["Open workspace terminal", "Ctrl + Alt + T"],
                  ["Isolate in new git worktree", "Ctrl + Alt + W"],
                  ["Close overlay / menu", "Esc"],
                  ["Reset zoom", "Ctrl + 0"],
                ].map(([label, keys]) => (
                  <div key={label} className="flex items-center justify-between px-4 py-3">
                    <span className="text-[12px] text-zinc-200">{label}</span>
                    <kbd className="rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
                      {keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
