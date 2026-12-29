import React, { useEffect, useState } from "react";

interface ConfirmButtonProps {
  onConfirm: () => void;
  children: React.ReactNode;
  confirmLabel?: string;
  className?: string;
  confirmClassName?: string;
  title?: string;
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * Inline 2-step confirmation button — replaces blocking window.confirm() dialogs.
 */
export const ConfirmButton: React.FC<ConfirmButtonProps> = ({
  onConfirm,
  children,
  confirmLabel = "Confirm",
  className = "",
  confirmClassName = "rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white transition hover:bg-rose-500",
  title,
  ariaLabel,
  disabled = false,
}) => {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 3500);
    return () => window.clearTimeout(t);
  }, [armed]);

  if (armed) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setArmed(false);
            onConfirm();
          }}
          className={confirmClassName}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setArmed(false);
          }}
          className="rounded-md border border-zinc-700 bg-zinc-900 px-1.5 py-1 text-[11px] text-zinc-300 transition hover:bg-zinc-800"
        >
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        setArmed(true);
      }}
      className={className}
    >
      {children}
    </button>
  );
};
