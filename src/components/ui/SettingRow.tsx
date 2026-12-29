import React from "react";

export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800/70 px-4 py-3.5 last:border-b-0">
      <div className="min-w-[200px] flex-1">
        <div className="text-[12.5px] font-medium text-zinc-100">{title}</div>
        <div className="mt-0.5 text-[11px] text-zinc-500">{description}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
