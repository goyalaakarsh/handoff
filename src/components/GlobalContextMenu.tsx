import React, { useEffect, useRef, useState } from "react";
import { Clipboard, Copy, Image as ImageIcon, Scissors, CheckSquare, Plus, Search, Settings, RotateCw } from "lucide-react";
import { copyText } from "../clipboard";
import { getCurrentZoom } from "../zoom";

interface MenuState {
  x: number;
  y: number;
  isEditable: boolean;
  hasSelection: boolean;
  selectedText: string;
  imageSrc: string | null;
  targetEl: HTMLElement | null;
}

interface Props {
  onNewSession: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
}

export const GlobalContextMenu: React.FC<Props> = ({
  onNewSession,
  onOpenPalette,
  onOpenSettings,
}) => {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      // Respect component-specific custom menus that already called preventDefault()
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      // Leave xterm terminal alone so its own handling works cleanly
      if (target?.closest(".xterm")) return;

      e.preventDefault();
      const z = getCurrentZoom() || 1;
      const vw = window.innerWidth / z;
      const vh = window.innerHeight / z;
      const menuW = 192;
      const menuH = 190;
      const x = Math.min(Math.max(8, e.clientX / z), vw - menuW - 8);
      const y = e.clientY / z + menuH > vh - 8 ? Math.max(8, e.clientY / z - menuH) : e.clientY / z;

      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        Boolean(target?.isContentEditable);
      const sel = window.getSelection()?.toString() || "";
      const inputSel =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
          ? target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0)
          : "";
      const selectedText = inputSel || sel;
      const imgEl =
        target instanceof HTMLImageElement
          ? target
          : (target?.closest("img") as HTMLImageElement | null);
      const imageSrc = imgEl?.currentSrc || imgEl?.src || null;

      setMenu({
        x,
        y,
        isEditable,
        hasSelection: selectedText.length > 0,
        selectedText,
        imageSrc,
        targetEl: target,
      });
    };

    const close = () => setMenu(null);
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };

    window.addEventListener("contextmenu", onCtx);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
    };
  }, []);

  if (!menu) return null;

  const doPaste = async () => {
    const el = menu.targetEl;
    setMenu(null);
    try {
      const txt = await navigator.clipboard.readText();
      if (!txt) return;
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.focus();
        const start = el.selectionStart ?? el.value.length;
        const end = el.selectionEnd ?? el.value.length;
        const proto =
          el instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        const next = el.value.slice(0, start) + txt + el.value.slice(end);
        if (setter) setter.call(el, next);
        else el.value = next;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.setSelectionRange(start + txt.length, start + txt.length);
        window.dispatchEvent(new CustomEvent("handoff-clipboard-paste", { detail: txt }));
      }
    } catch {
      /* ignore */
    }
  };

  const doCut = () => {
    const el = menu.targetEl;
    const text = menu.selectedText;
    setMenu(null);
    if (!text) return;
    copyText(text);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      const proto =
        el instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const next = el.value.slice(0, start) + el.value.slice(end);
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.setSelectionRange(start, start);
    }
  };

  const doSelectAll = () => {
    const el = menu.targetEl;
    setMenu(null);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      el.select();
    } else {
      const range = document.createRange();
      range.selectNodeContents(document.body);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  };

  const doCopyImage = async () => {
    const src = menu.imageSrc;
    setMenu(null);
    if (!src) return;
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Image load failed"));
        img.src = src;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (blob && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        return;
      }
      copyText(src);
    } catch {
      copyText(src);
    }
  };

  return (
    <div
      ref={menuRef}
      style={{ left: menu.x, top: menu.y }}
      className="fixed z-[140] w-48 rounded-xl border border-zinc-700/90 bg-zinc-900 p-1 text-[11.5px] shadow-2xl"
    >
      {menu.isEditable ? (
        <>
          <button
            type="button"
            disabled={!menu.hasSelection}
            onClick={doCut}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
          >
            <Scissors size={12} className="text-zinc-400" /> Cut
          </button>
          <button
            type="button"
            disabled={!menu.hasSelection}
            onClick={() => {
              const t = menu.selectedText;
              setMenu(null);
              copyText(t);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
          >
            <Copy size={12} className="text-zinc-400" /> Copy
          </button>
          <button
            type="button"
            onClick={doPaste}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Clipboard size={12} className="text-zinc-400" /> Paste
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            onClick={doSelectAll}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <CheckSquare size={12} className="text-zinc-400" /> Select All
          </button>
        </>
      ) : (
        <>
          {menu.imageSrc && (
            <>
              <button
                type="button"
                onClick={doCopyImage}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
              >
                <ImageIcon size={12} className="text-zinc-400" /> Copy Image
              </button>
              <div className="my-1 border-t border-zinc-800" />
            </>
          )}
          {menu.hasSelection && (
            <>
              <button
                type="button"
                onClick={() => {
                  const t = menu.selectedText;
                  setMenu(null);
                  copyText(t);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
              >
                <Copy size={12} className="text-zinc-400" /> Copy
              </button>
              <div className="my-1 border-t border-zinc-800" />
            </>
          )}
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              onNewSession();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Plus size={12} className="text-zinc-400" /> New Session
          </button>
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              onOpenPalette();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Search size={12} className="text-zinc-400" /> Command Palette
          </button>
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              onOpenSettings();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-200 hover:bg-zinc-800"
          >
            <Settings size={12} className="text-zinc-400" /> Settings
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              window.location.reload();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <RotateCw size={12} /> Reload Window
          </button>
        </>
      )}
    </div>
  );
};
