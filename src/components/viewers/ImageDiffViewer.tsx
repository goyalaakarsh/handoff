import React, { useState } from "react";

interface Props {
  oldUrl: string | null;
  newUrl: string | null;
  fileName: string;
}

export const ImageDiffViewer: React.FC<Props> = ({ oldUrl, newUrl, fileName }) => {
  const [mode, setMode] = useState<"side" | "swipe" | "onion">(
    oldUrl && newUrl ? "side" : "side"
  );
  const [ratio, setRatio] = useState(50);

  return (
    <div className="overflow-hidden rounded-lg border border-zinc-800/80 bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-zinc-900/60 px-2.5 py-1.5 text-[10.5px]">
        <span className="truncate font-mono text-zinc-300">{fileName} · Image diff</span>
        <div className="flex rounded bg-zinc-950 p-0.5">
          {(["side", "swipe", "onion"] as const).map((m) => (
            <button
              key={m}
              type="button"
              disabled={m !== "side" && (!oldUrl || !newUrl)}
              onClick={() => setMode(m)}
              className={`rounded px-2 py-0.5 capitalize transition disabled:opacity-30 ${
                mode === m ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {m === "side" ? "2-Up" : m === "swipe" ? "Swipe" : "Onion"}
            </button>
          ))}
        </div>
      </div>

      {mode === "side" && (
        <div className="grid grid-cols-2 gap-3 p-3">
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] text-rose-400">Before (HEAD)</div>
            <div className="ho-checkerboard flex min-h-[160px] items-center justify-center rounded-lg border border-rose-500/30 p-2">
              {oldUrl ? (
                <img src={oldUrl} alt="Before" className="max-h-72 max-w-full object-contain" />
              ) : (
                <span className="text-[11px] text-zinc-500">New image</span>
              )}
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] text-emerald-400">After (Working)</div>
            <div className="ho-checkerboard flex min-h-[160px] items-center justify-center rounded-lg border border-emerald-500/30 p-2">
              {newUrl ? (
                <img src={newUrl} alt="After" className="max-h-72 max-w-full object-contain" />
              ) : (
                <span className="text-[11px] text-zinc-500">Deleted image</span>
              )}
            </div>
          </div>
        </div>
      )}

      {mode === "swipe" && oldUrl && newUrl && (
        <div className="space-y-2 p-3">
          <div className="ho-checkerboard relative mx-auto flex max-h-80 w-full items-center justify-center overflow-hidden rounded-lg border border-zinc-800 p-2">
            <img src={newUrl} alt="After" className="max-h-72 max-w-full object-contain" />
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-2"
              style={{ clipPath: `inset(0 ${100 - ratio}% 0 0)` }}
            >
              <img src={oldUrl} alt="Before" className="max-h-72 max-w-full object-contain" />
            </div>
            <div
              className="pointer-events-none absolute inset-y-0 w-[2px] bg-accent-400"
              style={{ left: `${ratio}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={ratio}
            onChange={(e) => setRatio(Number(e.target.value))}
            className="w-full accent-accent-500"
          />
        </div>
      )}

      {mode === "onion" && oldUrl && newUrl && (
        <div className="space-y-2 p-3">
          <div className="ho-checkerboard relative mx-auto flex max-h-80 w-full items-center justify-center overflow-hidden rounded-lg border border-zinc-800 p-2">
            <img src={oldUrl} alt="Before" className="max-h-72 max-w-full object-contain" />
            <img
              src={newUrl}
              alt="After"
              style={{ opacity: ratio / 100 }}
              className="pointer-events-none absolute max-h-72 max-w-full object-contain"
            />
          </div>
          <div className="flex items-center gap-2 text-[10px] text-zinc-400">
            <span>HEAD</span>
            <input
              type="range"
              min={0}
              max={100}
              value={ratio}
              onChange={(e) => setRatio(Number(e.target.value))}
              className="flex-1 accent-accent-500"
            />
            <span>Working ({ratio}%)</span>
          </div>
        </div>
      )}
    </div>
  );
};
