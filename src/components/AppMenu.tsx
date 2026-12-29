import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, Menu } from "lucide-react";

export interface AppMenuItem {
  label: string;
  shortcut?: string;
  dividerBefore?: boolean;
  onClick: () => void;
}

export interface AppMenuGroup {
  label: string;
  items: AppMenuItem[];
}

interface Props {
  groups: AppMenuGroup[];
}

const KeyCaps: React.FC<{ combo: string }> = ({ combo }) => {
  const parts = combo.split("+").map((p) => p.trim()).filter(Boolean);
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {parts.map((part, i) => (
        <kbd
          key={i}
          className="rounded border border-zinc-700/80 bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[9.5px] font-medium uppercase leading-none text-zinc-400"
        >
          {part}
        </kbd>
      ))}
    </span>
  );
};

export const AppMenu: React.FC<Props> = ({ groups }) => {
  const [open, setOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setActiveGroup(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setActiveGroup(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setActiveGroup(null);
        }}
        aria-label="Open menu"
        className={`rounded-md p-1.5 transition ${
          open
            ? "bg-zinc-800 text-zinc-100"
            : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100"
        }`}
      >
        <Menu size={14} />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full z-[95] mt-1.5 w-48 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1.5 text-[12px] shadow-2xl"
          onMouseLeave={() => setActiveGroup(null)}
        >
          <div className="px-2.5 py-1 text-[10.5px] font-semibold text-zinc-500">
            Handoff
          </div>
          {groups.map((g) => {
            const isActive = activeGroup === g.label;
            return (
              <div
                key={g.label}
                className="relative"
                onMouseEnter={() => setActiveGroup(g.label)}
              >
                <button
                  type="button"
                  onClick={() => setActiveGroup(g.label)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 font-medium transition ${
                    isActive
                      ? "bg-zinc-800 text-zinc-100"
                      : "text-zinc-300 hover:bg-zinc-800/60 hover:text-zinc-100"
                  }`}
                >
                  <span>{g.label}</span>
                  <ChevronRight size={12} className="text-zinc-500" />
                </button>

                {isActive && (
                  <div className="absolute left-full top-0 z-[96] ml-1 w-64 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1.5 text-[12px] shadow-2xl">
                    {g.items.map((it) => (
                      <React.Fragment key={it.label}>
                        {it.dividerBefore && <div className="my-1 border-t border-zinc-800" />}
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            setActiveGroup(null);
                            it.onClick();
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left font-medium text-zinc-200 transition hover:bg-zinc-800 hover:text-white"
                        >
                          <span className="truncate">{it.label}</span>
                          {it.shortcut && <KeyCaps combo={it.shortcut} />}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
