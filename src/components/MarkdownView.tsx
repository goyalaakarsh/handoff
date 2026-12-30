import React, { useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyText } from "../clipboard";
import { highlightCodeMultilineTokens } from "./viewers/syntax";

interface Props {
  text: string;
  onOpenFile?: (path: string, line?: number) => void;
}

const FILE_REF_RE =
  /^(?:[A-Za-z]:[\\/])?(?:[\w.-]+[\\/])*[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|rs|py|go|java|kt|c|h|cpp|hpp|cs|json|toml|yaml|yml|xml|html|css|scss|sql|md|mdx|sh|ps1|bat|env|txt|pdf|png|jpg|jpeg|webp|svg|ttf|otf|woff2?|docx|pptx|xlsx|csv)(?::(\d+))?$/i;

function parseFileRef(raw: string): { path: string; line?: number } | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 260 || /\s/.test(trimmed)) return null;
  const m = trimmed.match(FILE_REF_RE);
  if (!m) return null;
  const line = m[1] ? parseInt(m[1], 10) : undefined;
  const path = line !== undefined ? trimmed.slice(0, -(m[1].length + 1)) : trimmed;
  return { path, line };
}

function renderInline(
  line: string,
  keyPrefix: string,
  onOpenFile?: (path: string, line?: number) => void
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches `code`, ***bold italic***, **bold**, *italic*, ~~strike~~, [label](url)
  const re = /(`[^`]+`|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(line.slice(lastIndex, match.index));
    }
    const tok = match[0];
    if (tok.startsWith("`") && tok.endsWith("`")) {
      const inner = tok.slice(1, -1);
      const ref = onOpenFile ? parseFileRef(inner) : null;
      if (ref && onOpenFile) {
        nodes.push(
          <button
            key={`${keyPrefix}-c-${idx++}`}
            type="button"
            onClick={() => onOpenFile(ref.path, ref.line)}
            title={`Open ${ref.path}${ref.line ? ` at line ${ref.line}` : ""}`}
            className="rounded bg-zinc-900 px-1 py-0.5 font-mono text-[0.9em] text-accent-300 underline decoration-accent-500/40 underline-offset-2 ring-1 ring-zinc-800/70 transition hover:bg-zinc-800 hover:decoration-accent-400"
          >
            {inner}
          </button>
        );
      } else {
        nodes.push(
          <code
            key={`${keyPrefix}-c-${idx++}`}
            className="rounded bg-zinc-900 px-1 py-0.5 font-mono text-[0.9em] text-accent-300 ring-1 ring-zinc-800/70"
          >
            {inner}
          </code>
        );
      }
    } else if (tok.startsWith("***") && tok.endsWith("***")) {
      const inner = tok.slice(3, -3);
      nodes.push(
        <strong key={`${keyPrefix}-bi-${idx++}`} className="font-semibold italic text-zinc-100">
          {renderInline(inner, `${keyPrefix}-bi-${idx}`, onOpenFile)}
        </strong>
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      const inner = tok.slice(2, -2);
      nodes.push(
        <strong key={`${keyPrefix}-b-${idx++}`} className="font-semibold text-zinc-100">
          {renderInline(inner, `${keyPrefix}-b-${idx}`, onOpenFile)}
        </strong>
      );
    } else if (tok.startsWith("*") && tok.endsWith("*")) {
      const inner = tok.slice(1, -1);
      nodes.push(
        <em key={`${keyPrefix}-i-${idx++}`} className="italic text-zinc-200">
          {renderInline(inner, `${keyPrefix}-i-${idx}`, onOpenFile)}
        </em>
      );
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      const inner = tok.slice(2, -2);
      nodes.push(
        <del key={`${keyPrefix}-s-${idx++}`} className="text-zinc-500 line-through">
          {renderInline(inner, `${keyPrefix}-s-${idx}`, onOpenFile)}
        </del>
      );
    } else if (tok.startsWith("[")) {
      const m = tok.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m) {
        const href = m[2].trim();
        const isSafe = /^(https?:|mailto:|#)/i.test(href);
        if (isSafe) {
          nodes.push(
            <a
              key={`${keyPrefix}-a-${idx++}`}
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-accent-400 underline decoration-accent-500/40 underline-offset-2 hover:decoration-accent-400"
            >
              {m[1]}
            </a>
          );
        } else {
          nodes.push(m[1]);
        }
      } else {
        nodes.push(tok);
      }
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < line.length) {
    nodes.push(line.slice(lastIndex));
  }
  return nodes;
}

const CodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    copyText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };
  const tokenizedLines = useMemo(() => highlightCodeMultilineTokens(code, lang), [code, lang]);

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/70">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-zinc-900 px-3 py-1.5 text-[11px]">
        <span className="font-mono uppercase tracking-wider text-zinc-400">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied code" : "Copy code"}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check size={10} className="text-accent-400" /> Copied
            </>
          ) : (
            <>
              <Copy size={10} /> Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-[1.6] text-zinc-200">
        <code>
          {tokenizedLines.map((spans, idx) => (
            <div key={idx}>
              {spans.length === 0
                ? "\n"
                : spans.map((sp, si) =>
                    sp.color || sp.italic || sp.bold ? (
                      <span
                        key={si}
                        style={{
                          color: sp.color,
                          fontStyle: sp.italic ? "italic" : undefined,
                          fontWeight: sp.bold ? 500 : undefined,
                        }}
                      >
                        {sp.text}
                      </span>
                    ) : (
                      sp.text
                    )
                  )}
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
};

function parseTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes("|")) return false;
  return parseTableRow(t).every((cell) => /^:?-{2,}:?$/.test(cell));
}

function parseAlignment(cell: string): "left" | "center" | "right" {
  const l = cell.startsWith(":");
  const r = cell.endsWith(":");
  if (l && r) return "center";
  if (r) return "right";
  return "left";
}

function isListItem(line: string): boolean {
  return /^\s*(?:[-*]|\d+\.)\s+/.test(line);
}

export const MarkdownView: React.FC<Props> = React.memo(({ text, onOpenFile }) => {
  const blocks = useMemo(() => {
    const out: React.ReactNode[] = [];
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    let i = 0;
    let bKey = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      if (line.trimStart().startsWith("```")) {
        const lang = line.trimStart().slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(<CodeBlock key={`cb-${bKey++}`} lang={lang} code={codeLines.join("\n")} />);
        continue;
      }

      // Blank line
      if (line.trim() === "") {
        i++;
        continue;
      }

      // GFM Table
      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      ) {
        const headers = parseTableRow(line);
        const aligns = parseTableRow(lines[i + 1]).map(parseAlignment);
        i += 2;
        const bodyRows: string[][] = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
          bodyRows.push(parseTableRow(lines[i]));
          i++;
        }
        const tk = bKey++;
        out.push(
          <div key={`tbl-${tk}`} className="my-2.5 overflow-x-auto rounded-xl border border-zinc-800/90">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="bg-zinc-900/90 text-zinc-200">
                <tr>
                  {headers.map((h, ci) => (
                    <th
                      key={ci}
                      style={{ textAlign: aligns[ci] ?? "left" }}
                      className="border-b border-zinc-800 px-3 py-2 font-semibold"
                    >
                      {renderInline(h, `th-${tk}-${ci}`, onOpenFile)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {bodyRows.map((row, ri) => (
                  <tr
                    key={ri}
                    className="border-b border-zinc-800/60 last:border-b-0 even:bg-zinc-900/30"
                  >
                    {headers.map((_, ci) => (
                      <td
                        key={ci}
                        style={{ textAlign: aligns[ci] ?? "left" }}
                        className="px-3 py-1.5 text-zinc-300"
                      >
                        {renderInline(row[ci] ?? "", `td-${tk}-${ri}-${ci}`, onOpenFile)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      // Headings (semantic h1-h4)
      const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const content = renderInline(hMatch[2], `h-${bKey}`, onOpenFile);
        const cls =
          level === 1
            ? "mt-5 mb-2.5 text-[18px] font-semibold tracking-tight text-zinc-100"
            : level === 2
              ? "mt-4 mb-2 text-[15.5px] font-semibold tracking-tight text-zinc-100"
              : "mt-3.5 mb-1.5 text-[14px] font-semibold text-zinc-100";
        const Tag = (`h${level}` as "h1" | "h2" | "h3" | "h4");
        out.push(
          <Tag key={`h-${bKey++}`} className={cls}>
            {content}
          </Tag>
        );
        i++;
        continue;
      }

      // Blockquote
      if (line.startsWith(">")) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].startsWith(">")) {
          qLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        const qk = bKey++;
        out.push(
          <blockquote
            key={`q-${qk}`}
            className="my-2 border-l-2 border-accent-500/50 pl-3 text-[12.5px] leading-6 text-zinc-400"
          >
            {qLines.map((ql, idx) => (
              <div key={idx}>{renderInline(ql, `ql-${qk}-${idx}`, onOpenFile)}</div>
            ))}
          </blockquote>
        );
        continue;
      }

      // Lists (supports task checkboxes + nested indentation + preserved ordered numbers!)
      if (isListItem(line)) {
        const items: {
          indent: number;
          orderedNum: string | null;
          checked: boolean | null;
          body: string;
        }[] = [];
        while (i < lines.length && isListItem(lines[i])) {
          const raw = lines[i];
          const indentMatch = raw.match(/^(\s*)/);
          const indent = indentMatch ? Math.floor(indentMatch[1].length / 2) : 0;
          const ordMatch = raw.match(/^\s*(\d+)\.\s+(.*)$/);
          if (ordMatch) {
            items.push({
              indent,
              orderedNum: ordMatch[1],
              checked: null,
              body: ordMatch[2],
            });
          } else {
            const ulMatch = raw.match(/^\s*[-*]\s+(.*)$/);
            const bodyRaw = ulMatch ? ulMatch[1] : raw.trim();
            const taskMatch = bodyRaw.match(/^\[( |x|X)\]\s+(.*)$/);
            if (taskMatch) {
              items.push({
                indent,
                orderedNum: null,
                checked: taskMatch[1].toLowerCase() === "x",
                body: taskMatch[2],
              });
            } else {
              items.push({
                indent,
                orderedNum: null,
                checked: null,
                body: bodyRaw,
              });
            }
          }
          i++;
        }
        const lk = bKey++;
        const isAllOrdered = items.length > 0 && items.every((it) => it.orderedNum !== null);
        const ListTag = isAllOrdered ? "ol" : "ul";
        out.push(
          <ListTag key={`lst-${lk}`} className="my-2 list-none space-y-1.5 p-0 text-[13.5px] leading-[1.7] text-zinc-200">
            {items.map((it, idx) => (
              <li
                key={idx}
                style={{ paddingLeft: `${it.indent * 18}px` }}
                className="flex items-start gap-2"
              >
                {it.checked !== null ? (
                  <span
                    className={`mt-[5px] inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                      it.checked
                        ? "border-accent-500 bg-accent-600 text-white"
                        : "border-zinc-600 bg-zinc-950"
                    }`}
                  >
                    {it.checked && <Check size={9} strokeWidth={3} />}
                  </span>
                ) : it.orderedNum !== null ? (
                  <span className="w-4 shrink-0 text-right font-mono text-[11.5px] text-zinc-500">
                    {it.orderedNum}.
                  </span>
                ) : (
                  <span className="mt-[10px] h-1 w-1 shrink-0 rounded-full bg-zinc-500" />
                )}
                <div className={it.checked ? "min-w-0 flex-1 text-zinc-400 line-through" : "min-w-0 flex-1"}>
                  {renderInline(it.body, `li-${lk}-${idx}`, onOpenFile)}
                </div>
              </li>
            ))}
          </ListTag>
        );
        continue;
      }

      // Horizontal rule
      if (/^---+$/.test(line.trim())) {
        out.push(<hr key={`hr-${bKey++}`} className="my-3 border-zinc-800" />);
        i++;
        continue;
      }

      // Paragraph
      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        !lines[i].trimStart().startsWith("```") &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !lines[i].startsWith(">") &&
        !isListItem(lines[i]) &&
        !/^---+$/.test(lines[i].trim()) &&
        !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        pLines.push(lines[i]);
        i++;
      }
      const pk = bKey++;
      out.push(
        <p key={`p-${pk}`} className="my-2.5 text-[13.5px] leading-[1.72] text-zinc-200">
          {pLines.map((pl, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && <br />}
              {renderInline(pl, `p-${pk}-${idx}`, onOpenFile)}
            </React.Fragment>
          ))}
        </p>
      );
    }

    return out;
  }, [text, onOpenFile]);

  return <div className="space-y-0.5 break-words">{blocks}</div>;
});
