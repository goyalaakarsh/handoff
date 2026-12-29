import React from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warn" | "danger" | "info";

const TONE_CLS: Record<BadgeTone, string> = {
  neutral: "bg-zinc-800 text-zinc-300",
  accent: "bg-accent-500/15 text-accent-300 ring-1 ring-accent-500/25",
  success: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/25",
  warn: "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/25",
  danger: "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/25",
  info: "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/25",
};

export const Badge: React.FC<{
  tone?: BadgeTone;
  mono?: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ tone = "neutral", mono = false, className = "", children }) => (
  <span
    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
      mono ? "font-mono" : ""
    } ${TONE_CLS[tone]} ${className}`}
  >
    {children}
  </span>
);
