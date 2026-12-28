import React, { useEffect, useRef, useState } from "react";
import { getCurrentZoom } from "../zoom";

interface TipState {
  text: string;
  x: number;
  y: number;
  placement: "top" | "bottom";
}

function neutralize(root: ParentNode) {
  if (root instanceof HTMLElement && root.hasAttribute("title")) {
    const val = root.getAttribute("title");
    if (val) root.setAttribute("data-ho-title", val);
    root.removeAttribute("title");
  }
  root.querySelectorAll?.("[title]").forEach((n) => {
    if (n instanceof HTMLElement) {
      const val = n.getAttribute("title");
      if (val) n.setAttribute("data-ho-title", val);
      n.removeAttribute("title");
    }
  });
}

export const TooltipHost: React.FC = () => {
  const [tip, setTip] = useState<TipState | null>(null);
  const timerRef = useRef<number | null>(null);
  const activeRef = useRef<HTMLElement | null>(null);
  const elRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    neutralize(document.body);
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        if (m.type === "attributes" && m.target instanceof HTMLElement) neutralize(m.target);
        else if (m.type === "childList") {
          m.addedNodes.forEach((n) => {
            if (n instanceof HTMLElement) neutralize(n);
          });
        }
      }
    });
    mo.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["title"],
    });

    const hide = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      activeRef.current = null;
      setTip(null);
    };

    const find = (t: EventTarget | null): HTMLElement | null => {
      let node = t instanceof HTMLElement ? t : null;
      while (node && node !== document.body) {
        if (node.hasAttribute("data-ho-title")) return node;
        node = node.parentElement;
      }
      return null;
    };

    const onOver = (e: MouseEvent) => {
      const el = find(e.target);
      if (!el) {
        if (activeRef.current) hide();
        return;
      }
      if (el === activeRef.current) return;
      hide();
      activeRef.current = el;
      timerRef.current = window.setTimeout(() => {
        if (activeRef.current !== el || !el.isConnected) return;
        const text = (el.getAttribute("data-ho-title") || "").trim();
        if (!text) return;
        const z = getCurrentZoom() || 1;
        const r = el.getBoundingClientRect();
        const rTop = r.top / z;
        const rBot = r.bottom / z;
        const vw = window.innerWidth / z;
        const vh = window.innerHeight / z;
        const placement = rTop < 56 ? "bottom" : "top";
        setTip({
          text,
          x: Math.min(Math.max((r.left + r.width / 2) / z, 16), vw - 16),
          y: placement === "bottom" ? Math.min(rBot + 8, vh - 12) : Math.max(rTop - 8, 12),
          placement,
        });
      }, 220);
    };

    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", hide, true);
    return () => {
      mo.disconnect();
      hide();
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", hide, true);
    };
  }, []);

  if (!tip) return null;

  return (
    <div
      ref={elRef}
      role="tooltip"
      style={{
        left: tip.x,
        top: tip.y,
        transform: tip.placement === "bottom" ? "translate(-50%, 0)" : "translate(-50%, -100%)",
      }}
      className="pointer-events-none fixed z-[100] max-w-[300px] whitespace-pre-wrap rounded-md border border-zinc-700 bg-zinc-900/95 px-2.5 py-1.5 text-[11px] font-medium text-zinc-100 shadow-xl"
    >
      {tip.text}
    </div>
  );
};
