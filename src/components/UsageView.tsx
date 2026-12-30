import React, { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Check,
  Coins,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  SlidersHorizontal,
  Terminal,
  Zap,
} from "lucide-react";
import { estimateCostUsd, formatUsd } from "../cost";
import { formatTokens } from "../format";
import { copyText } from "../clipboard";
import { getProviderMeta } from "./Sidebar";
import { Segmented } from "./ui";
import type { AgentSession, AgentStatus, ProviderId } from "../types";

export interface AgyQuotaItem {
  group: string;
  label: string;
  remaining_pct: number;
  resets_at: string;
}

export interface ProviderQuotaOverview {
  id: string;
  installed: boolean;
  signed_in: boolean;
  auth_method: string;
  auth_detail: string;
  quota_mode: "live" | "cli_command" | "account_managed" | "signed_out" | "not_installed";
  cli_hint: string;
  cli_summary?: string | null;
  limits: AgyQuotaItem[];
  checked_at_ms: number;
}

export interface UsageBudgetSettings {
  monthlyBudgetUsd: number;
  quotaWarnPct: number;
  providerBudgets: Record<string, number>;
}

interface Props {
  sessions: AgentSession[];
  agents?: AgentStatus[];
  agyQuota: AgyQuotaItem[];
  budgets?: UsageBudgetSettings;
  onBudgetsChange?: (next: UsageBudgetSettings) => void;
  onRefreshQuota: () => void;
  onOpenSession?: (sessionId: string) => void;
  onOpenProviders?: () => void;
  notify?: (msg: string) => void;
}

type RangeKey = "24h" | "7d" | "30d" | "all";
type BreakdownTab = "models" | "providers" | "chats";

const ALL_PROVIDERS: ProviderId[] = [
  "agy",
  "claude",
  "codex",
  "opencode",
  "gemini",
  "aider",
  "cursor",
  "copilot",
  "kiro",
];

const RANGE_MS: Record<RangeKey, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  all: 0,
};

function formatCompact(n: number): string {
  return formatTokens(n);
}

