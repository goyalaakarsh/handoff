import React, { useState } from "react";
import { ArrowLeft, CheckCircle2, Copy, Download, FolderSearch, LogIn, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { CustomSelect } from "./CustomSelect";
import type { AccountProfile, AgentStatus, HandoffConfig, ProviderId } from "../types";

interface Props {
  agents: AgentStatus[];
  cfg: HandoffConfig;
  onSaveConfig: (next: HandoffConfig) => void;
  onRedetect: () => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

export const AccountsView: React.FC<Props> = ({
  agents,
  cfg,
  onSaveConfig,
  onRedetect,
  onClose,
  notify,
}) => {
  const [newProvider, setNewProvider] = useState<ProviderId>("claude");
  const [newLabel, setNewLabel] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newPlan, setNewPlan] = useState("");
  const [newDir, setNewDir] = useState("");

  const addAccount = () => {
    if (!newLabel.trim()) return;
    const acc: AccountProfile = {
      id: `${newProvider}-${Date.now()}`,
      provider: newProvider,
      label: newLabel.trim(),
      email_or_user: newEmail.trim() || "Isolated CLI profile",
      plan: newPlan.trim() || "Custom",
      config_dir: newDir.trim(),
      active: false,
    };
    onSaveConfig({ ...cfg, accounts: [...cfg.accounts, acc] });
    setNewLabel("");
    setNewEmail("");
    setNewPlan("");
    setNewDir("");
    notify(`Added profile "${acc.label}"`);
  };

  return (
    <div className="fixed inset-x-0 top-[48px] bottom-[24px] z-40 flex flex-col overflow-y-auto bg-zinc-950 p-6 text-xs">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
            >
              <ArrowLeft size={13} /> Back
            </button>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">Agents, Accounts & Usage</h2>
              <p className="mt-0.5 text-[11.5px] text-zinc-400">
                Detect local CLIs, manage isolated multi-account profiles per provider, and inspect protocol capabilities.
              </p>
            </div>
          </div>
          <button
            onClick={onRedetect}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <RefreshCw size={12} /> Re-detect CLIs
          </button>
        </div>

        {/* Detected Agent CLIs */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {agents.map((a) => (
            <div
              key={a.id}
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-100">{a.name}</span>
                    {a.installed ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                        <CheckCircle2 size={10} /> Installed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-400">
                        <XCircle size={10} /> Missing
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-zinc-400">{a.protocol}</div>
                </div>
                {a.version && (
                  <span className="rounded bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                    {a.version}
                  </span>
                )}
              </div>

              {a.installed ? (
                <div className="flex items-center justify-between gap-2 rounded-md bg-zinc-950 px-2.5 py-1.5">
                  <span className="truncate font-mono text-[10px] text-zinc-400">
                    {a.resolved_path}
                  </span>
                  <button
                    onClick={() =>
                      invoke("launch_login", { provider: a.id })
                        .then(() => notify(`Opened ${a.name} login terminal`))
                        .catch((e) => notify(String(e)))
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:bg-zinc-700"
                  >
                    <LogIn size={10} /> Sign in
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() =>
                        invoke("install_agent", { provider: a.id })
                          .then(() =>
                            notify(`Installing ${a.name}… click Re-detect once complete.`)
                          )
                          .catch((e) => notify(String(e)))
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-accent-600 px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-accent-500"
                    >
                      <Download size={11} /> Install {a.name}
                    </button>
                    <button
                      onClick={async () => {
                        const picked = await invoke<string | null>("pick_binary_file", {
                          title: `Locate ${a.name} binary`,
                        });
                        if (picked) {
                          onSaveConfig({
                            ...cfg,
                            binary_overrides: { ...cfg.binary_overrides, [a.id]: picked },
                          });
                          notify(`Saved path for ${a.name}`);
                          window.setTimeout(onRedetect, 150);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[10.5px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <FolderSearch size={11} /> Locate…
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5">
                    <code className="truncate font-mono text-[10px] text-zinc-400">
                      {a.install_hint}
                    </code>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(a.install_hint);
                        notify("Copied install command");
                      }}
                      className="shrink-0 text-zinc-400 hover:text-zinc-100"
                      title="Copy install command"
                    >
                      <Copy size={11} />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Multi-Account Profiles */}
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Multi-Account Profiles</h3>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Assign separate config directories (e.g. <code className="font-mono">CLAUDE_CONFIG_DIR</code>, <code className="font-mono">CODEX_HOME</code>, <code className="font-mono">OPENCODE_CONFIG_DIR</code>) to run personal & work subscriptions in parallel.
            </p>
          </div>

          <div className="space-y-2">
            {cfg.accounts.map((acc) => (
              <div
                key={acc.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                    {acc.provider}
                  </span>
                  <span className="font-semibold text-zinc-100">{acc.label}</span>
                  <span className="text-zinc-400">· {acc.email_or_user}</span>
                  <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                    {acc.plan}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {acc.config_dir && (
                    <span className="max-w-[200px] truncate font-mono text-[10px] text-zinc-500">
                      {acc.config_dir}
                    </span>
                  )}
                  <button
                    onClick={() =>
                      onSaveConfig({
                        ...cfg,
                        accounts: cfg.accounts.filter((x) => x.id !== acc.id),
                      })
                    }
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                    title="Remove profile"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Add new isolated account profile */}
          <div className="grid grid-cols-1 gap-2 border-t border-zinc-800 pt-3 sm:grid-cols-5">
            <CustomSelect
              value={newProvider}
              onChange={(v) => setNewProvider(v as ProviderId)}
              ariaLabel="Provider"
              placement="up"
              className="rounded-md border border-zinc-700 bg-zinc-950"
              options={[
                { value: "agy", label: "Antigravity" },
                { value: "claude", label: "Claude Code" },
                { value: "codex", label: "Codex CLI" },
                { value: "opencode", label: "OpenCode" },
              ]}
            />
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Profile label (Work)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none focus:border-accent-500"
            />
            <input
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="Email / username"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none focus:border-accent-500"
            />
            <input
              value={newDir}
              onChange={(e) => setNewDir(e.target.value)}
              placeholder="Config dir (optional)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-accent-500"
            />
            <button
              disabled={!newLabel.trim()}
              onClick={addAccount}
              className="flex items-center justify-center gap-1 rounded-md bg-accent-600 px-3 py-1.5 font-medium text-white hover:bg-accent-500 disabled:opacity-40"
            >
              <Plus size={12} /> Add Profile
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
