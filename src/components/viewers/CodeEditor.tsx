import React, { useEffect, useMemo, useRef } from "react";
import { Compartment, EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { diffLines } from "diff";
import { getLanguageSupport, HANDOFF_SYNTAX_EXT } from "./syntax";

function normalizeEol(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

class GitBarMarker extends GutterMarker {
  constructor(private readonly kind: "add" | "mod" | "del") {
    super();
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `ho-cm-git-${this.kind}`;
    el.style.width = "3px";
    el.style.height = this.kind === "del" ? "4px" : "100%";
    el.style.borderRadius = "1px";
    el.style.backgroundColor =
      this.kind === "add" ? "#10b981" : this.kind === "mod" ? "#f59e0b" : "#f43f5e";
    return el;
  }
}

const addMarker = new GitBarMarker("add");
const modMarker = new GitBarMarker("mod");
const delMarker = new GitBarMarker("del");
const addLineDeco = Decoration.line({ class: "ho-cm-line-add" });
const modLineDeco = Decoration.line({ class: "ho-cm-line-mod" });

function computeGitLineKinds(
  headContent: string | null,
  currentContent: string,
  markAllAdded = false
): Map<number, "add" | "mod" | "del"> {
  const lineKinds = new Map<number, "add" | "mod" | "del">();
  const normCur = normalizeEol(currentContent);
  if (headContent === null) {
    if (markAllAdded && normCur.length > 0) {
      const total = normCur.split("\n").length;
      for (let i = 1; i <= total; i++) lineKinds.set(i, "add");
    }
    return lineKinds;
  }
  const normHead = normalizeEol(headContent);
  if (normHead === normCur) return lineKinds;
  const changes = diffLines(normHead, normCur);
  let newLine = 1;

  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const lines = c.value.split("\n");
    const count = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    if (c.removed && i + 1 < changes.length && changes[i + 1].added) {
      const next = changes[i + 1];
      const nextLines = next.value.split("\n");
      const nCount = nextLines[nextLines.length - 1] === "" ? nextLines.length - 1 : nextLines.length;
      for (let k = 0; k < nCount; k++) lineKinds.set(newLine + k, "mod");
      newLine += nCount;
      i++;
    } else if (c.added) {
      for (let k = 0; k < count; k++) lineKinds.set(newLine + k, "add");
      newLine += count;
    } else if (c.removed) {
      lineKinds.set(Math.max(1, newLine), "del");
    } else {
      newLine += count;
    }
  }
  return lineKinds;
}

function buildGitGutterExtension(
  headContent: string | null,
  currentContent: string,
  markAllAdded = false
) {
  const lineKinds = computeGitLineKinds(headContent, currentContent, markAllAdded);
  if (lineKinds.size === 0) return [];

  const sortedEntries = Array.from(lineKinds.entries()).sort((a, b) => a[0] - b[0]);

  const gutterExt = gutter({
    class: "ho-cm-git-gutter",
    markers: (view) => {
      const builder = new RangeSetBuilder<GutterMarker>();
      const docLines = view.state.doc.lines;
      for (const [ln, kind] of sortedEntries) {
        if (ln < 1 || ln > docLines) continue;
        const info = view.state.doc.line(ln);
        builder.add(info.from, info.from, kind === "add" ? addMarker : kind === "mod" ? modMarker : delMarker);
      }
      return builder.finish();
    },
    initialSpacer: () => addMarker,
  });

  const lineDecoExt = EditorView.decorations.of((view): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const docLines = view.state.doc.lines;
    for (const [ln, kind] of sortedEntries) {
      if (kind === "del" || ln < 1 || ln > docLines) continue;
      const info = view.state.doc.line(ln);
      builder.add(info.from, info.from, kind === "add" ? addLineDeco : modLineDeco);
    }
    return builder.finish();
  });

  return [gutterExt, lineDecoExt];
}

