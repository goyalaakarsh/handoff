import React, { useMemo } from "react";
import { BarChart3, Coins, RefreshCw, Zap } from "lucide-react";
import { estimateCostUsd, formatUsd } from "../cost";
import { getProviderMeta } from "./Sidebar";
import type { AgentSession } from "../types";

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
    const byProvider = new Map<
      string,
      { label: string; dot: string; tokens: number; usd: number; sessions: number }
    >();

    for (const s of sessions) {
      totalIn += s.inputTokens || 0;
      totalOut += s.outputTokens || 0;
      totalCached += s.cachedTokens || 0;
      totalThink += s.thinkingTokens || 0;
      const usd = estimateCostUsd(
        s.model,
        s.inputTokens || 0,
        s.outputTokens || 0,
        s.cachedTokens || 0
      );
      totalUsd += usd;
      const meta = getProviderMeta(s.provider);
      const cur = byProvider.get(s.provider) ?? {
        label: meta.label,
        dot: meta.dot,
        tokens: 0,
        usd: 0,
        sessions: 0,
      };
      cur.tokens += (s.inputTokens || 0) + (s.outputTokens || 0);
      cur.usd += usd;
      cur.sessions += 1;
      byProvider.set(s.provider, cur);
    }

    const providers = Array.from(byProvider.values()).sort((a, b) => b.tokens - a.tokens);
    const maxTok = Math.max(1, ...providers.map((p) => p.tokens));
    const totalTok = totalIn + totalOut;
    const cachePct = totalIn > 0 ? Math.min(100, Math.round((totalCached / totalIn) * 100)) : 0;

    return { totalIn, totalOut, totalCached, totalThink, totalTok, totalUsd, cachePct, providers, maxTok };
  }, [sessions]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-zinc-100">Usage & Quotas</h2>
          <p className="mt-0.5 text-[11.5px] text-zinc-400">
            Live account quotas and cumulative token/cost breakdown across all providers.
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
          { label: "Prompt Cache", value: `${stats.cachePct}%`, icon: BarChart3 },
          { label: "Saved Chats", value: String(sessions.length), icon: BarChart3 },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-xl border border-zinc-800 bg-zinc-900/45 p-3.5"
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

      {/* Live Antigravity Quotas */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="text-[12.5px] font-medium text-zinc-100">
          Antigravity (Google AI) Live Quota
        </div>
        {agyQuota.length === 0 ? (
          <div className="text-[11px] text-zinc-500">
            No live quota data loaded yet. Click <strong>Refresh Quotas</strong> above.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {agyQuota.map((q) => {
              const barColor =
                q.remaining_pct < 20
                  ? "bg-rose-500"
                  : q.remaining_pct < 45
                    ? "bg-amber-400"
                    : "bg-accent-500";
              return (
                <div key={q.label} className="space-y-1.5 rounded-lg bg-zinc-950 p-3">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-medium text-zinc-200">{q.label}</span>
                    <span className="font-mono font-semibold text-zinc-100">
                      {q.remaining_pct}%
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-800">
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

      {/* Per-Provider Token & Spend Infographic */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/40 p-4">
        <div className="text-[12.5px] font-medium text-zinc-100">
          Usage by Provider
        </div>
        {stats.providers.length === 0 ? (
          <div className="text-[11px] text-zinc-500">No usage recorded yet.</div>
        ) : (
          <div className="space-y-3">
            {stats.providers.map((p) => {
              const pct = Math.max(3, Math.round((p.tokens / stats.maxTok) * 100));
              return (
                <div key={p.label} className="space-y-1">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="flex items-center gap-2 font-medium text-zinc-200">
                      <span className={`h-2 w-2 rounded-full ${p.dot}`} />
                      {p.label}
                      <span className="text-[10px] text-zinc-500">
                        ({p.sessions} chat{p.sessions === 1 ? "" : "s"})
                      </span>
                    </span>
                    <span className="font-mono text-[11px] text-zinc-300">
                      {formatCompact(p.tokens)} tok · {formatUsd(p.usd)}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-950">
                    <div
                      className="h-full rounded-full bg-accent-500/80 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
