import React, { useMemo } from "react";
import { Coins, Database, MessageSquare, RefreshCw, Zap } from "lucide-react";
import { estimateCostUsd, formatUsd } from "../cost";
import { getProviderMeta } from "./Sidebar";
import type { AgentSession, ProviderId } from "../types";

export interface AgyQuotaItem {
  group: string;
  label: string;
  remaining_pct: number;
  resets_at: string;
}

interface Props {
  sessions: AgentSession[];
  agyQuota: AgyQuotaItem[];
  onRefreshQuota: () => void;
}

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

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const UsageView: React.FC<Props> = ({ sessions, agyQuota, onRefreshQuota }) => {
  const stats = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    let totalCached = 0;
    let totalThink = 0;
    let totalUsd = 0;

    const map = new Map<
      string,
      {
        id: string;
        label: string;
        dot: string;
        input: number;
        output: number;
        cached: number;
        tokens: number;
        usd: number;
        sessions: number;
      }
    >();

    for (const pid of ALL_PROVIDERS) {
      const meta = getProviderMeta(pid);
      map.set(pid, {
        id: pid,
        label: meta.label,
        dot: meta.dot,
        input: 0,
        output: 0,
        cached: 0,
        tokens: 0,
        usd: 0,
        sessions: 0,
      });
    }

    for (const s of sessions) {
      const inp = s.inputTokens || 0;
      const out = s.outputTokens || 0;
      const cac = s.cachedTokens || 0;
      totalIn += inp;
      totalOut += out;
      totalCached += cac;
      totalThink += s.thinkingTokens || 0;
      const usd = estimateCostUsd(s.model, inp, out, cac);
      totalUsd += usd;
      const meta = getProviderMeta(s.provider);
      const cur = map.get(s.provider) ?? {
        id: s.provider,
        label: meta.label,
        dot: meta.dot,
        input: 0,
        output: 0,
        cached: 0,
        tokens: 0,
        usd: 0,
        sessions: 0,
      };
      cur.input += inp;
      cur.output += out;
      cur.cached += cac;
      cur.tokens += inp + out;
      cur.usd += usd;
      cur.sessions += 1;
      map.set(s.provider, cur);
    }

    const providers = Array.from(map.values()).sort(
      (a, b) => b.tokens - a.tokens || b.sessions - a.sessions || a.label.localeCompare(b.label)
    );
    const maxTok = Math.max(1, ...providers.map((p) => p.tokens));
    const totalTok = totalIn + totalOut;
    const cachePct = totalIn > 0 ? Math.min(100, Math.round((totalCached / totalIn) * 100)) : 0;

    return { totalIn, totalOut, totalCached, totalThink, totalTok, totalUsd, cachePct, providers, maxTok };
  }, [sessions]);

  const agyMinPct =
    agyQuota.length > 0 ? Math.min(...agyQuota.map((q) => q.remaining_pct)) : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Usage & Quotas</h2>
          <p className="mt-0.5 text-[11.5px] text-zinc-400">
            Structured usage and live quota overview across every provider.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefreshQuota}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
        >
          <RefreshCw size={12} /> Refresh Quotas
        </button>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Total Tokens", value: formatCompact(stats.totalTok), icon: Zap },
          { label: "Est. Spend", value: formatUsd(stats.totalUsd), icon: Coins },
          { label: "Prompt Cache", value: `${stats.cachePct}%`, icon: Database },
          { label: "Saved Chats", value: String(sessions.length), icon: MessageSquare },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-3.5"
            >
              <div className="flex items-center gap-1.5 text-[10.5px] text-zinc-500">
                <Icon size={11} className="text-accent-400" />
                {card.label}
              </div>
              <div className="mt-1 font-mono text-lg font-semibold text-zinc-100">
                {card.value}
              </div>
            </div>
          );
        })}
      </div>

      {/* Quotas & Remaining Usage — ALL Providers */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/45 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[12.5px] font-semibold text-zinc-100">
              Provider Quotas &amp; Availability
            </div>
            <div className="text-[10.5px] text-zinc-500">
              Live remaining limits where exposed by the CLI, plus tracked local usage for all other providers.
            </div>
          </div>
          {agyQuota.length === 0 && (
            <button
              type="button"
              onClick={onRefreshQuota}
              className="text-[10.5px] font-medium text-accent-400 hover:underline"
            >
              Refresh live
            </button>
          )}
        </div>

        <div className="space-y-2.5">
          {/* Antigravity Live Quota Row */}
          <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-zinc-100">
                <span className={`h-2 w-2 rounded-full ${getProviderMeta("agy").dot}`} />
                Antigravity (Google AI)
              </span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-emerald-400">
                Live Quota
              </span>
            </div>
            {agyQuota.length === 0 ? (
              <div className="text-[11px] text-zinc-500">
                Click Refresh Quotas to fetch live Weekly &amp; 5-hour limits.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {agyQuota.map((q) => {
                  const barColor =
                    q.remaining_pct < 20
                      ? "bg-rose-500"
                      : q.remaining_pct < 45
                        ? "bg-amber-400"
                        : "bg-accent-500";
                  return (
                    <div key={q.label} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-300">{q.label}</span>
                        <span className="font-mono font-semibold text-zinc-100">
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
                          className={`h-full rounded-full transition-all ${barColor}`}
                          style={{ width: `${Math.max(2, q.remaining_pct)}%` }}
                        />
                      </div>
                      {q.resets_at && (
                        <div className="font-mono text-[9.5px] text-zinc-500">
                          Resets {new Date(q.resets_at).toLocaleString()}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* All Other Providers Quota / Usage Cards */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {stats.providers
              .filter((p) => p.id !== "agy")
              .map((p) => {
                const modeLabel: Record<string, string> = {
                  claude: "Subscription / API",
                  codex: "ChatGPT / API",
                  opencode: "Multi-provider",
                  gemini: "Google AI / API",
                  aider: "BYOK API",
                  cursor: "Cursor plan",
                  copilot: "GitHub plan",
                  kiro: "Kiro plan",
                };
                const badge = modeLabel[p.id] ?? "CLI-managed";
                const sharePct =
                  stats.totalTok > 0 ? Math.round((p.tokens / stats.totalTok) * 100) : 0;
                return (
                  <div
                    key={p.id}
                    className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex min-w-0 items-center gap-2 text-[11.5px] font-medium text-zinc-200">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${p.dot}`} />
                        <span className="truncate">{p.label}</span>
                      </span>
                      <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-400">
                        {badge}
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between text-[10.5px]">
                      <span className="font-mono text-zinc-300">
                        {p.tokens > 0 ? `${formatCompact(p.tokens)} tok` : "No usage yet"}
                      </span>
                      <span className="font-mono text-zinc-500">
                        {p.sessions} chat{p.sessions === 1 ? "" : "s"} · {formatUsd(p.usd)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/80">
                      {p.tokens > 0 && (
                        <div
                          className="h-full rounded-full bg-zinc-400/70"
                          style={{ width: `${Math.max(3, sharePct)}%` }}
                        />
                      )}
                    </div>
                    <div className="text-[9.5px] text-zinc-500">
                      Remaining quota managed inside provider account
                    </div>
                  </div>
                );
              })}
          </div>
        </div>
      </div>

      {/* Structured All-Providers Table */}
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/45">
        <div className="border-b border-zinc-800 px-4 py-3 text-[12.5px] font-semibold text-zinc-100">
          All Providers Breakdown
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11.5px]">
            <thead className="border-b border-zinc-800/80 bg-zinc-950/60 text-[10.5px] uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Provider</th>
                <th className="px-3 py-2.5 text-right font-medium">Chats</th>
                <th className="px-3 py-2.5 text-right font-medium">Input</th>
                <th className="px-3 py-2.5 text-right font-medium">Output</th>
                <th className="px-3 py-2.5 text-right font-medium">Total</th>
                <th className="px-3 py-2.5 text-right font-medium">Est. Cost</th>
                <th className="px-4 py-2.5 font-medium">Quota / Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {stats.providers.map((p) => {
                const sharePct = stats.totalTok > 0 ? Math.round((p.tokens / stats.totalTok) * 100) : 0;
                const isAgy = p.id === "agy";
                const quotaLabel =
                  isAgy && agyMinPct !== null
                    ? `${agyMinPct}% quota min`
                    : p.tokens > 0
                      ? `${sharePct}% of total`
                      : "CLI-managed";
                const barWidth =
                  isAgy && agyMinPct !== null
                    ? Math.max(2, agyMinPct)
                    : p.tokens > 0
                      ? Math.max(3, Math.round((p.tokens / stats.maxTok) * 100))
                      : 0;
                return (
                  <tr key={p.id} className="transition hover:bg-zinc-800/30">
                    <td className="px-4 py-2.5 font-medium text-zinc-200">
                      <span className="inline-flex items-center gap-2 whitespace-nowrap">
                        <span className={`h-2 w-2 shrink-0 rounded-full ${p.dot}`} />
                        {p.label}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-400">
                      {p.sessions}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-400">
                      {formatCompact(p.input)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-400">
                      {formatCompact(p.output)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-medium text-zinc-200">
                      {formatCompact(p.tokens)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-200">
                      {formatUsd(p.usd)}
                    </td>
                    <td className="min-w-[140px] px-4 py-2.5">
                      <div className="space-y-1">
                        <div className="text-[10px] text-zinc-400">{quotaLabel}</div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-950">
                          {barWidth > 0 && (
                            <div
                              className={`h-full rounded-full ${
                                isAgy && agyMinPct !== null && agyMinPct < 20
                                  ? "bg-rose-500"
                                  : isAgy && agyMinPct !== null && agyMinPct < 45
                                    ? "bg-amber-400"
                                    : "bg-accent-500/85"
                              }`}
                              style={{ width: `${barWidth}%` }}
                            />
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
