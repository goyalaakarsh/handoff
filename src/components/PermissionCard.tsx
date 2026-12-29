import React, { useState } from "react";
import { AlertTriangle, ChevronRight, ShieldAlert, ShieldCheck } from "lucide-react";
import { DiffView } from "./DiffView";
import type { AcpPermissionOption } from "../types";

export interface PermissionRequestPayload {
  session_id: string;
  request_id: string;
  description: string;
  tool_kind?: string | null;
  raw_input?: string | null;
  risk_level?: "low" | "medium" | "high" | string | null;
  risk_reason?: string | null;
  options?: AcpPermissionOption[] | null;
  diff_preview?: string | null;
}

interface Props {
  request: PermissionRequestPayload;
  onRespond: (requestId: string, optionId: string) => void;
}

function prettyRaw(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export const PermissionCard: React.FC<Props> = ({ request, onRespond }) => {
  const [expanded, setExpanded] = useState(
    request.risk_level === "high" || Boolean(request.diff_preview)
  );
  const risk = request.risk_level ?? "medium";
  const isHigh = risk === "high";
  const isMedium = risk === "medium";

  const borderCls = isHigh
    ? "border-rose-500/50 bg-rose-500/10"
    : isMedium
      ? "border-amber-500/40 bg-amber-500/10"
      : "border-zinc-700/80 bg-zinc-900/80";

  const options: AcpPermissionOption[] =
    request.options && request.options.length > 0
      ? request.options
      : [
          { option_id: "allow_once", name: "Allow once", kind: "allow_once" },
          { option_id: "allow_session", name: "Allow for session", kind: "allow_always" },
          { option_id: "reject_once", name: "Deny", kind: "reject_once" },
        ];

  const hasDetails = Boolean(request.raw_input || request.diff_preview);

  return (
    <div
      role="alertdialog"
      aria-label="Approval requested"
      className={`mb-2 rounded-xl border p-3 text-[11.5px] ${borderCls}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {isHigh ? (
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-rose-400" />
          ) : isMedium ? (
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-300" />
          ) : (
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-emerald-400" />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-zinc-100">Approval requested</span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold uppercase ${
                  isHigh
                    ? "bg-rose-500/20 text-rose-300"
                    : isMedium
                      ? "bg-amber-500/20 text-amber-200"
                      : "bg-emerald-500/15 text-emerald-300"
                }`}
              >
                {isHigh ? "High Risk" : isMedium ? "Caution" : "Low Risk"}
              </span>
              {request.tool_kind && (
                <span className="rounded bg-zinc-900/90 px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-400">
                  {request.tool_kind}
                </span>
              )}
            </div>
            <div className="mt-0.5 break-words text-[11px] text-zinc-200">
              {request.description}
            </div>
            {request.risk_reason && (
              <div className="mt-0.5 text-[10.5px] text-amber-200/85">
                {request.risk_reason}
              </div>
            )}
          </div>
        </div>
        {hasDetails && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-100"
          >
            <ChevronRight
              size={11}
              className={`transition-transform ${expanded ? "rotate-90" : ""}`}
            />
            {expanded ? "Hide" : "Inspect"}
          </button>
        )}
      </div>

      {expanded && hasDetails && (
        <div className="mt-2 max-h-[38vh] space-y-2 overflow-y-auto pr-0.5">
          {request.diff_preview && <DiffView diff={request.diff_preview} maxLines={160} wrap />}
          {request.raw_input && (
            <pre className="max-h-40 overflow-auto rounded-lg border border-zinc-800/80 bg-zinc-950/90 p-2 font-mono text-[10px] leading-4 text-zinc-300">
              {prettyRaw(request.raw_input)}
            </pre>
          )}
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {options.map((opt) => {
          const isReject = opt.kind.includes("reject") || opt.option_id.includes("reject");
          const isAlways = opt.kind.includes("always") || opt.option_id.includes("session");
          const cls = isReject
            ? "bg-rose-600/90 text-white hover:bg-rose-500"
            : isAlways
              ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
              : "bg-emerald-600 text-white hover:bg-emerald-500";
          return (
            <button
              key={opt.option_id}
              type="button"
              onClick={() => onRespond(request.request_id, opt.option_id)}
              className={`inline-flex h-7 items-center rounded-lg px-3 text-[11px] font-semibold transition ${cls}`}
            >
              {opt.name}
            </button>
          );
        })}
      </div>
    </div>
  );
};
