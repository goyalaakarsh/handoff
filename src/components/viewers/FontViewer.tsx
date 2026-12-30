import React, { useEffect, useState } from "react";

interface Props {
  dataUrl: string;
  fileName: string;
}

const GLYPH_CHARS = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."0123456789",
  ..."!@#$%^&*()_+-=[]{}|;:'\",.<>?/`~\\",
];

export const FontViewer: React.FC<Props> = ({ dataUrl, fileName }) => {
  const ext = (fileName.split(".").pop() || "").toUpperCase();
  const [fontFamily, setFontFamily] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState("The quick brown fox jumps over the lazy dog 0123456789");
  const [weight, setWeight] = useState(400);
  const [showGlyphs, setShowGlyphs] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let addedFace: FontFace | null = null;
    setError(null);
    setFontFamily(null);

    const fam = `ho-font-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const face = new FontFace(fam, `url(${dataUrl})`);
    face
      .load()
      .then((loaded) => {
        if (cancelled) return;
        document.fonts.add(loaded);
        addedFace = loaded;
        setFontFamily(fam);
      })
      .catch((e) => {
        if (!cancelled) setError(`Failed to parse font: ${String(e)}`);
      });

    return () => {
      cancelled = true;
      if (addedFace) {
        document.fonts.delete(addedFace);
      }
    };
  }, [dataUrl]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full space-y-4 overflow-y-auto bg-zinc-950 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
          <div className="text-[11px] text-zinc-500">Live font specimen · {ext}</div>
        </div>
        <div className="flex items-center gap-2 text-[11px]">
          <label className="flex items-center gap-1.5 text-zinc-400">
            <span>Weight</span>
            <input
              type="range"
              min={100}
              max={900}
              step={50}
              value={weight}
              onChange={(e) => setWeight(Number(e.target.value))}
              className="w-24 accent-accent-500"
            />
            <span className="w-8 font-mono text-zinc-200 tabular-nums">{weight}</span>
          </label>
          <button
            type="button"
            onClick={() => setShowGlyphs((v) => !v)}
            className={`rounded-md border px-2 py-1 font-medium transition ${
              showGlyphs
                ? "border-accent-500/50 bg-accent-500/15 text-accent-300"
                : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
            }`}
          >
            {showGlyphs ? "Specimen" : "Glyph Grid"}
          </button>
        </div>
      </div>

      {!showGlyphs ? (
        <>
          <input
            value={sample}
            onChange={(e) => setSample(e.target.value)}
            placeholder="Type custom preview text…"
            className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 focus:border-zinc-500"
          />
          <div
            style={{
              fontFamily: fontFamily ? `"${fontFamily}", sans-serif` : "inherit",
              fontWeight: weight,
            }}
            className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5 text-zinc-100"
          >
            {[42, 30, 22, 16, 13].map((sz) => (
              <div
                key={sz}
                className="space-y-1 border-b border-zinc-800/70 pb-3 last:border-b-0 last:pb-0"
              >
                <div className="font-mono text-[10px] text-zinc-500">{sz}px</div>
                <div style={{ fontSize: sz, lineHeight: 1.25 }} className="break-words">
                  {sample || "Aa Bb Cc Dd Ee Ff Gg"}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <div
          style={{
            fontFamily: fontFamily ? `"${fontFamily}", sans-serif` : "inherit",
            fontWeight: weight,
          }}
          className="grid grid-cols-[repeat(auto-fill,minmax(46px,1fr))] gap-1.5"
        >
          {GLYPH_CHARS.map((ch, i) => (
            <div
              key={`${ch}-${i}`}
              title={`U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`}
              className="flex h-12 flex-col items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900/60 text-lg text-zinc-100 hover:border-zinc-600"
            >
              <span>{ch}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
