import { invoke } from "@tauri-apps/api/core";
import type { ContextChip, ContextSnippetResult } from "../types";

export const AUTO_VARIABLES = new Set([
  "clipboard",
  "date",
  "time",
  "branch",
  "workspace",
  "diff",
]);

export function extractTemplateVariables(text: string): {
  autoVars: string[];
  customVars: string[];
} {
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  const seen = new Set<string>();
  const autoVars: string[] = [];
  const customVars: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[1];
    const lower = raw.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (AUTO_VARIABLES.has(lower)) {
      autoVars.push(lower);
    } else {
      customVars.push(raw);
    }
  }
  return { autoVars, customVars };
}

export async function evaluatePromptTemplate(
  text: string,
  customValues: Record<string, string>,
  runtime: { cwd: string; branch?: string }
): Promise<string> {
  let out = text;

  if (/\{clipboard\}/i.test(out)) {
    let clip = "";
    try {
      clip = await navigator.clipboard.readText();
    } catch {
      clip = "";
    }
    out = out.replace(/\{clipboard\}/gi, clip);
  }

  if (/\{date\}/i.test(out)) {
    const today = new Date().toISOString().split("T")[0];
    out = out.replace(/\{date\}/gi, today);
  }

  if (/\{time\}/i.test(out)) {
    const t = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    out = out.replace(/\{time\}/gi, t);
  }

  if (/\{branch\}/i.test(out)) {
    out = out.replace(/\{branch\}/gi, runtime.branch || "HEAD");
  }

  if (/\{workspace\}/i.test(out)) {
    const ws = runtime.cwd.split(/[\\/]/).filter(Boolean).pop() || runtime.cwd;
    out = out.replace(/\{workspace\}/gi, ws);
  }

  if (/\{diff\}/i.test(out)) {
    try {
      const res = await invoke<ContextSnippetResult>("get_git_context_snippet", {
        cwd: runtime.cwd,
        kind: "diff",
      });
      out = out.replace(/\{diff\}/gi, res.content);
    } catch {
      out = out.replace(/\{diff\}/gi, "(Unable to read git diff)");
    }
  }

  for (const [k, v] of Object.entries(customValues)) {
    const reg = new RegExp(`\\{${k}\\}`, "g");
    out = out.replace(reg, v);
  }

  return out;
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTokensCompact(tokens: number): string {
  if (tokens <= 0) return "";
  if (tokens < 1000) return `~${tokens} tok`;
  return `~${(tokens / 1000).toFixed(1)}k tok`;
}

export function serializeContextBlocks(chips: ContextChip[]): string {
  if (!chips || chips.length === 0) return "";
  const sections = chips.map((c) => {
    const src = c.source ? ` (${c.source})` : "";
    return `<context type="${c.kind}" label="${c.label.replace(/"/g, "'")}"${src}>\n${c.content}\n</context>`;
  });
  return `${sections.join("\n\n")}\n\n`;
}

export function estimateFileTokens(bytes: number): number {
  return Math.floor((bytes + 3) / 4);
}