const HANDOFF_CM_THEME = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--color-zinc-950)",
    color: "var(--color-zinc-200)",
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
  },
  ".cm-scroller": {
    overflow: "auto",
    lineHeight: "1.6",
    fontFamily: "var(--font-mono)",
  },
  ".cm-content": {
    padding: "8px 0",
    caretColor: "var(--color-accent-400)",
  },
  ".cm-gutters": {
    backgroundColor: "var(--color-zinc-950)",
    color: "var(--color-zinc-600)",
    borderRight: "1px solid var(--color-zinc-800)",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 8px 0 10px",
    minWidth: "36px",
  },
  ".cm-activeLine": {
    backgroundColor: "color-mix(in srgb, var(--color-zinc-800) 35%, transparent)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--color-zinc-800) 45%, transparent)",
    color: "var(--color-zinc-300)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--color-accent-500) 28%, transparent) !important",
  },
  ".cm-matchingBracket": {
    backgroundColor: "color-mix(in srgb, var(--color-accent-500) 25%, transparent)",
    outline: "1px solid color-mix(in srgb, var(--color-accent-400) 55%, transparent)",
  },
  ".cm-panels": {
    backgroundColor: "var(--color-zinc-900)",
    color: "var(--color-zinc-200)",
    borderBottom: "1px solid var(--color-zinc-800)",
  },
  ".cm-textfield": {
    backgroundColor: "var(--color-zinc-950)",
    color: "var(--color-zinc-100)",
    border: "1px solid var(--color-zinc-700)",
    borderRadius: "4px",
  },
  ".cm-button": {
    backgroundColor: "var(--color-zinc-800)",
    color: "var(--color-zinc-100)",
    backgroundImage: "none",
    border: "1px solid var(--color-zinc-700)",
    borderRadius: "4px",
  },
  ".ho-cm-git-gutter": {
    width: "4px",
  },
});

interface Props {
  value: string;
  lang: string;
  readOnly?: boolean;
  wrap?: boolean;
  headContent?: string | null;
  markAllAdded?: boolean;
  jumpToLine?: number | null;
  onChange?: (val: string) => void;
  onCursorChange?: (pos: { line: number; col: number }) => void;
  onSave?: () => void;
}

export const CodeEditor: React.FC<Props> = ({
  value,
  lang,
  readOnly = false,
  wrap = false,
  headContent = null,
  markAllAdded = false,
  jumpToLine = null,
  onChange,
  onCursorChange,
  onSave,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onCursorRef = useRef(onCursorChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onCursorRef.current = onCursorChange;
  onSaveRef.current = onSave;

  const langComp = useMemo(() => new Compartment(), []);
  const readOnlyComp = useMemo(() => new Compartment(), []);
  const wrapComp = useMemo(() => new Compartment(), []);
  const gitGutterComp = useMemo(() => new Compartment(), []);

  useEffect(() => {
    if (!hostRef.current) return;
    const langExt = getLanguageSupport(lang);
    const state = EditorState.create({
      doc: normalizeEol(value),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        search({ top: true }),
        HANDOFF_SYNTAX_EXT,
        HANDOFF_CM_THEME,
        langComp.of(langExt ? [langExt] : []),
        readOnlyComp.of(EditorState.readOnly.of(readOnly)),
        wrapComp.of(wrap ? EditorView.lineWrapping : []),
        gitGutterComp.of(buildGitGutterExtension(headContent, value, markAllAdded)),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          { key: "Mod-g", run: gotoLine },
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
        ]),
        EditorView.updateListener.of((upd) => {
          if (upd.docChanged) {
            onChangeRef.current?.(upd.state.doc.toString());
          }
          if (upd.selectionSet || upd.docChanged) {
            const head = upd.state.selection.main.head;
            const ln = upd.state.doc.lineAt(head);
            onCursorRef.current?.({ line: ln.number, col: head - ln.from + 1 });
          }
        }),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally recreate only when editor host mounts/unmounts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external doc value changes (e.g., switching files or Reload)
  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    const cur = v.state.doc.toString();
    const normVal = normalizeEol(value);
    if (cur !== normVal) {
      v.dispatch({
        changes: { from: 0, to: cur.length, insert: normVal },
      });
    }
  }, [value]);

  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    const langExt = getLanguageSupport(lang);
    v.dispatch({ effects: langComp.reconfigure(langExt ? [langExt] : []) });
  }, [lang, langComp]);

  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    v.dispatch({ effects: readOnlyComp.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly, readOnlyComp]);

  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    v.dispatch({ effects: wrapComp.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap, wrapComp]);

  useEffect(() => {
    const v = viewRef.current;
    if (!v) return;
    v.dispatch({
      effects: gitGutterComp.reconfigure(buildGitGutterExtension(headContent, value, markAllAdded)),
    });
  }, [headContent, value, markAllAdded, gitGutterComp]);

  useEffect(() => {
    const v = viewRef.current;
    if (!v || !jumpToLine || jumpToLine < 1) return;
    const maxLine = v.state.doc.lines;
    const clamped = Math.min(maxLine, Math.max(1, jumpToLine));
    const ln = v.state.doc.line(clamped);
    v.dispatch({
      selection: { anchor: ln.from },
      effects: EditorView.scrollIntoView(ln.from, { y: "center" }),
    });
  }, [jumpToLine, value]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />;
};
