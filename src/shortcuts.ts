export interface ShortcutDef {
  label: string;
  keys: string;
}

export function getShortcuts(sendKey: "enter" | "ctrl+enter" = "enter"): ShortcutDef[] {
  return [
    { label: "Command palette", keys: "Ctrl + K" },
    { label: "Quick files / Explorer", keys: "Ctrl + P" },
    { label: "Find in conversation", keys: "Ctrl + F" },
    { label: "Rename active chat", keys: "F2" },
    { label: "Previous / next prompt in composer", keys: "↑ / ↓" },
    { label: "Jump prev / next prompt", keys: "Alt + ↑ / ↓" },
    { label: "Settings", keys: "Ctrl + ," },
    { label: "Keyboard shortcuts", keys: "Ctrl + /" },
    { label: "New session", keys: "Ctrl + Shift + N" },
    { label: "Close active tab", keys: "Ctrl + W" },
    { label: "Next / previous tab", keys: "Ctrl + Tab" },
    { label: "Restore closed session", keys: "Ctrl + Shift + T" },
    { label: "Switch open tab 1–9", keys: "Ctrl + 1–9" },
    { label: "Toggle sidebar", keys: "Ctrl + Shift + B" },
    { label: "Toggle right panel", keys: "Ctrl + Shift + E" },
    { label: "Open Browser (Web tab)", keys: "Ctrl + Alt + B" },
    { label: "Review changed files", keys: "Ctrl + Alt + R" },
    { label: "Open Terminal in workspace", keys: "Ctrl + Alt + T" },
    { label: "Isolate in new Git worktree", keys: "Ctrl + Alt + W" },
    { label: "Send prompt", keys: sendKey === "enter" ? "Enter" : "Ctrl + Enter" },
    { label: "Paste image / file", keys: "Ctrl + V" },
    { label: "Toggle integrated terminal", keys: "Ctrl + `" },
    { label: "New / close terminal tab", keys: "Ctrl + Shift + T / W" },
    { label: "Find in terminal", keys: "Ctrl + Shift + F" },
    { label: "Next / prev terminal tab", keys: "Ctrl + PgDn / PgUp" },
    { label: "Save in inline editor", keys: "Ctrl + S" },
    { label: "Zoom in / out / reset", keys: "Ctrl + = / - / 0" },
    { label: "Close overlay / modal", keys: "Esc" },
  ];
}
