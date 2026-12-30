import React, { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, File as FileIcon, FolderOpen, Loader2 } from "lucide-react";
import { renderAsync } from "docx-preview";
import * as XLSX from "xlsx";
import JSZip from "jszip";

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

interface SlideData {
  index: number;
  texts: string[];
  images: string[];
}

interface Props {
  base64: string;
  fileName: string;
  onOpenExternal: () => void;
  onReveal: () => void;
}

const SHEET_ROW_CAP = 300;

export const OfficeViewer: React.FC<Props> = ({ base64, fileName, onOpenExternal, onReveal }) => {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  const docxRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // XLSX state
  const [sheets, setSheets] = useState<string[]>([]);
  const [activeSheet, setActiveSheet] = useState(0);
  const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
  const [showAllRows, setShowAllRows] = useState(false);

  // PPTX state
  const [slides, setSlides] = useState<SlideData[]>([]);
  const [activeSlide, setActiveSlide] = useState(0);

  const isLegacy = ext === "doc" || ext === "ppt" || ext === "odt" || ext === "odp" || ext === "ods";

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSheets([]);
    setWorkbook(null);
    setSlides([]);
    setActiveSlide(0);
    setActiveSheet(0);
    setShowAllRows(false);

    if (isLegacy) {
      setLoading(false);
      return;
    }

    const buf = base64ToArrayBuffer(base64);

    if (ext === "docx") {
      setTimeout(() => {
        if (cancelled || !docxRef.current) return;
        docxRef.current.innerHTML = "";
        renderAsync(buf, docxRef.current, undefined, {
          className: "ho-docx",
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
        })
          .catch((e) => {
            if (!cancelled) setError(`Failed to render DOCX: ${String(e)}`);
          })
          .finally(() => {
            if (!cancelled) setLoading(false);
          });
      }, 0);
      return () => {
        cancelled = true;
      };
    }

    if (ext === "xlsx" || ext === "xls" || ext === "csv") {
      try {
        const wb = XLSX.read(buf, { type: "array" });
        if (!cancelled) {
          setWorkbook(wb);
          setSheets(wb.SheetNames);
        }
      } catch (e) {
        if (!cancelled) setError(`Failed to parse spreadsheet: ${String(e)}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
      return () => {
        cancelled = true;
      };
    }

    if (ext === "pptx") {
      JSZip.loadAsync(buf)
        .then(async (zip) => {
          const slideFiles = Object.keys(zip.files)
            .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
            .sort((a, b) => {
              const na = parseInt(a.match(/\d+/)?.[0] || "0", 10);
              const nb = parseInt(b.match(/\d+/)?.[0] || "0", 10);
              return na - nb;
            });

          const parsed: SlideData[] = [];
          const parser = new DOMParser();

          for (const path of slideFiles) {
            const idx = parseInt(path.match(/\d+/)?.[0] || "0", 10);
            const xmlText = await zip.files[path].async("text");
            const doc = parser.parseFromString(xmlText, "application/xml");
            const paragraphs = Array.from(doc.getElementsByTagName("a:p"));
            const texts = paragraphs
              .map((p) =>
                Array.from(p.getElementsByTagName("a:t"))
                  .map((t) => t.textContent || "")
                  .join("")
                  .trim()
              )
              .filter(Boolean);

            // Check slide relationships for embedded images
            const relPath = `ppt/slides/_rels/slide${idx}.xml.rels`;
            const images: string[] = [];
            if (zip.files[relPath]) {
              const relXml = await zip.files[relPath].async("text");
              const relDoc = parser.parseFromString(relXml, "application/xml");
              const rels = Array.from(relDoc.getElementsByTagName("Relationship"));
              for (const r of rels) {
                const target = r.getAttribute("Target") || "";
                const type = r.getAttribute("Type") || "";
                if (type.includes("/image") && target) {
                  const mediaPath = `ppt/${target.replace(/^\.\.\//, "")}`;
                  if (zip.files[mediaPath]) {
                    const mExt = (mediaPath.split(".").pop() || "png").toLowerCase();
                    const mime =
                      mExt === "jpg" || mExt === "jpeg"
                        ? "image/jpeg"
                        : mExt === "svg"
                          ? "image/svg+xml"
                          : `image/${mExt}`;
                    const b64 = await zip.files[mediaPath].async("base64");
                    images.push(`data:${mime};base64,${b64}`);
                  }
                }
              }
            }
            parsed.push({ index: idx, texts, images });
          }

          if (!cancelled) setSlides(parsed);
        })
        .catch((e) => {
          if (!cancelled) setError(`Failed to parse PPTX: ${String(e)}`);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    setLoading(false);
    return () => {
      cancelled = true;
    };
  }, [base64, ext, isLegacy]);

  if (isLegacy || error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-zinc-800 bg-zinc-900 text-zinc-300">
          <FileIcon size={24} />
        </div>
        <div className="space-y-1">
          <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
          <div className="max-w-sm text-xs text-zinc-400">
            {error || `${ext.toUpperCase()} document — open in your system app for full fidelity.`}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onOpenExternal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-accent-500"
          >
            <ExternalLink size={12} /> Open in Default App
          </button>
          <button
            type="button"
            onClick={onReveal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            <FolderOpen size={12} /> Reveal in Explorer
          </button>
        </div>
      </div>
    );
  }

  if (ext === "docx") {
    return (
      <div className="relative flex h-full flex-col bg-zinc-950">
        {loading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-zinc-950/90 text-xs text-zinc-400">
            <Loader2 size={14} className="animate-spin text-accent-400" /> Rendering DOCX…
          </div>
        )}
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11px]">
          <span className="text-zinc-400">Word Document · {fileName}</span>
          <button
            type="button"
            onClick={onOpenExternal}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
          >
            <ExternalLink size={11} /> External
          </button>
        </div>
        <div ref={docxRef} className="min-h-0 flex-1 overflow-auto bg-zinc-900/40 p-4" />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-zinc-400">
        <Loader2 size={14} className="animate-spin text-accent-400" /> Parsing {ext.toUpperCase()}…
      </div>
    );
  }

  if ((ext === "xlsx" || ext === "xls" || ext === "csv") && workbook) {
    const sheetName = sheets[activeSheet] || sheets[0];
    const ws = workbook.Sheets[sheetName];
    const rows: unknown[][] = ws ? XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" }) : [];
    const shownRows = showAllRows ? rows : rows.slice(0, SHEET_ROW_CAP);
    const maxCols = shownRows.reduce((m, r) => Math.max(m, r.length), 0);

    return (
      <div className="flex h-full flex-col bg-zinc-950">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11px]">
          <div className="flex items-center gap-1 overflow-x-auto">
            {sheets.map((name, idx) => (
              <button
                key={name}
                type="button"
                onClick={() => {
                  setActiveSheet(idx);
                  setShowAllRows(false);
                }}
                className={`shrink-0 rounded px-2 py-0.5 font-medium ${
                  idx === activeSheet ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800"
                }`}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-zinc-500">
            <span className="font-mono text-[10px]">{rows.length.toLocaleString()} rows</span>
            <button
              type="button"
              onClick={onOpenExternal}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-zinc-300 hover:bg-zinc-800"
            >
              <ExternalLink size={11} /> External
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-max min-w-full border-collapse font-mono text-[11px]">
            <tbody>
              {shownRows.map((row, ri) => (
                <tr key={ri} className={ri === 0 ? "sticky top-0 bg-zinc-900 font-semibold text-zinc-100" : "even:bg-zinc-900/35"}>
                  <td className="select-none border border-zinc-800/80 bg-zinc-900/70 px-2 py-1 text-right text-[10px] text-zinc-500">
                    {ri + 1}
                  </td>
                  {Array.from({ length: maxCols }).map((_, ci) => (
                    <td
                      key={ci}
                      className="max-w-[260px] truncate border border-zinc-800/60 px-2.5 py-1 text-zinc-200"
                      title={String(row[ci] ?? "")}
                    >
                      {String(row[ci] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!showAllRows && rows.length > SHEET_ROW_CAP && (
            <div className="flex items-center justify-between border-t border-zinc-800 bg-zinc-900/70 px-3 py-2 text-[11px] text-zinc-400">
              <span>Showing first {SHEET_ROW_CAP} of {rows.length.toLocaleString()} rows</span>
              <button
                type="button"
                onClick={() => setShowAllRows(true)}
                className="rounded bg-zinc-800 px-2.5 py-1 font-medium text-zinc-200 hover:bg-zinc-700"
              >
                Show all rows
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (ext === "pptx") {
    const slide = slides[activeSlide];
    return (
      <div className="flex h-full flex-col bg-zinc-950">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={activeSlide <= 0}
              onClick={() => setActiveSlide((s) => Math.max(0, s - 1))}
              className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="font-mono text-zinc-300 tabular-nums">
              Slide {slides.length ? activeSlide + 1 : 0} / {slides.length}
            </span>
            <button
              type="button"
              disabled={activeSlide >= slides.length - 1}
              onClick={() => setActiveSlide((s) => Math.min(slides.length - 1, s + 1))}
              className="rounded p-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-30"
            >
              <ChevronRight size={13} />
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenExternal}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
          >
            <ExternalLink size={11} /> External
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {slide ? (
            <div className="mx-auto max-w-2xl space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-xl">
              <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                Slide {slide.index}
              </div>
              {slide.texts.length > 0 ? (
                <div className="space-y-2 text-zinc-100">
                  {slide.texts.map((t, i) => (
                    <div key={i} className={i === 0 ? "text-lg font-semibold" : "text-sm leading-relaxed text-zinc-300"}>
                      {t}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-zinc-500">No text content on this slide.</div>
              )}
              {slide.images.length > 0 && (
                <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                  {slide.images.map((src, i) => (
                    <img
                      key={i}
                      src={src}
                      alt={`Slide ${slide.index} visual ${i + 1}`}
                      className="max-h-64 w-full rounded-lg border border-zinc-700/80 object-contain"
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="text-center text-xs text-zinc-500">No slides found in this presentation.</div>
          )}
        </div>
      </div>
    );
  }

  return null;
};
