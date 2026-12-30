import React, { useEffect, useState } from "react";

interface Props {
  kind: "audio" | "video";
  base64: string;
  mime: string;
  fileName: string;
}

export const MediaViewer: React.FC<Props> = ({ kind, base64, mime, fileName }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [base64, mime]);

  if (!blobUrl) return null;

  if (kind === "audio") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-zinc-950 p-6">
        <div className="text-sm font-semibold text-zinc-100">{fileName}</div>
        <audio controls src={blobUrl} className="w-full max-w-md" />
      </div>
    );
  }

  return (
    <div className="flex h-full items-center justify-center bg-black/50 p-4">
      <video controls src={blobUrl} className="max-h-full max-w-full rounded-lg border border-zinc-800" />
    </div>
  );
};
