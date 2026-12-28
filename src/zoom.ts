const ZOOM_KEY = "ho_zoom_v1";
let currentZoom = (() => {
  try {
    const n = parseFloat(localStorage.getItem(ZOOM_KEY) || "1");
    return Number.isFinite(n) ? Math.min(2, Math.max(0.6, n)) : 1;
  } catch {
    return 1;
  }
})();

export function getCurrentZoom(): number {
  return currentZoom;
}

export function applyZoom(z: number) {
  const next = Math.round(Math.min(2, Math.max(0.6, z)) * 100) / 100;
  currentZoom = next;
  document.documentElement.style.zoom = String(next);
  try {
    localStorage.setItem(ZOOM_KEY, String(next));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent("handoff-zoom-change", { detail: next }));
}

export function resetZoom() {
  applyZoom(1);
}

applyZoom(currentZoom);

window.addEventListener("keydown", (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.key === "=" || e.key === "+") {
    e.preventDefault();
    applyZoom(currentZoom + 0.1);
  } else if (e.key === "-" || e.key === "_") {
    e.preventDefault();
    applyZoom(currentZoom - 0.1);
  } else if (e.key === "0") {
    e.preventDefault();
    applyZoom(1);
  }
});
