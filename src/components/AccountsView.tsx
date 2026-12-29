import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  FolderOpen,
  FolderSearch,
  Loader2,
  LogIn,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { copyText } from "../clipboard";
import { CustomSelect } from "./CustomSelect";
import type {
  AccountAuthStatus,
  AccountProfile,
  AgentStatus,
  HandoffConfig,
  ProviderId,
} from "../types";

interface Props {
  agents: AgentStatus[];
  cfg: HandoffConfig;
  onSaveConfig: (next: HandoffConfig) => void;
  onRedetect: () => void;
  onClose: () => void;
  notify: (msg: string) => void;
  embedded?: boolean;
}

const ENV_HINT: Record<ProviderId, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  opencode: "XDG_CONFIG_HOME + XDG_DATA_HOME + OPENCODE_CONFIG_DIR",
  agy: "HOME + USERPROFILE",
  gemini: "GEMINI_CLI_HOME",
  aider: "HOME",
  cursor: "HOME",
  copilot: "HOME",
  kiro: "HOME",
};

interface ByokProvider {
  id: string;
  label: string;
  base_url: string;
  api_key: string;
  default_model: string;
  enabled: boolean;
}

interface DiagnosticCheck {
  name: string;
  ok: boolean;
  detail: string;
  remediation?: string | null;
}

interface ProviderDiagnosticReport {
  provider: string;
  installed: boolean;
  resolved_path?: string | null;
  version?: string | null;
  healthy: boolean;
  checks: DiagnosticCheck[];
}

