import React, { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import type { PromptPreset } from "../types";

interface Props {
  preset: PromptPreset;
  customVars: string[];
  autoVars: string[];
  onSubmit: (values: Record<string, string>) => void;
  onClose: () => void;
}

export const VariableFillModal: React.FC<Props> = ({
  preset,
  customVars,
  autoVars,
  onSubmit,
  onClose,
}) => {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(customVars.map((v) => [v, ""]))
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit(values);
  };

  return (
    <div
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleConfirm}
        role="dialog"
        aria-modal="true"
        aria-label={`Fill variables for ${preset.title}`}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-zinc-800 bg-[#141416] shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles size={14} className="shrink-0 text-accent-400" />
            <span className="truncate text-[13px] font-semibold text-zinc-100">
              {preset.title}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            aria-label="Close"
          >
            <X size={13} />
          </button>
        </div>

        <div className="space-y-3 p-4">
          {customVars.map((name, idx) => (
            <label key={name} className="block space-y-1">
              <span className="font-mono text-[11px] font-medium text-zinc-400">
                {`{${name}}`}
              </span>
              <input
                autoFocus={idx === 0}
                value={values[name] ?? ""}
                onChange={(e) => setValues((p) => ({ ...p, [name]: e.target.value }))}
                placeholder={`Enter value for ${name}…`}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-[12.5px] text-zinc-100 outline-none transition focus:border-zinc-500 placeholder:text-zinc-600"
              />
            </label>
          ))}

          {autoVars.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[10.5px] text-zinc-500">
              <span>Auto-filled:</span>
              {autoVars.map((v) => (
                <span
                  key={v}
                  className="rounded-md border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-zinc-400"
                >
                  {`{${v}}`}
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-800/80 px-4 py-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11.5px] text-zinc-300 hover:bg-zinc-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded-lg bg-zinc-100 px-3.5 py-1.5 text-[11.5px] font-medium text-zinc-950 hover:opacity-90"
          >
            Insert Prompt
          </button>
        </div>
      </form>
    </div>
  );
};
