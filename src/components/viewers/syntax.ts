import type { Extension } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { go } from "@codemirror/lang-go";
import { cpp } from "@codemirror/lang-cpp";
import { java } from "@codemirror/lang-java";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { highlightTree, tags as t } from "@lezer/highlight";

export const HANDOFF_HIGHLIGHT_STYLE = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], color: "#7dd3fc", fontWeight: "500" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#86efac" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], color: "#fcd34d" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#71717a", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.labelName], color: "#c4b5fd" },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], color: "#fdba74" },
  { tag: [t.propertyName, t.attributeName], color: "#93c5fd" },
  { tag: [t.tagName], color: "#fca5a5" },
  { tag: [t.heading], color: "#f2f2f5", fontWeight: "600" },
  { tag: [t.url, t.link], color: "#67e8f9", textDecoration: "underline" },
  { tag: [t.meta, t.annotation], color: "#f9a8d4" },
  { tag: [t.operator, t.punctuation], color: "#a3a3ad" },
  { tag: [t.invalid], color: "#fb7185" },
]);

export const HANDOFF_SYNTAX_EXT: Extension = syntaxHighlighting(HANDOFF_HIGHLIGHT_STYLE);

export function langFromPath(filePath: string): string {
  const name = (filePath.split(/[\\/]/).pop() || "").toLowerCase();
  if (name === "dockerfile" || name.endsWith(".dockerfile")) return "dockerfile";
  if (name.startsWith(".env")) return "env";
  if (name === "makefile") return "makefile";
  const ext = (name.split(".").pop() || "").toLowerCase();
  const map: Record<string, string> = {
    ts: "ts", tsx: "tsx", mts: "ts", cts: "ts",
    js: "js", jsx: "jsx", mjs: "js", cjs: "js",
    rs: "rust", py: "python", pyw: "python", go: "go",
    java: "java", kt: "java", kts: "java",
    c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "cpp",
    json: "json", jsonc: "json",
    toml: "yaml", yaml: "yaml", yml: "yaml",
    xml: "xml", svg: "xml", xaml: "xml", csproj: "xml",
    html: "html", htm: "html",
    css: "css", scss: "css", sass: "css", less: "css",
    sql: "sql",
    md: "markdown", mdx: "markdown", markdown: "markdown",
    sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", bat: "bat", cmd: "bat",
    ini: "env", cfg: "env", conf: "env", env: "env",
    diff: "diff", patch: "diff",
    txt: "text", log: "text",
  };
  return map[ext] || ext || "text";
}

export function getLanguageSupport(lang: string) {
  const l = lang.toLowerCase();
  if (l === "ts" || l === "typescript") return javascript({ typescript: true });
  if (l === "tsx") return javascript({ typescript: true, jsx: true });
  if (l === "js" || l === "javascript" || l === "mjs" || l === "cjs") return javascript();
  if (l === "jsx") return javascript({ jsx: true });
  if (l === "rust" || l === "rs") return rust();
  if (l === "python" || l === "py") return python();
  if (l === "json" || l === "jsonc") return json();
  if (l === "html" || l === "htm") return html();
  if (l === "css" || l === "scss" || l === "sass" || l === "less") return css();
  if (l === "markdown" || l === "md" || l === "mdx") return markdown();
  if (l === "sql") return sql();
  if (l === "xml" || l === "svg") return xml();
  if (l === "yaml" || l === "yml" || l === "toml") return yaml();
  if (l === "go") return go();
  if (l === "c" || l === "cpp" || l === "cc" || l === "cxx" || l === "h" || l === "hpp" || l === "cs") return cpp();
  if (l === "java" || l === "kt" || l === "kts") return java();
  return null;
}

export interface HighlightSpan {
  text: string;
  color?: string;
  italic?: boolean;
  bold?: boolean;
}

const TOKEN_STYLE_MAP: Record<string, { color?: string; italic?: boolean; bold?: boolean }> = {
  "tok-keyword": { color: "#7dd3fc", bold: true },
  "tok-string": { color: "#86efac" },
  "tok-string2": { color: "#86efac" },
  "tok-number": { color: "#fcd34d" },
  "tok-bool": { color: "#fcd34d" },
  "tok-atom": { color: "#fcd34d" },
  "tok-comment": { color: "#71717a", italic: true },
  "tok-typeName": { color: "#fdba74" },
  "tok-className": { color: "#fdba74" },
  "tok-propertyName": { color: "#93c5fd" },
  "tok-variableName2": { color: "#c4b5fd" },
  "tok-tagName": { color: "#fca5a5" },
  "tok-meta": { color: "#f9a8d4" },
  "tok-operator": { color: "#a3a3ad" },
  "tok-punctuation": { color: "#a3a3ad" },
};

