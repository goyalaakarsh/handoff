export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.top = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Read the system clipboard for a paste, mirroring {@link copyText}: the
 * async Clipboard API first, then a hidden-textarea `execCommand` fallback for
 * contexts where `navigator.clipboard` is unavailable or permission-denied.
 */
export async function readText(): Promise<string> {
  try {
    const t = await navigator.clipboard.readText();
    if (t) return t;
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const ta = document.createElement("textarea");
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("paste");
    const value = ta.value;
    document.body.removeChild(ta);
    return value;
  } catch {
    return "";
  }
}
