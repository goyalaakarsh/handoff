import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  sub?: string;
  badge?: string;
  group?: string;
  disabled?: boolean;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placement?: "up" | "down";
  className?: string;
  menuClassName?: string;
  mono?: boolean;
  footerAction?: { label: string; onClick: () => void };
}

/**
 * Theme-matched custom dropdown menu — replaces 100% of ugly OS `<select>` popups.
 */
export const CustomSelect: React.FC<Props> = ({
  value,
  options,
  onChange,
  ariaLabel,
  placement = "down",
  className = "",
  menuClassName = "",
  mono = false,
  footerAction,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = options.find((o) => o.value === value) ?? options[0];
  const showSearch = options.length > 10;
  const q = query.trim().toLowerCase();
  const visible = q
    ? options.filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          o.value.toLowerCase().includes(q) ||
          (o.sub?.toLowerCase().includes(q) ?? false)
      )
    : options;

  return (
    <div ref={wrapRef} className={`relative inline-flex ${className}`}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex w-full items-center justify-between gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 ${
          open ? "bg-zinc-800 text-zinc-100" : ""
        } ${mono ? "font-mono text-[10.5px]" : ""}`}
      >
        <span className="truncate">{active?.label ?? value}</span>
        <ChevronDown
          size={11}
          className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute left-0 z-[90] min-w-[200px] max-w-[300px] overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/98 p-1 shadow-2xl backdrop-blur-sm ${
            placement === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          } ${menuClassName}`}
        >
          {showSearch && (
            <div className="border-b border-zinc-800 px-1.5 pb-1.5 pt-1">
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter models…"
                className="w-full rounded-md bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200 outline-none ring-1 ring-zinc-800 placeholder:text-zinc-500 focus:ring-accent-500/60"
              />
            </div>
          )}
          <div className="max-h-64 overflow-y-auto">
            {visible.map((opt, idx) => {
              const sel = opt.value === value;
              const prevGroup = idx > 0 ? visible[idx - 1].group : undefined;
              const showGroup = opt.group && opt.group !== prevGroup;
              return (
                <React.Fragment key={opt.value}>
                  {showGroup && (
                    <div className="px-2.5 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                      {opt.group}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={sel}
                    disabled={opt.disabled}
                    onClick={() => {
                      if (opt.disabled) return;
                      setOpen(false);
                      onChange(opt.value);
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] transition ${
                      sel
                        ? "bg-zinc-800 font-medium text-zinc-100"
                        : "text-zinc-300 hover:bg-zinc-800/60 hover:text-zinc-100"
                    } ${opt.disabled ? "cursor-not-allowed opacity-45" : ""}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className={`truncate ${mono ? "font-mono text-[11px]" : ""}`}>
                        {opt.label}
                      </div>
                      {opt.sub && (
                        <div className="truncate text-[10px] text-zinc-500">{opt.sub}</div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {opt.badge && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[9px] font-medium text-zinc-400">
                          {opt.badge}
                        </span>
                      )}
                      {sel && <Check size={12} className="text-accent-400" />}
                    </div>
                  </button>
                </React.Fragment>
              );
            })}
            {visible.length === 0 && (
              <div className="px-2.5 py-2 text-center text-[11px] text-zinc-500">
                No matches
              </div>
            )}
          </div>
          {footerAction && (
            <div className="mt-1 border-t border-zinc-800/80 pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  footerAction.onClick();
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100"
              >
                <span>{footerAction.label}</span>
                <ChevronDown size={11} className="-rotate-90 text-zinc-500" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
