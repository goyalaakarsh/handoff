import React from "react";

interface ToggleProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  size?: "sm" | "md";
  disabled?: boolean;
}

export const Toggle: React.FC<ToggleProps> = ({
  checked,
  onChange,
  label,
  size = "md",
  disabled = false,
}) => {
  const isSm = size === "sm";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 items-center rounded-full border transition disabled:cursor-not-allowed disabled:opacity-40 ${
        isSm ? "h-4 w-7" : "h-5 w-9"
      } ${
        checked
          ? "border-accent-500 bg-accent-600"
          : "border-zinc-700 bg-zinc-900 hover:border-zinc-600"
      }`}
    >
      <span
        className={`inline-block rounded-full bg-white shadow transition-transform ${
          isSm
            ? `h-3 w-3 ${checked ? "translate-x-[13px]" : "translate-x-[1px]"}`
            : `h-3.5 w-3.5 ${checked ? "translate-x-[18px]" : "translate-x-[2px]"}`
        }`}
      />
    </button>
  );
};