export const AccountsView: React.FC<Props> = ({
  agents,
  cfg,
  onSaveConfig,
  onRedetect,
  onClose,
  notify,
  embedded = false,
}) => {
  const [newProvider, setNewProvider] = useState<ProviderId>("claude");
  const [newLabel, setNewLabel] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newDir, setNewDir] = useState("");
  const [authMap, setAuthMap] = useState<Record<string, AccountAuthStatus>>({});
  const [checkingIds, setCheckingIds] = useState<Record<string, boolean>>({});
  const [byokList, setByokList] = useState<ByokProvider[]>([]);
  const [byokLabel, setByokLabel] = useState("");
  const [byokUrl, setByokUrl] = useState("http://localhost:11434/v1");
  const [byokModel, setByokModel] = useState("qwen2.5-coder:7b");
  const [byokKey, setByokKey] = useState("");
  const [autoWatching, setAutoWatching] = useState<string | null>(null);
  const [diagReports, setDiagReports] = useState<ProviderDiagnosticReport[] | null>(null);
  const [diagRunning, setDiagRunning] = useState(false);
  const [section, setSection] = useState<"clis" | "accounts" | "byok">("clis");
  const [showMissing, setShowMissing] = useState(false);

  const runDiagnostics = useCallback(async () => {
    setDiagRunning(true);
    try {
      const list = await invoke<ProviderDiagnosticReport[]>("diagnose_all_providers");
      setDiagReports(list);
      const healthyCount = list.filter((r) => r.healthy).length;
      const installedCount = list.filter((r) => r.installed).length;
      notify(`Diagnostics complete: ${healthyCount}/${installedCount} installed CLIs healthy`);
    } catch (e) {
      notify(`Diagnostics failed: ${String(e)}`);
    } finally {
      setDiagRunning(false);
    }
  }, [notify]);

  const checkOne = useCallback(async (acc: AccountProfile) => {
    setCheckingIds((p) => ({ ...p, [acc.id]: true }));
    try {
      const res = await invoke<AccountAuthStatus>("check_account_auth", {
        provider: acc.provider,
        configDir: acc.config_dir || null,
      });
      setAuthMap((p) => ({ ...p, [acc.id]: res }));
    } catch (e) {
      setAuthMap((p) => ({
        ...p,
        [acc.id]: { logged_in: false, method: "error", detail: String(e) },
      }));
    } finally {
      setCheckingIds((p) => ({ ...p, [acc.id]: false }));
    }
  }, []);

  const checkAll = useCallback(() => {
    for (const acc of cfg.accounts) {
      checkOne(acc);
    }
  }, [cfg.accounts, checkOne]);

  // Auto-poll after 1-click Install / Sign-in so user never has to manually click Re-detect
  useEffect(() => {
    if (!autoWatching) return;
    let ticks = 0;
    const id = window.setInterval(() => {
      ticks += 1;
      onRedetect();
      checkAll();
      if (ticks >= 24) {
        setAutoWatching(null);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [autoWatching, onRedetect, checkAll]);

  useEffect(() => {
    invoke<ByokProvider[]>("load_byok_providers")
      .then(setByokList)
      .catch(() => {});
  }, []);

  const saveByok = (next: ByokProvider[]) => {
    setByokList(next);
    invoke("save_byok_providers", { providers: next }).catch((e) => notify(String(e)));
  };

  useEffect(() => {
    checkAll();
  }, [cfg.accounts.length, checkAll]);

  const addAccount = () => {
    if (!newLabel.trim()) return;
    const acc: AccountProfile = {
      id: `${newProvider}-${Date.now()}`,
      provider: newProvider,
      label: newLabel.trim(),
      email_or_user: newEmail.trim() || "Isolated CLI profile",
      plan: "Custom",
      config_dir: newDir.trim(),
      active: false,
    };
    onSaveConfig({ ...cfg, accounts: [...cfg.accounts, acc] });
    setNewLabel("");
    setNewEmail("");
    setNewDir("");
    notify(`Added profile "${acc.label}"`);
  };

  return (
    <div
      className={
        embedded
          ? "flex flex-col text-xs"
          : "fixed inset-x-0 top-[48px] bottom-[24px] z-40 flex flex-col overflow-y-auto bg-zinc-950 p-6 text-xs"
      }
    >
      <div className={embedded ? "w-full space-y-6" : "mx-auto w-full max-w-5xl space-y-6"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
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
              <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Providers & Auth</h2>
              <p className="mt-0.5 text-[11.5px] text-zinc-400">
                Detect local CLIs, verify live sign-in status, and run isolated personal & work accounts in parallel.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={runDiagnostics}
              disabled={diagRunning}
              className="flex items-center gap-1.5 rounded-lg border border-accent-500/40 bg-accent-500/10 px-3 py-1.5 text-[11.5px] font-medium text-accent-300 hover:bg-accent-500/20 disabled:opacity-50"
            >
              {diagRunning ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
              Run Diagnostics
            </button>
            <button
              onClick={() => {
                checkAll();
                notify("Checking account auth status…");
              }}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <ShieldCheck size={12} /> Check Auth
            </button>
            <button
              onClick={onRedetect}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11.5px] font-medium text-zinc-200 hover:bg-zinc-800"
            >
              <RefreshCw size={12} /> Re-detect CLIs
            </button>
          </div>
        </div>

        {diagReports && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-zinc-100">
                Provider Diagnostics Report
              </span>
              <button
                type="button"
                onClick={() => setDiagReports(null)}
                className="text-[10.5px] text-zinc-500 hover:text-zinc-200"
              >
                Dismiss
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
              {diagReports
                .filter((r) => r.installed)
                .map((r) => (
                  <div
                    key={r.provider}
                    className={`rounded-lg border p-2.5 text-[11px] ${
                      r.healthy
                        ? "border-emerald-500/30 bg-emerald-500/5"
                        : "border-amber-500/30 bg-amber-500/5"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-zinc-100">{r.provider}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] ${
                          r.healthy
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {r.healthy ? "Healthy" : "Needs attention"}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1">
                      {r.checks.map((c) => (
                        <div key={c.name} className="flex items-start gap-1.5 text-[10.5px]">
                          {c.ok ? (
                            <CheckCircle2 size={11} className="mt-0.5 shrink-0 text-emerald-400" />
                          ) : (
                            <XCircle size={11} className="mt-0.5 shrink-0 text-rose-400" />
                          )}
                          <div className="min-w-0">
                            <span className="font-medium text-zinc-200">{c.name}:</span>{" "}
                            <span className="text-zinc-400">{c.detail}</span>
                            {c.remediation && (
                              <div className="text-[10px] text-amber-200/80">{c.remediation}</div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* Clean Sub-Navigation Tabs */}
        {(() => {
          const installedCount = agents.filter((a) => a.installed).length;
          return (
            <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5 text-[11.5px]">
              {(
                [
                  ["clis", `CLIs (${installedCount}/${agents.length})`],
                  ["accounts", `Accounts (${cfg.accounts.length})`],
                  ["byok", `Direct APIs (${byokList.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSection(id)}
                  className={`rounded-md px-3.5 py-1.5 font-medium transition ${
                    section === id
                      ? "bg-zinc-700/90 text-zinc-100 shadow-sm ring-1 ring-zinc-600/50"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          );
        })()}

        {/* Detected Agent CLIs */}
        {section === "clis" && (
        <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div className="text-[12px] font-medium text-zinc-300">
            {showMissing ? "All Agent CLIs" : "Installed Agent CLIs"}
          </div>
          <button
            type="button"
            onClick={() => setShowMissing((v) => !v)}
            className="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[10.5px] font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            {showMissing
              ? "Hide missing"
              : `Show missing (${agents.filter((a) => !a.installed).length})`}
          </button>
        </div>
        <div className="flex flex-col gap-2.5">
          {(showMissing ? agents : agents.filter((a) => a.installed)).map((a) => (
            <div
              key={a.id}
              className="space-y-2.5 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4"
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
                      invoke("launch_login", { provider: a.id, configDir: null })
                        .then(() => {
                          setAutoWatching(a.id);
                          notify(`Opened ${a.name} sign-in — auto-detecting status…`);
                        })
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
                          .then(() => {
                            setAutoWatching(a.id);
                            notify(`Installing & signing into ${a.name}… auto-detecting when ready.`);
                          })
                          .catch((e) => notify(String(e)))
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-accent-600 px-2.5 py-1 text-[10.5px] font-medium text-white hover:bg-accent-500"
                    >
                      <Download size={11} /> 1-Click Setup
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
                        copyText(a.install_hint);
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
              <div className="text-[10px] text-zinc-500">
                Isolation env: <code className="font-mono text-zinc-400">{ENV_HINT[a.id]}</code>
              </div>
            </div>
          ))}
        </div>
        </div>
        )}

        {/* Multi-Account Profiles */}
        {section === "accounts" && (
        <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">Isolated Multi-Account Profiles</h3>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Each profile with a custom folder gets its own isolated login, credentials, and config.
              OpenCode sets <code className="font-mono">XDG_CONFIG_HOME</code>,{" "}
              <code className="font-mono">XDG_DATA_HOME</code>, and{" "}
              <code className="font-mono">OPENCODE_CONFIG_DIR</code> automatically so{" "}
              <code className="font-mono">auth.json</code> / <code className="font-mono">opencode.db</code> stay completely separated.
            </p>
          </div>

          <div className="space-y-2">
            {cfg.accounts.map((acc) => {
              const auth = authMap[acc.id];
              const checking = checkingIds[acc.id];
              return (
                <div
                  key={acc.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                      {acc.provider}
                    </span>
                    <span className="font-semibold text-zinc-100">{acc.label}</span>
                    {checking ? (
                      <span className="inline-flex items-center gap-1 rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-400">
                        <Loader2 size={9} className="animate-spin" /> Checking
                      </span>
                    ) : auth?.logged_in ? (
                      <span
                        className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400"
                        title={auth.detail}
                      >
                        <CheckCircle2 size={9} /> {auth.detail}
                      </span>
                    ) : auth ? (
                      <span
                        className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                        title={auth.detail}
                      >
                        <XCircle size={9} /> {auth.detail}
                      </span>
                    ) : null}
                    <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-500">
                      {acc.config_dir ? acc.config_dir : "Default CLI home"}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => checkOne(acc)}
                      className="rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[10px] font-medium text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                      title="Re-check auth status"
                    >
                      <RefreshCw size={10} />
                    </button>
                    <button
                      onClick={() =>
                        invoke("launch_login", {
                          provider: acc.provider,
                          configDir: acc.config_dir || null,
                        })
                          .then(() => notify(`Opened login terminal for "${acc.label}"`))
                          .catch((e) => notify(String(e)))
                      }
                      className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2.5 py-1 text-[10.5px] font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      <LogIn size={10} /> Sign in
                    </button>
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
              );
            })}
          </div>

          {/* Add new isolated account profile */}
          <div className="grid grid-cols-1 gap-2 border-t border-zinc-800 pt-3 sm:grid-cols-12">
            <div className="sm:col-span-2">
              <CustomSelect
                value={newProvider}
                onChange={(v) => setNewProvider(v as ProviderId)}
                ariaLabel="Provider"
                placement="up"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950"
                options={[
                  { value: "agy", label: "Antigravity" },
                  { value: "claude", label: "Claude Code" },
                  { value: "codex", label: "Codex CLI" },
                  { value: "opencode", label: "OpenCode" },
                  { value: "gemini", label: "Gemini CLI" },
                  { value: "aider", label: "Aider" },
                  { value: "cursor", label: "Cursor" },
                  { value: "copilot", label: "GitHub Copilot" },
                  { value: "kiro", label: "Kiro" },
                ]}
              />
            </div>
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Label (e.g. Work)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <input
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="Email / note"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <div className="flex gap-1 sm:col-span-4">
              <input
                value={newDir}
                onChange={(e) => setNewDir(e.target.value)}
                placeholder="Isolated profile folder (optional)"
                className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500"
              />
              <button
                type="button"
                onClick={async () => {
                  const picked = await invoke<string | null>("pick_folder", {
                    title: "Select Isolated Profile Directory",
                  });
                  if (picked) setNewDir(picked);
                }}
                className="rounded-md border border-zinc-700 bg-zinc-900 px-2 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
                title="Browse folder"
              >
                <FolderOpen size={12} />
              </button>
            </div>
            <button
              disabled={!newLabel.trim()}
              onClick={addAccount}
              className="flex items-center justify-center gap-1 rounded-md bg-accent-600 px-3 py-1.5 font-medium text-white hover:bg-accent-500 disabled:opacity-40 sm:col-span-2"
            >
              <Plus size={12} /> Add Profile
            </button>
          </div>
        </div>
        )}

        {/* Direct BYOK / Local API Providers (Ollama, OpenRouter, Groq, DeepSeek, OpenAI) */}
        {section === "byok" && (
        <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">
              Direct BYOK & Local API Providers
            </h3>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Zero-CLI OpenAI-compatible endpoints (Ollama, LM Studio, OpenRouter, Groq, DeepSeek, OpenAI) stored locally in <code className="font-mono">%APPDATA%\Handoff\byok.json</code>.
            </p>
          </div>
          {byokList.length > 0 && (
            <div className="space-y-1.5">
              {byokList.map((bp) => (
                <div
                  key={bp.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-zinc-100">{bp.label}</span>
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-accent-300">
                        {bp.default_model}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10px] text-zinc-500">
                      {bp.base_url} {bp.api_key ? "· Key set" : "· No key (local)"}
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      saveByok(byokList.filter((x) => x.id !== bp.id));
                      notify(`Removed BYOK provider "${bp.label}"`);
                    }}
                    className="rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                    title="Remove BYOK provider"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10.5px] text-zinc-500">1-click presets:</span>
            {[
              { label: "Ollama", url: "http://localhost:11434/v1", model: "qwen2.5-coder:7b" },
              { label: "LM Studio", url: "http://localhost:1234/v1", model: "local-model" },
              { label: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4" },
              { label: "Groq", url: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
              { label: "DeepSeek", url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
              { label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4.1" },
            ].map((pr) => (
              <button
                key={pr.label}
                type="button"
                onClick={() => {
                  setByokLabel(pr.label);
                  setByokUrl(pr.url);
                  setByokModel(pr.model);
                }}
                className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-[10.5px] text-zinc-300 transition hover:border-accent-500/50 hover:text-zinc-100"
              >
                {pr.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2 border-t border-zinc-800 pt-3 sm:grid-cols-12">
            <input
              value={byokLabel}
              onChange={(e) => setByokLabel(e.target.value)}
              placeholder="Label (e.g. Ollama)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <input
              value={byokUrl}
              onChange={(e) => setByokUrl(e.target.value)}
              placeholder="Base URL (.../v1)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500 sm:col-span-4"
            />
            <input
              value={byokModel}
              onChange={(e) => setByokModel(e.target.value)}
              placeholder="Default model"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <input
              type="password"
              value={byokKey}
              onChange={(e) => setByokKey(e.target.value)}
              placeholder="API key (optional)"
              className="rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-zinc-500 sm:col-span-2"
            />
            <button
              disabled={!byokLabel.trim() || !byokUrl.trim()}
              onClick={() => {
                const entry: ByokProvider = {
                  id: `byok-${Date.now()}`,
                  label: byokLabel.trim(),
                  base_url: byokUrl.trim(),
                  api_key: byokKey.trim(),
                  default_model: byokModel.trim() || "default",
                  enabled: true,
                };
                saveByok([...byokList, entry]);
                setByokLabel("");
                setByokKey("");
                notify(`Saved BYOK provider "${entry.label}"`);
              }}
              className="flex items-center justify-center gap-1 rounded-md bg-accent-600 px-3 py-1.5 font-medium text-white hover:bg-accent-500 disabled:opacity-40 sm:col-span-2"
            >
              <Plus size={12} /> Add API
            </button>
          </div>
        </div>
        )}
      </div>
    </div>
  );
};