const TAG_CLASS_STYLE = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], class: "tok-keyword" },
  { tag: [t.string, t.special(t.string), t.regexp], class: "tok-string" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom], class: "tok-number" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: "tok-comment" },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], class: "tok-typeName" },
  { tag: [t.propertyName, t.attributeName], class: "tok-propertyName" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: "tok-variableName2" },
  { tag: [t.tagName], class: "tok-tagName" },
  { tag: [t.meta, t.annotation], class: "tok-meta" },
  { tag: [t.operator, t.punctuation], class: "tok-operator" },
]);

/** Highlight a single line using Lezer parser when available, or clean regex fallback. */
export function highlightCodeLineTokens(line: string, lang: string): HighlightSpan[] {
  if (!line) return [];
  const support = getLanguageSupport(lang);
  if (support) {
    try {
      const tree = support.language.parser.parse(line);
      const out: HighlightSpan[] = [];
      let pos = 0;
      highlightTree(tree, TAG_CLASS_STYLE, (from, to, classes) => {
        if (from > pos) out.push({ text: line.slice(pos, from) });
        const st = TOKEN_STYLE_MAP[classes] || {};
        out.push({ text: line.slice(from, to), ...st });
        pos = to;
      });
      if (pos < line.length) out.push({ text: line.slice(pos) });
      return out;
    } catch {
      /* fallback below */
    }
  }
  // Fallback for bash/powershell/env/diff/unknown
  const re =
    /(#.*$|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b(?:export|if|then|else|elif|fi|for|do|done|while|case|esac|return|function|echo|set|true|false)\b)/g;
  const out: HighlightSpan[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) out.push({ text: line.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("#") || tok.startsWith("//")) {
      out.push({ text: tok, color: "#71717a", italic: true });
    } else if (tok.startsWith('"') || tok.startsWith("'")) {
      out.push({ text: tok, color: "#86efac" });
    } else if (/^\d/.test(tok)) {
      out.push({ text: tok, color: "#fcd34d" });
    } else {
      out.push({ text: tok, color: "#7dd3fc", bold: true });
    }
    last = re.lastIndex;
  }
  if (last < line.length) out.push({ text: line.slice(last) });
  return out;
}

/** Compute full-file highlighted line spans via Lezer (handles multi-line strings & comments!). */
export function highlightCodeMultilineTokens(code: string, lang: string): HighlightSpan[][] {
  const lines = code.split("\n");
  const support = getLanguageSupport(lang);
  if (!support) {
    return lines.map((ln) => highlightCodeLineTokens(ln, lang));
  }
  try {
    const tree = support.language.parser.parse(code);
    const result: HighlightSpan[][] = lines.map(() => []);
    // Build line start offsets
    const lineStarts: number[] = [0];
    for (let i = 0; i < code.length; i++) {
      if (code.charCodeAt(i) === 10) lineStarts.push(i + 1);
    }

    const pushRange = (from: number, to: number, st?: { color?: string; italic?: boolean; bold?: boolean }) => {
      if (from >= to) return;
      // Binary search start line
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= from) lo = mid;
        else hi = mid - 1;
      }
      let li = lo;
      let cur = from;
      while (cur < to && li < lines.length) {
        const lineEnd = li + 1 < lineStarts.length ? lineStarts[li + 1] - 1 : code.length;
        const segEnd = Math.min(to, lineEnd);
        if (segEnd > cur) {
          result[li].push({ text: code.slice(cur, segEnd), ...st });
        }
        cur = Math.max(segEnd, lineEnd + 1);
        li++;
      }
    };

    let pos = 0;
    highlightTree(tree, TAG_CLASS_STYLE, (from, to, classes) => {
      if (from > pos) pushRange(pos, from);
      pushRange(from, to, TOKEN_STYLE_MAP[classes]);
      pos = to;
    });
    if (pos < code.length) pushRange(pos, code.length);
    return result;
  } catch {
    return lines.map((ln) => highlightCodeLineTokens(ln, lang));
  }
}
