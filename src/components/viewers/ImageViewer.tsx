import React, { useState } from "react";
import { Code2, Eye, Grid, Maximize2, Minus, Plus } from "lucide-react";

interface Props {
  dataUrl: string;
  fileName: string;
  svgSource?: string | null;
}

export const ImageViewer: React.FC<Props> = ({ dataUrl, fileName, svgSource }) => {
  const isSvg = fileName.toLowerCase().endsWith(".svg");
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(true);
  const [checker, setChecker] = useState(true);
  const [showSource, setShowSource] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  return (
    <div className="flex h-full flex-col bg-zinc-950">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2 font-mono text-[10.5px] text-zinc-400">
          <span>{fileName.split(".").pop()?.toUpperCase()}</span>
          {dims && (
            <span className="tabular-nums text-zinc-300">
              {dims.w} × {dims.h} px
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {isSvg && svgSource && (
            <div className="mr-1.5 flex rounded border border-zinc-800 bg-zinc-950 p-0.5">
              <button
                type="button"
                onClick={() => setShowSource(false)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] ${
                  !showSource ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Eye size={10} /> Render
              </button>
              <button
                type="button"
                onClick={() => setShowSource(true)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] ${
                  showSource ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Code2 size={10} /> Source
              </button>
            </div>
          )}

          {!showSource && (
            <>
              <button
                type="button"
                onClick={() => {
                  setFit(false);
                  setZoom((z) => Math.max(0.1, Number((z - 0.2).toFixed(2))));
                }}
                className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
                title="Zoom out"
              >
                <Minus size={12} />
              </button>
              <span className="w-11 text-center font-mono text-[10.5px] text-zinc-300 tabular-nums">
                {fit ? "Fit" : `${Math.round(zoom * 100)}%`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setFit(false);
                  setZoom((z) => Math.min(8, Number((z + 0.2).toFixed(2))));
                }}
                className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
                title="Zoom in"
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                onClick={() => {
                  setFit(false);
                  setZoom(1);
                }}
                className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] ${
                  !fit && zoom === 1 ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800"
                }`}
                title="Actual size (1:1)"
              >
                1:1
              </button>
              <button
                type="button"
                onClick={() => setFit(true)}
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] ${
                  fit ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800"
                }`}
                title="Fit to view"
              >
                <Maximize2 size={10} /> Fit
              </button>
              <button
                type="button"
                onClick={() => setChecker((c) => !c)}
                className={`rounded p-1 ${
                  checker ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800"
                }`}
                title="Toggle checkerboard background"
              >
                <Grid size={12} />
              </button>
            </>
          )}
        </div>
      </div>

      {showSource && svgSource ? (
        <pre className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[11.5px] leading-relaxed text-zinc-200">
          {svgSource}
        </pre>
      ) : (
        <div
          className={`flex min-h-0 flex-1 items-center justify-center overflow-auto p-6 ${
            checker ? "ho-checkerboard" : "bg-zinc-950"
          }`}
          onWheel={(e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            setFit(false);
            setZoom((z) =>
              Math.min(8, Math.max(0.1, Number((z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2))))
            );
          }}
        >
          <img
            src={dataUrl}
            alt={fileName}
            onLoad={(e) => {
              const img = e.currentTarget;
              setDims({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            style={
              fit
                ? undefined
                : {
                    width: dims ? dims.w * zoom : undefined,
                    height: dims ? dims.h * zoom : undefined,
                    maxWidth: "none",
                    maxHeight: "none",
                  }
            }
            className={`${
              fit ? "max-h-full max-w-full object-contain" : ""
            } rounded-lg border border-zinc-700/80 shadow-xl`}
          />
        </div>
      )}
    </div>
  );
};