function formatResetRelative(iso: string): string {
  if (!iso) return "";
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "Resetting now";
  const mins = Math.round(ms / 60000);
  if (mins < 60) return `Resets in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Resets in ${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `Resets in ${days}d ${hrs % 24}h`;
}

function barColorForRemaining(pct: number, warnPct: number): string {
  if (pct <= Math.min(15, warnPct)) return "bg-rose-500";
  if (pct <= Math.max(warnPct + 20, 40)) return "bg-amber-400";
  return "bg-emerald-500";
}

function shortModelName(model: string): string {
  if (!model || model === "default") return "Default";
  const parts = model.split("/");
  return parts[parts.length - 1];
}

export const UsageView: React.FC<Props> = ({
  sessions,
  agents = [],
  agyQuota,
  budgets = { monthlyBudgetUsd: 0, quotaWarnPct: 20, providerBudgets: {} },
  onBudgetsChange,
  onRefreshQuota,
  onOpenSession,
  onOpenProviders,
  notify,
}) => {
  const [range, setRange] = useState<RangeKey>("all");
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>("models");
  const [overview, setOverview] = useState<ProviderQuotaOverview[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [showBudgets, setShowBudgets] = useState(false);
  const [copiedHint, setCopiedHint] = useState<string | null>(null);
  const [lastChecked, setLastChecked] = useState<number>(0);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const list = await invoke<ProviderQuotaOverview[]>("get_provider_quota_overview");
      setOverview(Array.isArray(list) ? list : []);
      setLastChecked(Date.now());
    } catch {
      /* ignore */
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleRefreshAll = () => {
    onRefreshQuota();
    loadOverview();
    notify?.("Refreshing live quotas & provider auth…");
  };

  const handleCopyHint = (id: string, cmd: string) => {
    copyText(cmd);
    setCopiedHint(id);
    window.setTimeout(() => setCopiedHint((cur) => (cur === id ? null : cur)), 1300);
  };

  const filteredSessions = useMemo(() => {
    if (range === "all") return sessions;
    const cutoff = Date.now() - RANGE_MS[range];
    return sessions.filter((s) => (s.updatedAt || s.createdAt || 0) >= cutoff);
  }, [sessions, range]);

  const stats = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    let totalCached = 0;
    let totalThink = 0;
    let totalUsd = 0;

    const provMap = new Map<
      string,
      {
        id: string;
        label: string;
        dot: string;
        input: number;
        output: number;
        cached: number;
        thinking: number;
        tokens: number;
        usd: number;
        sessions: number;
      }
    >();

    for (const pid of ALL_PROVIDERS) {
      const meta = getProviderMeta(pid);
      provMap.set(pid, {
        id: pid,
        label: meta.label,
        dot: meta.dot,
        input: 0,
        output: 0,
        cached: 0,
        thinking: 0,
        tokens: 0,
        usd: 0,
        sessions: 0,
      });
    }

    const modelMap = new Map<
      string,
      {
        key: string;
        model: string;
        provider: string;
        providerLabel: string;
        dot: string;
        input: number;
        output: number;
        cached: number;
        thinking: number;
        tokens: number;
        usd: number;
        turns: number;
        sessions: Set<string>;
      }
    >();

    const chatRows: {
      id: string;
      title: string;
      provider: string;
      providerLabel: string;
      dot: string;
      model: string;
      input: number;
      output: number;
      cached: number;
      tokens: number;
      usd: number;
      messages: number;
      updatedAt: number;
    }[] = [];

    for (const s of filteredSessions) {
      const inp = s.inputTokens || 0;
      const out = s.outputTokens || 0;
      const cac = s.cachedTokens || 0;
      const thk = s.thinkingTokens || 0;
      const chatUsd = estimateCostUsd(s.model, inp, out, cac);

      totalIn += inp;
      totalOut += out;
      totalCached += cac;
      totalThink += thk;
      totalUsd += chatUsd;

      const pMeta = getProviderMeta(s.provider);
      const curP = provMap.get(s.provider) ?? {
        id: s.provider,
        label: pMeta.label,
        dot: pMeta.dot,
        input: 0,
        output: 0,
        cached: 0,
        thinking: 0,
        tokens: 0,
        usd: 0,
        sessions: 0,
      };
      curP.input += inp;
      curP.output += out;
      curP.cached += cac;
      curP.thinking += thk;
      curP.tokens += inp + out;
      curP.usd += chatUsd;
      curP.sessions += 1;
      provMap.set(s.provider, curP);

      const msgWithUsage = s.messages.filter(
        (m) => m.role === "assistant" && ((m.inputTokens || 0) > 0 || (m.outputTokens || 0) > 0)
      );
      if (msgWithUsage.length > 0) {
        for (const m of msgWithUsage) {
          const mProv = m.provider || s.provider;
          const mModel = m.model || s.model || "default";
          const mKey = `${mProv}::${mModel}`;
          const mMeta = getProviderMeta(mProv);
          const mi = m.inputTokens || 0;
          const mo = m.outputTokens || 0;
          const mc = m.cachedTokens || 0;
          const mt = m.thinkingTokens || 0;
          const existing = modelMap.get(mKey) ?? {
            key: mKey,
            model: mModel,
            provider: mProv,
            providerLabel: mMeta.label,
            dot: mMeta.dot,
            input: 0,
            output: 0,
            cached: 0,
            thinking: 0,
            tokens: 0,
            usd: 0,
            turns: 0,
            sessions: new Set<string>(),
          };
          existing.input += mi;
          existing.output += mo;
          existing.cached += mc;
          existing.thinking += mt;
          existing.tokens += mi + mo;
          existing.usd += estimateCostUsd(mModel, mi, mo, mc);
          existing.turns += 1;
          existing.sessions.add(s.id);
          modelMap.set(mKey, existing);
        }
      } else if (inp + out > 0) {
        const mModel = s.model || "default";
        const mKey = `${s.provider}::${mModel}`;
        const existing = modelMap.get(mKey) ?? {
          key: mKey,
          model: mModel,
          provider: s.provider,
          providerLabel: pMeta.label,
          dot: pMeta.dot,
          input: 0,
          output: 0,
          cached: 0,
          thinking: 0,
          tokens: 0,
          usd: 0,
          turns: 0,
          sessions: new Set<string>(),
        };
        existing.input += inp;
        existing.output += out;
        existing.cached += cac;
        existing.thinking += thk;
        existing.tokens += inp + out;
        existing.usd += chatUsd;
        existing.turns += Math.max(1, s.messages.filter((m) => m.role === "assistant").length);
        existing.sessions.add(s.id);
        modelMap.set(mKey, existing);
      }

      if (inp + out > 0 || s.messages.length > 0) {
        chatRows.push({
          id: s.id,
          title: s.title || "Untitled conversation",
          provider: s.provider,
          providerLabel: pMeta.label,
          dot: pMeta.dot,
          model: s.model || "default",
          input: inp,
          output: out,
          cached: cac,
          tokens: inp + out,
          usd: chatUsd,
          messages: s.messages.length,
          updatedAt: s.updatedAt || s.createdAt || 0,
        });
      }
    }

    const providers = Array.from(provMap.values()).sort(
      (a, b) => b.tokens - a.tokens || b.sessions - a.sessions || a.label.localeCompare(b.label)
    );
    const models = Array.from(modelMap.values()).sort(
      (a, b) => b.tokens - a.tokens || b.usd - a.usd || a.model.localeCompare(b.model)
    );
    const topChats = chatRows
      .sort((a, b) => b.tokens - a.tokens || b.usd - a.usd)
      .slice(0, 15);

    const totalTok = totalIn + totalOut;
    const uncachedIn = Math.max(0, totalIn - totalCached);
    const mixSum = Math.max(1, uncachedIn + totalCached + totalOut + totalThink);
    const cachePct = totalIn > 0 ? Math.min(100, Math.round((totalCached / totalIn) * 100)) : 0;
    const maxModelTok = Math.max(1, ...models.map((m) => m.tokens));
    const maxProvTok = Math.max(1, ...providers.map((p) => p.tokens));
    const maxChatTok = Math.max(1, ...topChats.map((c) => c.tokens));

    return {
      totalIn,
      totalOut,
      totalCached,
      totalThink,
      uncachedIn,
      mixSum,
      totalTok,
      totalUsd,
      cachePct,
      providers,
      models,
      topChats,
      maxModelTok,
      maxProvTok,
      maxChatTok,
    };
  }, [filteredSessions]);

  const overviewById = useMemo(() => {
    const m = new Map<string, ProviderQuotaOverview>();
    for (const o of overview) m.set(o.id, o);
    return m;
  }, [overview]);

  const monthlySpendAll = useMemo(() => {
    const cutoff = Date.now() - RANGE_MS["30d"];
    let total = 0;
    const byProv: Record<string, number> = {};
    for (const s of sessions) {
      if ((s.updatedAt || s.createdAt || 0) < cutoff) continue;
      const usd = estimateCostUsd(s.model, s.inputTokens || 0, s.outputTokens || 0, s.cachedTokens || 0);
      total += usd;
      byProv[s.provider] = (byProv[s.provider] || 0) + usd;
    }
    return { total, byProv };
  }, [sessions]);

  const globalBudget = budgets.monthlyBudgetUsd || 0;
  const globalBudgetPctLeft =
    globalBudget > 0
      ? Math.max(0, Math.min(100, Math.round(((globalBudget - monthlySpendAll.total) / globalBudget) * 100)))
      : null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Usage &amp; Quotas</h2>
          <p className="mt-0.5 text-[11.5px] text-zinc-400">
            Separate view of <strong className="font-medium text-zinc-200">remaining limits (quotas)</strong> and{" "}
            <strong className="font-medium text-zinc-200">consumed tokens &amp; spend (usage)</strong> across every provider and model.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            value={range}
            onChange={(v) => setRange(v as RangeKey)}
            options={[
              { value: "24h", label: "24h" },
              { value: "7d", label: "7d" },
              { value: "30d", label: "30d" },
              { value: "all", label: "All" },
            ]}
          />
          {onBudgetsChange && (
            <button
              type="button"
              onClick={() => setShowBudgets((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                showBudgets
                  ? "border-zinc-600 bg-zinc-800 text-zinc-100"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
              }`}
            >
              <SlidersHorizontal size={12} /> Budgets
            </button>
          )}
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={loadingOverview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
          >
            <RefreshCw size={12} className={loadingOverview ? "animate-spin" : ""} /> Refresh Limits
          </button>
        </div>
      </div>

      {/* Inline Budget Controls */}
      {showBudgets && onBudgetsChange && (
        <div className="space-y-3 rounded-xl border border-zinc-700/80 bg-[#18181b] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[12.5px] font-semibold text-zinc-100">Monthly Spend Budgets</div>
              <div className="text-[10.5px] text-zinc-500">
                Optional local budgets give you live remaining-% bars for providers without a public quota API.
              </div>
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <label className="flex items-center gap-1.5 text-zinc-400">
                <span>Global $/mo</span>
                <input
                  type="number"
                  min={0}
                  step={5}
                  value={budgets.monthlyBudgetUsd || ""}
                  placeholder="Off"
                  onChange={(e) =>
                    onBudgetsChange({
                      ...budgets,
                      monthlyBudgetUsd: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-20 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 outline-none focus:border-zinc-500"
                />
              </label>
              <label className="flex items-center gap-1.5 text-zinc-400">
                <span>Warn ≤ %</span>
                <input
                  type="number"
                  min={5}
                  max={50}
                  step={5}
                  value={budgets.quotaWarnPct}
                  onChange={(e) =>
                    onBudgetsChange({
                      ...budgets,
                      quotaWarnPct: Math.min(50, Math.max(5, Number(e.target.value) || 20)),
                    })
                  }
                  className="w-16 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-100 outline-none focus:border-zinc-500"
                />
              </label>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {ALL_PROVIDERS.map((pid) => {
              const meta = getProviderMeta(pid);
              const val = budgets.providerBudgets?.[pid] || "";
              return (
                <label
                  key={pid}
                  className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-2.5 py-1.5 text-[10.5px]"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-zinc-300">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`} />
                    <span className="truncate">{meta.label}</span>
                  </span>
                  <input
                    type="number"
                    min={0}
                    step={5}
                    value={val}
                    placeholder="$"
                    onChange={(e) =>
                      onBudgetsChange({
                        ...budgets,
                        providerBudgets: {
                          ...budgets.providerBudgets,
                          [pid]: Math.max(0, Number(e.target.value) || 0),
                        },
                      })
                    }
                    className="w-14 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-right font-mono text-[10.5px] text-zinc-100 outline-none focus:border-zinc-500"
                  />
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
            <Zap size={11} className="text-accent-400" />
            Total Tokens ({range})
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
            {formatCompact(stats.totalTok)}
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            In {formatCompact(stats.totalIn)} · Out {formatCompact(stats.totalOut)}
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
            <Coins size={11} className="text-accent-400" />
            Est. Spend ({range})
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
            {formatUsd(stats.totalUsd)}
          </div>
          {globalBudget > 0 && globalBudgetPctLeft !== null ? (
            <div className="mt-1.5 space-y-1">
              <div className="flex justify-between font-mono text-[9.5px] text-zinc-400">
                <span>{globalBudgetPctLeft}% left</span>
                <span>of {formatUsd(globalBudget)}/mo</span>
              </div>
              <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={`h-full rounded-full ${barColorForRemaining(globalBudgetPctLeft, budgets.quotaWarnPct)}`}
                  style={{ width: `${Math.max(2, globalBudgetPctLeft)}%` }}
                />
              </div>
            </div>
          ) : (
            <div className="mt-1 font-mono text-[10px] text-zinc-500">
              30d: {formatUsd(monthlySpendAll.total)} · list price est.
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
            <Database size={11} className="text-accent-400" />
            Prompt Cache Hit
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
            {stats.cachePct}%
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            {formatCompact(stats.totalCached)} cached · {formatCompact(stats.totalThink)} think
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
            <MessageSquare size={11} className="text-accent-400" />
            Chats &amp; Models
          </div>
          <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
            {filteredSessions.length} <span className="text-sm font-normal text-zinc-500">chats</span>
          </div>
          <div className="mt-1 font-mono text-[10px] text-zinc-500">
            {stats.models.length} active model{stats.models.length === 1 ? "" : "s"}
          </div>
        </div>
      </div>

      {/* SECTION 1: REMAINING QUOTAS & LIMITS (ALL PROVIDERS) */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/45 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-zinc-100">
              1. Remaining Quotas &amp; Account Limits
            </div>
            <div className="text-[10.5px] text-zinc-500">
              Real live limits where exposed by the CLI (Antigravity) + optional local USD budgets + real install/auth state for every provider. Zero fabricated percentages.
            </div>
          </div>
          {lastChecked > 0 && (
            <span className="font-mono text-[10px] text-zinc-500">
              Checked {new Date(lastChecked).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {ALL_PROVIDERS.map((pid) => {
            const meta = getProviderMeta(pid);
            const ov = overviewById.get(pid);
            const agentFallback = agents.find((a) => a.id === pid);
            const installed = ov ? ov.installed : Boolean(agentFallback?.installed);
            const liveLimits =
              ov?.limits && ov.limits.length > 0
                ? ov.limits
                : pid === "agy"
                  ? agyQuota
                  : [];
            const pBudget = budgets.providerBudgets?.[pid] || 0;
            const pSpend30d = monthlySpendAll.byProv[pid] || 0;
            const budgetPctLeft =
              pBudget > 0 ? Math.max(0, Math.min(100, Math.round(((pBudget - pSpend30d) / pBudget) * 100))) : null;

            const badge =
              liveLimits.length > 0
                ? { label: "Live Quota", cls: "bg-emerald-500/15 text-emerald-400" }
                : !installed
                  ? { label: "Not Installed", cls: "bg-zinc-800 text-zinc-500" }
                  : ov && !ov.signed_in
                    ? { label: "Signed Out", cls: "bg-rose-500/15 text-rose-400" }
                    : pBudget > 0
                      ? { label: "Budget Tracked", cls: "bg-sky-500/15 text-sky-400" }
                      : ov?.quota_mode === "cli_command"
                        ? { label: "CLI Quota", cls: "bg-amber-500/15 text-amber-300" }
                        : { label: "Account Managed", cls: "bg-zinc-800 text-zinc-400" };

            const cliHint = ov?.cli_hint || "";
            const isCopyableCmd =
              cliHint.startsWith("/") || cliHint.includes("usage") || cliHint.includes("quotas");

            return (
              <div
                key={pid}
                className="flex flex-col justify-between gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-2 text-[12px] font-semibold text-zinc-100">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${meta.dot}`} />
                      <span className="truncate">{meta.label}</span>
                    </span>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-400">
                    {ov && !ov.signed_in && installed && (
                      <AlertCircle size={11} className="shrink-0 text-rose-400" />
                    )}
                    <span className="truncate">
                      {ov
                        ? ov.auth_detail
                        : installed
                          ? "Installed — click Refresh Limits"
                          : "CLI not detected on PATH"}
                    </span>
                  </div>

                  {liveLimits.length > 0 && (
                    <div className="space-y-2 pt-0.5">
                      {liveLimits.map((q) => {
                        const rel = formatResetRelative(q.resets_at);
                        return (
                          <div key={q.label} className="space-y-1">
                            <div className="flex items-center justify-between text-[10.5px]">
                              <span className="truncate text-zinc-300">{q.label}</span>
                              <span className="shrink-0 font-mono font-semibold text-zinc-100">
                                {q.remaining_pct}% left
                              </span>
                            </div>
                            <div
                              role="progressbar"
                              aria-label={q.label}
                              aria-valuenow={q.remaining_pct}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800"
                            >
                              <div
                                className={`h-full rounded-full transition-all ${barColorForRemaining(q.remaining_pct, budgets.quotaWarnPct)}`}
                                style={{ width: `${Math.max(2, q.remaining_pct)}%` }}
                              />
                            </div>
                            {rel && (
                              <div className="font-mono text-[9.5px] text-zinc-500">{rel}</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {pBudget > 0 && budgetPctLeft !== null && (
                    <div className="space-y-1 pt-0.5">
                      <div className="flex items-center justify-between text-[10.5px]">
                        <span className="text-zinc-400">30d Budget</span>
                        <span className="font-mono text-zinc-200">
                          {formatUsd(Math.max(0, pBudget - pSpend30d))} left / {formatUsd(pBudget)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                        <div
                          className={`h-full rounded-full ${barColorForRemaining(budgetPctLeft, budgets.quotaWarnPct)}`}
                          style={{ width: `${Math.max(2, budgetPctLeft)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {ov?.cli_summary && (
                    <div className="rounded-md border border-zinc-800/80 bg-zinc-900/60 px-2 py-1 font-mono text-[10px] text-zinc-300">
                      {ov.cli_summary}
                    </div>
                  )}

                  {liveLimits.length === 0 && pBudget <= 0 && !ov?.cli_summary && installed && ov?.signed_in !== false && (
                    <div className="text-[10px] leading-relaxed text-zinc-500">
                      No public live quota API exposed. Track spend via <strong className="text-zinc-400">Budgets</strong> or check in CLI.
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-zinc-800/60 pt-2 text-[10px]">
                  {!installed || (ov && !ov.signed_in) ? (
                    onOpenProviders ? (
                      <button
                        type="button"
                        onClick={onOpenProviders}
                        className="inline-flex items-center gap-1 font-medium text-accent-400 hover:underline"
                      >
                        {!installed ? "Install CLI" : "Sign in"} <ExternalLink size={10} />
                      </button>
                    ) : (
                      <span className="text-zinc-500">Open Providers &amp; Auth</span>
                    )
                  ) : isCopyableCmd ? (
                    <button
                      type="button"
                      onClick={() => handleCopyHint(pid, cliHint)}
                      className="inline-flex items-center gap-1.5 rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-zinc-300 hover:bg-zinc-800"
                      title="Copy quota check command"
                    >
                      <Terminal size={10} className="text-zinc-500" />
                      <span>{cliHint}</span>
                      {copiedHint === pid ? (
                        <Check size={10} className="text-emerald-400" />
                      ) : (
                        <Copy size={9.5} className="text-zinc-500" />
                      )}
                    </button>
                  ) : (
                    <span className="truncate text-zinc-500">{cliHint}</span>
                  )}
                  <span className="shrink-0 font-mono text-zinc-500">
                    {formatUsd(monthlySpendAll.byProv[pid] || 0)}/30d
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* SECTION 2: USAGE CONSUMPTION & INFOGRAPHICS */}
      <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/45 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-zinc-100">
              2. Token &amp; Spend Usage Breakdown
            </div>
            <div className="text-[10.5px] text-zinc-500">
              See which model, provider, and chat consumed the most tokens and estimated cost.
            </div>
          </div>
          <Segmented
            value={breakdownTab}
            onChange={(v) => setBreakdownTab(v as BreakdownTab)}
            options={[
              { value: "models", label: `By Model (${stats.models.length})` },
              { value: "providers", label: "By Provider" },
              { value: "chats", label: `Top Chats (${stats.topChats.length})` },
            ]}
          />
        </div>

        {/* Stacked Token Mix Infographic */}
        <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
            <span className="font-medium text-zinc-300">Token Composition</span>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm bg-sky-500" />
                Input {formatCompact(stats.uncachedIn)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm bg-emerald-500" />
                Cached {formatCompact(stats.totalCached)}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm bg-violet-500" />
                Output {formatCompact(stats.totalOut)}
              </span>
              {stats.totalThink > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-amber-400" />
                  Think {formatCompact(stats.totalThink)}
                </span>
              )}
            </div>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-zinc-900">
            {stats.totalTok + stats.totalThink === 0 ? (
              <div className="h-full w-full bg-zinc-800/50" />
            ) : (
              <>
                <div
                  className="h-full bg-sky-500 transition-all"
                  style={{ width: `${(stats.uncachedIn / stats.mixSum) * 100}%` }}
                  title={`Uncached Input: ${stats.uncachedIn.toLocaleString()}`}
                />
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${(stats.totalCached / stats.mixSum) * 100}%` }}
                  title={`Cached Input: ${stats.totalCached.toLocaleString()}`}
                />
                <div
                  className="h-full bg-violet-500 transition-all"
                  style={{ width: `${(stats.totalOut / stats.mixSum) * 100}%` }}
                  title={`Output: ${stats.totalOut.toLocaleString()}`}
                />
                {stats.totalThink > 0 && (
                  <div
                    className="h-full bg-amber-400 transition-all"
                    style={{ width: `${(stats.totalThink / stats.mixSum) * 100}%` }}
                    title={`Thinking: ${stats.totalThink.toLocaleString()}`}
                  />
                )}
              </>
            )}
          </div>
        </div>

        {/* Tab Body */}
        {breakdownTab === "models" && (
          <div className="overflow-x-auto rounded-lg border border-zinc-800/80">
            {stats.models.length === 0 ? (
              <div className="px-4 py-10 text-center text-[11.5px] text-zinc-500">
                <Cpu size={20} className="mx-auto mb-2 text-zinc-600" />
                No model token usage recorded in this time window.
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-[11.5px]">
                <thead className="border-b border-zinc-800 bg-zinc-950/70 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-3.5 py-2 font-medium">Model</th>
                    <th className="px-2.5 py-2 font-medium">Provider</th>
                    <th className="px-2.5 py-2 text-right font-medium">Turns</th>
                    <th className="px-2.5 py-2 text-right font-medium">Input</th>
                    <th className="px-2.5 py-2 text-right font-medium">Cached</th>
                    <th className="px-2.5 py-2 text-right font-medium">Output</th>
                    <th className="px-2.5 py-2 text-right font-medium">Total</th>
                    <th className="px-2.5 py-2 text-right font-medium">Est. Cost</th>
                    <th className="min-w-[130px] px-3.5 py-2 font-medium">Share</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {stats.models.map((m) => {
                    const sharePct = stats.totalTok > 0 ? Math.round((m.tokens / stats.totalTok) * 100) : 0;
                    const barW = Math.max(3, Math.round((m.tokens / stats.maxModelTok) * 100));
                    return (
                      <tr key={m.key} className="hover:bg-zinc-800/30">
                        <td className="px-3.5 py-2 font-mono font-medium text-zinc-100" title={m.model}>
                          {shortModelName(m.model)}
                        </td>
                        <td className="px-2.5 py-2 text-zinc-400">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
                            {m.providerLabel}
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{m.turns}</td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{formatCompact(m.input)}</td>
                        <td className="px-2.5 py-2 text-right font-mono text-emerald-400/90">{formatCompact(m.cached)}</td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{formatCompact(m.output)}</td>
                        <td className="px-2.5 py-2 text-right font-mono font-medium text-zinc-100">{formatCompact(m.tokens)}</td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-200">{formatUsd(m.usd)}</td>
                        <td className="px-3.5 py-2">
                          <div className="flex items-center gap-2">
                            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-900">
                              <div className="h-full rounded-full bg-accent-500/85" style={{ width: `${barW}%` }} />
                            </div>
                            <span className="w-8 text-right font-mono text-[10px] text-zinc-400">{sharePct}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {breakdownTab === "providers" && (
          <div className="overflow-x-auto rounded-lg border border-zinc-800/80">
            <table className="w-full border-collapse text-left text-[11.5px]">
              <thead className="border-b border-zinc-800 bg-zinc-950/70 text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-3.5 py-2 font-medium">Provider</th>
                  <th className="px-2.5 py-2 text-right font-medium">Chats</th>
                  <th className="px-2.5 py-2 text-right font-medium">Input</th>
                  <th className="px-2.5 py-2 text-right font-medium">Cached</th>
                  <th className="px-2.5 py-2 text-right font-medium">Output</th>
                  <th className="px-2.5 py-2 text-right font-medium">Total</th>
                  <th className="px-2.5 py-2 text-right font-medium">Est. Cost</th>
                  <th className="min-w-[130px] px-3.5 py-2 font-medium">Usage Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {stats.providers.map((p) => {
                  const sharePct = stats.totalTok > 0 ? Math.round((p.tokens / stats.totalTok) * 100) : 0;
                  const barW = p.tokens > 0 ? Math.max(3, Math.round((p.tokens / stats.maxProvTok) * 100)) : 0;
                  return (
                    <tr key={p.id} className="hover:bg-zinc-800/30">
                      <td className="px-3.5 py-2 font-medium text-zinc-200">
                        <span className="inline-flex items-center gap-2 whitespace-nowrap">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${p.dot}`} />
                          {p.label}
                        </span>
                      </td>
                      <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{p.sessions}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{formatCompact(p.input)}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-emerald-400/90">{formatCompact(p.cached)}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{formatCompact(p.output)}</td>
                      <td className="px-2.5 py-2 text-right font-mono font-medium text-zinc-100">{formatCompact(p.tokens)}</td>
                      <td className="px-2.5 py-2 text-right font-mono text-zinc-200">{formatUsd(p.usd)}</td>
                      <td className="px-3.5 py-2">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-900">
                            {barW > 0 && (
                              <div className="h-full rounded-full bg-sky-500/85" style={{ width: `${barW}%` }} />
                            )}
                          </div>
                          <span className="w-8 text-right font-mono text-[10px] text-zinc-400">{sharePct}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {breakdownTab === "chats" && (
          <div className="overflow-x-auto rounded-lg border border-zinc-800/80">
            {stats.topChats.length === 0 ? (
              <div className="px-4 py-10 text-center text-[11.5px] text-zinc-500">
                <MessageSquare size={20} className="mx-auto mb-2 text-zinc-600" />
                No chats found in this time window.
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-[11.5px]">
                <thead className="border-b border-zinc-800 bg-zinc-950/70 text-[10px] uppercase tracking-wider text-zinc-500">
                  <tr>
                    <th className="px-3.5 py-2 font-medium">Chat</th>
                    <th className="px-2.5 py-2 font-medium">Provider / Model</th>
                    <th className="px-2.5 py-2 text-right font-medium">Msgs</th>
                    <th className="px-2.5 py-2 text-right font-medium">Total Tokens</th>
                    <th className="px-2.5 py-2 text-right font-medium">Est. Cost</th>
                    <th className="min-w-[120px] px-3.5 py-2 font-medium">Relative</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {stats.topChats.map((c) => {
                    const barW = c.tokens > 0 ? Math.max(3, Math.round((c.tokens / stats.maxChatTok) * 100)) : 0;
                    return (
                      <tr
                        key={c.id}
                        className={`transition hover:bg-zinc-800/35 ${onOpenSession ? "cursor-pointer" : ""}`}
                        onClick={() => onOpenSession?.(c.id)}
                      >
                        <td className="max-w-[260px] truncate px-3.5 py-2 font-medium text-zinc-100">
                          {c.title}
                        </td>
                        <td className="px-2.5 py-2 text-zinc-400">
                          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                            <span className={`h-1.5 w-1.5 rounded-full ${c.dot}`} />
                            <span>{c.providerLabel}</span>
                            <span className="font-mono text-[10px] text-zinc-500">{shortModelName(c.model)}</span>
                          </span>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-400">{c.messages}</td>
                        <td className="px-2.5 py-2 text-right font-mono font-medium text-zinc-100">
                          {formatCompact(c.tokens)}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-zinc-200">{formatUsd(c.usd)}</td>
                        <td className="px-3.5 py-2">
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-900">
                            {barW > 0 && (
                              <div className="h-full rounded-full bg-violet-500/80" style={{ width: `${barW}%` }} />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        <div className="text-[10px] text-zinc-500">
          Est. USD spend uses list-price rates per 1M tokens (cached reads at ~10% of input). Remaining % limits are strictly live (Antigravity) or calculated against budgets you configure.
        </div>
      </div>
    </div>
  );
};
