import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentZoom } from "../zoom";

interface TipState {
  text: string;
  anchorLeft: number;
  anchorTop: number;
  anchorRight: number;
  anchorBottom: number;
  placement: "top" | "bottom";
}

function neutralize(root: ParentNode) {
  const apply = (el: HTMLElement) => {
    const val = el.getAttribute("title");
    if (val) {
      el.setAttribute("data-ho-title", val);
      if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) {
        el.setAttribute("aria-label", val);
      }
    }
    el.removeAttribute("title");
  };
  if (root instanceof HTMLElement && root.hasAttribute("title")) {
    apply(root);
  }
  root.querySelectorAll?.("[title]").forEach((n) => {
    if (n instanceof HTMLElement) apply(n);
  });
}

export const TooltipHost: React.FC = () => {
  const [tip, setTip] = useState<TipState | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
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
      setPos(null);
    };

    const find = (t: EventTarget | null): HTMLElement | null => {
      let node = t instanceof HTMLElement ? t : null;
      while (node && node !== document.body) {
        if (node.hasAttribute("data-ho-title")) return node;
        node = node.parentElement;
      }
      return null;
    };

    const showFor = (el: HTMLElement | null) => {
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
        const top = r.top / z;
        const placement: "top" | "bottom" = top < 60 ? "bottom" : "top";
        setTip({
          text,
          anchorLeft: r.left / z,
          anchorTop: top,
          anchorRight: r.right / z,
          anchorBottom: r.bottom / z,
          placement,
        });
      }, 360);
    };

    const onOver = (e: MouseEvent) => showFor(find(e.target));
    const onOut = (e: MouseEvent) => {
      if (e.relatedTarget === null) hide();
    };

    document.addEventListener("mouseover", onOver, true);
    document.addEventListener("mouseout", onOut, true);
    document.addEventListener("mousedown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      mo.disconnect();
      hide();
      document.removeEventListener("mouseover", onOver, true);
      document.removeEventListener("mouseout", onOut, true);
      document.removeEventListener("mousedown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip || !elRef.current) return;
    const z = getCurrentZoom() || 1;
    const vw = window.innerWidth / z;
    const vh = window.innerHeight / z;
    const tw = elRef.current.offsetWidth || 120;
    const th = elRef.current.offsetHeight || 28;
    const margin = 8;
    const cx = (tip.anchorLeft + tip.anchorRight) / 2;
    const left = Math.min(Math.max(cx - tw / 2, margin), Math.max(margin, vw - tw - margin));
    let top =
      tip.placement === "bottom"
        ? tip.anchorBottom + 6
        : tip.anchorTop - th - 6;
    if (top < margin) top = tip.anchorBottom + 6;
    if (top + th > vh - margin) top = Math.max(margin, tip.anchorTop - th - 6);
    setPos({ left, top });
  }, [tip]);

  if (!tip) return null;

  return (
    <div
      ref={elRef}
      role="tooltip"
      style={{
        left: pos ? pos.left : -9999,
        top: pos ? pos.top : -9999,
        visibility: pos ? "visible" : "hidden",
      }}
      className="pointer-events-none fixed z-[100] max-w-[230px] break-words rounded-lg border border-zinc-700/90 bg-zinc-900 px-2.5 py-1.5 text-[10.5px] font-medium leading-snug text-zinc-100 shadow-lg"
    >
      {tip.text}
    </div>
  );
};
