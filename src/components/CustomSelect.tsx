import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { getCurrentZoom } from "../zoom";

export interface SelectOption {
  value: string;
  label: string;
  sub?: string;
  badge?: string;
  group?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  placement?: "up" | "down";
  align?: "left" | "right";
  searchPlaceholder?: string;
  className?: string;
  menuClassName?: string;
  triggerClassName?: string;
  leadingIcon?: React.ReactNode;
  iconOnly?: boolean;
  title?: string;
  mono?: boolean;
  footerAction?: { label: string; onClick: () => void };
}

/**
 * Theme-matched custom dropdown menu with full keyboard navigation.
 */
export const CustomSelect: React.FC<Props> = ({
  value,
  options,
  onChange,
  ariaLabel,
  placement = "down",
  align = "left",
  searchPlaceholder = "Filter…",
  className = "",
  menuClassName = "",
  triggerClassName = "",
  leadingIcon,
  iconOnly = false,
  title,
  mono = false,
  footerAction,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  const computeMenuStyle = (): React.CSSProperties => {
    if (!triggerRef.current) return {};
    const z = getCurrentZoom() || 1;
    const vw = window.innerWidth / z;
    const vh = window.innerHeight / z;
    const r = triggerRef.current.getBoundingClientRect();
    const top = r.top / z;
    const bottom = r.bottom / z;
    const left = r.left / z;
    const right = r.right / z;
    const margin = 8;
    const spaceBelow = vh - bottom - margin;
    const spaceAbove = top - margin;
    const openUp =
      placement === "up"
        ? spaceAbove > 120 || spaceAbove >= spaceBelow
        : spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxH = Math.max(120, Math.min(320, openUp ? spaceAbove - 6 : spaceBelow - 6));
    const estW = Math.min(Math.max(200, right - left), vw - margin * 2);
    const fixedLeft =
      align === "right"
        ? Math.min(Math.max(margin, right - estW), Math.max(margin, vw - estW - margin))
        : Math.min(Math.max(margin, left), Math.max(margin, vw - estW - margin));
    return openUp
      ? {
          position: "fixed",
          left: fixedLeft,
          bottom: vh - top + 6,
          maxHeight: maxH,
          maxWidth: Math.max(180, vw - margin * 2),
        }
      : {
          position: "fixed",
          left: fixedLeft,
          top: bottom + 6,
          maxHeight: maxH,
          maxWidth: Math.max(180, vw - margin * 2),
        };
  };

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    setMenuStyle(computeMenuStyle());
  }, [open, placement, align]);

  useEffect(() => {
    if (!open) return;
    const update = () => setMenuStyle(computeMenuStyle());
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, { capture: true, passive: true });
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, { capture: true });
    };
  }, [open, placement, align]);
  const listId = useId();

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

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const selIdx = visible.findIndex((o) => o.value === value && !o.disabled);
    setActiveIdx(selIdx >= 0 ? selIdx : Math.max(0, visible.findIndex((o) => !o.disabled)));
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((cur) => {
          if (visible.length === 0) return 0;
          let next = cur;
          for (let i = 1; i <= visible.length; i++) {
            const cand = (cur + i) % visible.length;
            if (!visible[cand].disabled) {
              next = cand;
              break;
            }
          }
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((cur) => {
          if (visible.length === 0) return 0;
          let next = cur;
          for (let i = 1; i <= visible.length; i++) {
            const cand = (cur - i + visible.length) % visible.length;
            if (!visible[cand].disabled) {
              next = cand;
              break;
            }
          }
          return next;
        });
      } else if (e.key === "Home") {
        e.preventDefault();
        const first = visible.findIndex((o) => !o.disabled);
        if (first >= 0) setActiveIdx(first);
      } else if (e.key === "End") {
        e.preventDefault();
        for (let i = visible.length - 1; i >= 0; i--) {
          if (!visible[i].disabled) {
            setActiveIdx(i);
            break;
          }
        }
      } else if (e.key === "Enter" && visible[activeIdx] && !visible[activeIdx].disabled) {
        e.preventDefault();
        setOpen(false);
        onChange(visible[activeIdx].value);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, visible, activeIdx, value, onChange]);

  const active = options.find((o) => o.value === value) ?? options[0];
  const activeOptId = open && visible[activeIdx] ? `${listId}-opt-${activeIdx}` : undefined;
  const triggerTitle = title ?? (iconOnly && active ? `${ariaLabel ? `${ariaLabel}: ` : ""}${active.label}` : undefined);

  return (
    <div ref={wrapRef} className={`relative inline-flex ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        title={triggerTitle}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-activedescendant={activeOptId}
        onClick={() => {
          setOpen((v) => {
            if (!v) setMenuStyle(computeMenuStyle());
            return !v;
          });
        }}
        className={`flex w-full items-center justify-between gap-1.5 rounded-full ${
          iconOnly ? "px-2 py-1" : "px-2.5 py-1"
        } text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 ${
          open ? "bg-zinc-800 text-zinc-100" : ""
        } ${mono ? "font-mono text-[11px]" : ""} ${triggerClassName}`}
      >
        {iconOnly ? (
          active?.icon ?? leadingIcon ?? <span className="truncate">{active?.label ?? value}</span>
        ) : (
          <>
            {leadingIcon}
            <span className="truncate">{active?.label ?? value}</span>
          </>
        )}
        <ChevronDown
          size={11}
          className={`shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div
          ref={menuRef}
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          style={menuStyle}
          className={`fixed z-[130] min-w-[200px] overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-900 p-1 shadow-2xl ${menuClassName}`}
        >
          {showSearch && (
            <div className="border-b border-zinc-800 px-1.5 pb-1.5 pt-1">
              <input
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIdx(0);
                }}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="w-full rounded-md bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200 outline-none ring-1 ring-zinc-800 placeholder:text-zinc-500 focus:ring-accent-500/60"
              />
            </div>
          )}
          <div className="max-h-64 overflow-y-auto">
            {visible.map((opt, idx) => {
              const sel = opt.value === value;
              const isFocused = idx === activeIdx;
              const prevGroup = idx > 0 ? visible[idx - 1].group : undefined;
              const showGroup = opt.group && opt.group !== prevGroup;
              return (
                <React.Fragment key={opt.value}>
                  {showGroup && (
                    <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                      {opt.group}
                    </div>
                  )}
                  <button
                    id={`${listId}-opt-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={sel}
                    disabled={opt.disabled}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => {
                      if (opt.disabled) return;
                      setOpen(false);
                      onChange(opt.value);
                      triggerRef.current?.focus();
                    }}
                    className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition ${
                      sel
                        ? "bg-zinc-800 font-medium text-zinc-100"
                        : isFocused
                          ? "bg-zinc-800/70 text-zinc-100"
                          : "text-zinc-300 hover:bg-zinc-800/60 hover:text-zinc-100"
                    } ${opt.disabled ? "cursor-not-allowed opacity-45" : ""}`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {opt.icon && <span className="flex shrink-0 items-center">{opt.icon}</span>}
                      <div className="min-w-0 flex-1">
                        <div className={`truncate ${mono ? "font-mono text-[11px]" : ""}`}>
                          {opt.label}
                        </div>
                        {opt.sub && (
                          <div className="truncate text-[11px] text-zinc-500">{opt.sub}</div>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {opt.badge && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] font-medium text-zinc-400">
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
