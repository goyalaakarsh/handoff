import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Loader2, Maximize2, Minus, Plus } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";

// Offline-bundled worker matching Folio.exe pattern
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Props {
  base64: string;
  fileName: string;
  onOpenExternal: () => void;
}

export const PdfViewer: React.FC<Props> = ({ base64, fileName, onOpenExternal }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [scale, setScale] = useState(1.2);
  const [fitWidth, setFitWidth] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPageNum(1);

    let task: pdfjsLib.PDFDocumentLoadingTask | null = null;
    try {
      const data = base64ToBytes(base64);
      task = pdfjsLib.getDocument({ data });
      task.promise
        .then((doc) => {
          if (cancelled) return;
          setPdfDoc(doc);
          setNumPages(doc.numPages);
        })
        .catch((e) => {
          if (!cancelled) setError(`Failed to parse PDF: ${String(e)}`);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } catch (e) {
      setError(`Invalid PDF data: ${String(e)}`);
      setLoading(false);
    }

    return () => {
      cancelled = true;
      try {
        task?.destroy();
      } catch {
        /* ignore */
      }
    };
  }, [base64]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    pdfDoc.getPage(pageNum).then((page) => {
      if (cancelled || !canvasRef.current) return;
      const baseVp = page.getViewport({ scale: 1 });
      const availW = Math.max(240, (containerRef.current?.clientWidth ?? 700) - 40);
      const effectiveScale = fitWidth ? availW / baseVp.width : scale;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const vp = page.getViewport({ scale: effectiveScale * dpr });

      const canvas = canvasRef.current;
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      canvas.style.width = `${Math.floor(vp.width / dpr)}px`;
      canvas.style.height = `${Math.floor(vp.height / dpr)}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      renderTask = page.render({ canvasContext: ctx, viewport: vp, canvas });
      renderTask.promise.catch(() => {});
    });

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        /* ignore */
      }
    };
  }, [pdfDoc, pageNum, scale, fitWidth]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 size={14} className="animate-spin text-accent-400" /> Rendering PDF…
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="max-w-sm rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
        <button
          type="button"
          onClick={onOpenExternal}
          className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-500"
        >
          <ExternalLink size={12} /> Open in Default App
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-zinc-950">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => setPageNum((p) => Math.max(1, p - 1))}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            title="Previous page"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="font-mono text-zinc-300 tabular-nums">
            <input
              type="number"
              min={1}
              max={numPages || 1}
              value={pageNum}
              onChange={(e) => {
                const v = parseInt(e.target.value, 10);
                if (Number.isFinite(v)) setPageNum(Math.min(numPages, Math.max(1, v)));
              }}
              className="w-10 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-center text-[11px] text-zinc-100"
            />{" "}
            / {numPages}
          </span>
          <button
            type="button"
            disabled={pageNum >= numPages}
            onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            title="Next page"
          >
            <ChevronRight size={13} />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setScale((s) => Math.max(0.4, Number((s - 0.15).toFixed(2))));
            }}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
            title="Zoom out"
          >
            <Minus size={12} />
          </button>
          <span className="w-11 text-center font-mono text-[10.5px] text-zinc-300 tabular-nums">
            {fitWidth ? "Fit" : `${Math.round(scale * 100)}%`}
          </span>
          <button
            type="button"
            onClick={() => {
              setFitWidth(false);
              setScale((s) => Math.min(3.0, Number((s + 0.15).toFixed(2))));
            }}
            className="rounded p-1 text-zinc-300 hover:bg-zinc-800"
            title="Zoom in"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            onClick={() => setFitWidth((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] ${
              fitWidth ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
            }`}
            title="Toggle fit width"
          >
            <Maximize2 size={10} /> Fit
          </button>
          <button
            type="button"
            onClick={onOpenExternal}
            className="ml-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
            title={`Open ${fileName} externally`}
          >
            <ExternalLink size={11} /> External
          </button>
        </div>
      </div>

      <div ref={containerRef} className="flex min-h-0 flex-1 justify-center overflow-auto p-5">
        <canvas
          ref={canvasRef}
          className="rounded border border-zinc-800 bg-white shadow-2xl"
        />
      </div>
    </div>
  );
};
