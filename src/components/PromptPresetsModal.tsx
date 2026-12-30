import React, { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Bookmark,
  Download,
  ExternalLink,
  Link2,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { ContextSnippetResult, PromptPreset, SavedLink } from "../types";
import { formatTokensCompact } from "../utils/promptTemplates";

export type PresetsModalTab = "prompts" | "links";

interface Props {
  initialTab?: PresetsModalTab;
  initialPromptDraft?: { title?: string; text: string } | null;
  prompts: PromptPreset[];
  savedLinks: SavedLink[];
  onRefreshPrompts: () => Promise<void>;
  onRefreshLinks: () => Promise<void>;
  onUsePrompt: (preset: PromptPreset) => void;
  onAttachLink: (link: SavedLink) => void;
  onClose: () => void;
  notify: (msg: string) => void;
}

const AUTO_VAR_HINTS = ["{clipboard}", "{branch}", "{workspace}", "{diff}", "{date}", "{time}"];

export const PromptPresetsModal: React.FC<Props> = ({
  initialTab = "prompts",
  initialPromptDraft = null,
  prompts,
  savedLinks,
  onRefreshPrompts,
  onRefreshLinks,
  onUsePrompt,
  onAttachLink,
  onClose,
  notify,
}) => {
  const [tab, setTab] = useState<PresetsModalTab>(initialTab);
  const [query, setQuery] = useState("");
  const [importing, setImporting] = useState(false);

  // Prompt editor state
  const [editingPrompt, setEditingPrompt] = useState<Partial<PromptPreset> | null>(() =>
    initialPromptDraft
      ? {
          id: "",
          title: initialPromptDraft.title || "",
          trigger: "",
          text: initialPromptDraft.text,
          tags: [],
          pinned: false,
        }
      : null
  );
  const [tagsInput, setTagsInput] = useState("");

  // Link editor state
  const [addingLink, setAddingLink] = useState(false);
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkTags, setLinkTags] = useState("");
  const [fetchingLinkId, setFetchingLinkId] = useState<string | null>(null);
  const [savingLink, setSavingLink] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (editingPrompt) setEditingPrompt(null);
        else if (addingLink) setAddingLink(false);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingPrompt, addingLink, onClose]);

  const q = query.trim().toLowerCase();

  const filteredPrompts = useMemo(
    () =>
      prompts.filter(
        (p) =>
          !q ||
          p.title.toLowerCase().includes(q) ||
          p.trigger.toLowerCase().includes(q) ||
          p.text.toLowerCase().includes(q) ||
          p.tags.some((t) => t.toLowerCase().includes(q))
      ),
    [prompts, q]
  );

  const filteredLinks = useMemo(
    () =>
      savedLinks.filter(
        (l) =>
          !q ||
          l.title.toLowerCase().includes(q) ||
          l.url.toLowerCase().includes(q) ||
          l.tags.some((t) => t.toLowerCase().includes(q))
      ),
    [savedLinks, q]
  );

  const openNewPrompt = () => {
    setEditingPrompt({ id: "", title: "", trigger: "", text: "", tags: [], pinned: false });
    setTagsInput("");
  };

  const openEditPrompt = (p: PromptPreset) => {
    setEditingPrompt({ ...p });
    setTagsInput(p.tags.join(", "));
  };

  const savePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPrompt?.title?.trim() || !editingPrompt.text?.trim()) {
      notify("Enter both a title and prompt text.");
      return;
    }
    const tags = tagsInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await invoke("db_upsert_prompt", {
        prompt: {
          id: editingPrompt.id || "",
          title: editingPrompt.title.trim(),
          trigger: (editingPrompt.trigger || "").trim(),
          text: editingPrompt.text,
          tags,
          pinned: Boolean(editingPrompt.pinned),
          created_at: editingPrompt.created_at || 0,
          last_used_at: editingPrompt.last_used_at || 0,
        },
      });
      await onRefreshPrompts();
      setEditingPrompt(null);
      notify("Saved prompt preset");
    } catch (err) {
      notify(String(err));
    }
  };

  const togglePinPrompt = async (p: PromptPreset) => {
    try {
      await invoke("db_upsert_prompt", { prompt: { ...p, pinned: !p.pinned } });
      await onRefreshPrompts();
    } catch (err) {
      notify(String(err));
    }
  };

  const deletePrompt = async (id: string) => {
    try {
      await invoke("db_delete_prompt", { id });
      await onRefreshPrompts();
      notify("Deleted preset");
    } catch (err) {
      notify(String(err));
    }
  };

  const handleImportParrot = async () => {
    setImporting(true);
    try {
      const res = await invoke<{ imported: number; skipped: number; source_path: string }>(
        "import_parrot_prompts"
      );
      await onRefreshPrompts();
      notify(
        `Imported ${res.imported} prompt${res.imported === 1 ? "" : "s"} from Parrot (${res.skipped} skipped)`
      );
    } catch (err) {
      notify(String(err));
    } finally {
      setImporting(false);
    }
  };

  const saveNewLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkUrl.trim()) return;
    setSavingLink(true);
    try {
      let cachedMd = "";
      let cachedAt = 0;
      let resolvedTitle = linkTitle.trim();
      try {
        const fetched = await invoke<ContextSnippetResult>("fetch_url_markdown", {
          url: linkUrl.trim(),
        });
        cachedMd = fetched.content;
        cachedAt = Date.now();
        if (!resolvedTitle) resolvedTitle = fetched.title;
      } catch (fetchErr) {
        notify(`Saved link (fetch skipped: ${String(fetchErr)})`);
      }
      await invoke("db_upsert_saved_link", {
        link: {
          id: "",
          title: resolvedTitle,
          url: linkUrl.trim(),
          tags: linkTags
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          cached_md: cachedMd,
          cached_at: cachedAt,
          pinned: false,
          created_at: 0,
        },
      });
      await onRefreshLinks();
      setLinkTitle("");
      setLinkUrl("");
      setLinkTags("");
      setAddingLink(false);
      if (cachedMd) notify("Saved & cached doc link as Markdown");
    } catch (err) {
      notify(String(err));
    } finally {
      setSavingLink(false);
    }
  };

  const refreshLinkCache = async (l: SavedLink) => {
    setFetchingLinkId(l.id);
    try {
      const fetched = await invoke<ContextSnippetResult>("fetch_url_markdown", { url: l.url });
      await invoke("db_upsert_saved_link", {
        link: {
          ...l,
          title: l.title || fetched.title,
          cached_md: fetched.content,
          cached_at: Date.now(),
        },
      });
      await onRefreshLinks();
      notify(`Refreshed "${l.title}"`);
    } catch (err) {
      notify(`Refresh failed: ${String(err)}`);
    } finally {
      setFetchingLinkId(null);
    }
  };

  const togglePinLink = async (l: SavedLink) => {
    try {
      await invoke("db_upsert_saved_link", { link: { ...l, pinned: !l.pinned } });
      await onRefreshLinks();
    } catch (err) {
      notify(String(err));
    }
  };

  const deleteLink = async (id: string) => {
    try {
      await invoke("db_delete_saved_link", { id });
      await onRefreshLinks();
      notify("Removed link");
    } catch (err) {
      notify(String(err));
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Prompt Presets & Saved Doc Links"
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-800 bg-[#141416] shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-3">
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => setTab("prompts")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                tab === "prompts"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Sparkles size={12} className="text-accent-400" />
              Prompt Presets ({prompts.length})
            </button>
            <button
              type="button"
              onClick={() => setTab("links")}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                tab === "links"
                  ? "bg-zinc-800 text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Link2 size={12} className="text-accent-400" />
              Saved Doc Links ({savedLinks.length})
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            {tab === "prompts" ? (
              <>
                <button
                  type="button"
                  onClick={handleImportParrot}
                  disabled={importing}
                  title="Import prompts from Parrot (%APPDATA%\com.parrot.desktop\prompts.json)"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                >
                  <Download size={11} />
                  {importing ? "Importing…" : "Import Parrot"}
                </button>
                <button
                  type="button"
                  onClick={openNewPrompt}
                  className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-[11px] font-medium text-zinc-950 hover:opacity-90"
                >
                  <Plus size={12} /> New Preset
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setAddingLink((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg bg-zinc-100 px-2.5 py-1.5 text-[11px] font-medium text-zinc-950 hover:opacity-90"
              >
                <Plus size={12} /> Add Doc URL
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
              aria-label="Close"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="flex items-center gap-2 border-b border-zinc-800/70 px-4 py-2">
          <Search size={13} className="shrink-0 text-zinc-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              tab === "prompts"
                ? "Filter presets by title, /trigger, tag, or content…"
                : "Filter saved doc links by title, URL, or tag…"
            }
            className="min-w-0 flex-1 bg-transparent text-[12px] text-zinc-100 outline-none placeholder:text-zinc-500"
          />
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs">
          {tab === "prompts" ? (
            <div className="space-y-2.5">
              {editingPrompt && (
                <form
                  onSubmit={savePrompt}
                  className="space-y-2.5 rounded-xl border border-zinc-700/80 bg-[#1c1c20] p-3"
                >
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      autoFocus
                      value={editingPrompt.title ?? ""}
                      onChange={(e) =>
                        setEditingPrompt((p) => ({ ...p, title: e.target.value }))
                      }
                      placeholder="Preset title (e.g. Review Diff)"
                      className="sm:col-span-2 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[12px] text-zinc-100 outline-none focus:border-zinc-500"
                    />
                    <input
                      value={editingPrompt.trigger ?? ""}
                      onChange={(e) =>
                        setEditingPrompt((p) => ({ ...p, trigger: e.target.value }))
                      }
                      placeholder="/trigger (optional)"
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-100 outline-none focus:border-zinc-500"
                    />
                  </div>
                  <textarea
                    rows={4}
                    value={editingPrompt.text ?? ""}
                    onChange={(e) =>
                      setEditingPrompt((p) => ({ ...p, text: e.target.value }))
                    }
                    placeholder="Write your prompt template… Use {clipboard}, {diff}, {branch}, or custom {var}."
                    className="w-full resize-y rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-[12px] leading-relaxed text-zinc-100 outline-none focus:border-zinc-500"
                  />
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    <span className="text-zinc-500">Insert var:</span>
                    {AUTO_VAR_HINTS.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() =>
                          setEditingPrompt((p) => ({ ...p, text: `${p?.text ?? ""}${v}` }))
                        }
                        className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-zinc-400 hover:border-zinc-600 hover:text-zinc-200"
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-1 items-center gap-2">
                      <input
                        value={tagsInput}
                        onChange={(e) => setTagsInput(e.target.value)}
                        placeholder="Tags (comma-separated)"
                        className="w-full max-w-[220px] rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[11px] text-zinc-200 outline-none focus:border-zinc-500"
                      />
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-400">
                        <input
                          type="checkbox"
                          checked={Boolean(editingPrompt.pinned)}
                          onChange={(e) =>
                            setEditingPrompt((p) => ({ ...p, pinned: e.target.checked }))
                          }
                          className="accent-zinc-200"
                        />
                        Pin starter
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingPrompt(null)}
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-lg bg-zinc-100 px-3 py-1 text-[11px] font-medium text-zinc-950 hover:opacity-90"
                      >
                        Save Preset
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {filteredPrompts.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-zinc-500">
                  <Bookmark size={20} className="mx-auto mb-2 text-zinc-600" />
                  <p className="text-[12.5px] text-zinc-300">No prompt presets yet</p>
                  <p className="mt-1 text-[11px]">
                    Create reusable prompts with <code className="font-mono text-zinc-400">{`{diff}`}</code>,{" "}
                    <code className="font-mono text-zinc-400">{`{clipboard}`}</code>, or custom{" "}
                    <code className="font-mono text-zinc-400">{`{vars}`}</code> — or import from Parrot.
                  </p>
                </div>
              ) : (
                filteredPrompts.map((p) => (
                  <div
                    key={p.id}
                    className="group rounded-xl border border-zinc-800/80 bg-[#18181b] p-3 transition hover:border-zinc-700"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-zinc-100">{p.title}</span>
                          <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-accent-400">
                            /{p.trigger}
                          </span>
                          {p.pinned && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                              Pinned
                            </span>
                          )}
                          {p.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded border border-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-500"
                            >
                              {t}
                            </span>
                          ))}
                        </div>
                        <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-[11px] leading-relaxed text-zinc-400">
                          {p.text}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onUsePrompt(p);
                            onClose();
                          }}
                          className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
                        >
                          Use
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePinPrompt(p)}
                          title={p.pinned ? "Unpin" : "Pin to empty-state starters"}
                          className={`rounded-md p-1.5 hover:bg-zinc-800 ${
                            p.pinned ? "text-accent-400" : "text-zinc-500 hover:text-zinc-200"
                          }`}
                        >
                          <Pin size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditPrompt(p)}
                          className="rounded-md px-1.5 py-1 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePrompt(p.id)}
                          title="Delete preset"
                          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {addingLink && (
                <form
                  onSubmit={saveNewLink}
                  className="space-y-2 rounded-xl border border-zinc-700/80 bg-[#1c1c20] p-3"
                >
                  <input
                    autoFocus
                    value={linkUrl}
                    onChange={(e) => setLinkUrl(e.target.value)}
                    placeholder="https://v2.tauri.app/develop/..."
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11.5px] text-zinc-100 outline-none focus:border-zinc-500"
                  />
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      value={linkTitle}
                      onChange={(e) => setLinkTitle(e.target.value)}
                      placeholder="Label (auto-detected if empty)"
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11.5px] text-zinc-100 outline-none focus:border-zinc-500"
                    />
                    <input
                      value={linkTags}
                      onChange={(e) => setLinkTags(e.target.value)}
                      placeholder="Tags (comma-separated)"
                      className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-[11.5px] text-zinc-100 outline-none focus:border-zinc-500"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 text-[10.5px] text-zinc-500">
                    <span>Fetches clean Markdown (~16 KB cap) — zero vector index needed.</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddingLink(false)}
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-zinc-800"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingLink || !linkUrl.trim()}
                        className="rounded-lg bg-zinc-100 px-3 py-1 text-[11px] font-medium text-zinc-950 hover:opacity-90 disabled:opacity-50"
                      >
                        {savingLink ? "Fetching…" : "Save & Cache"}
                      </button>
                    </div>
                  </div>
                </form>
              )}

              {filteredLinks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 px-4 py-10 text-center text-zinc-500">
                  <Link2 size={20} className="mx-auto mb-2 text-zinc-600" />
                  <p className="text-[12.5px] text-zinc-300">No saved doc links yet</p>
                  <p className="mt-1 text-[11px]">
                    Save frequent documentation URLs as cached Markdown chips — attach via{" "}
                    <code className="font-mono text-zinc-400">@url</code> or the{" "}
                    <code className="font-mono text-zinc-400">+</code> menu.
                  </p>
                </div>
              ) : (
                filteredLinks.map((l) => (
                  <div
                    key={l.id}
                    className="rounded-xl border border-zinc-800/80 bg-[#18181b] p-3 transition hover:border-zinc-700"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium text-zinc-100">{l.title}</span>
                          {l.cached_md && (
                            <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                              {formatTokensCompact(Math.ceil(l.cached_md.length / 4))}
                            </span>
                          )}
                          {l.pinned && (
                            <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                              Pinned
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 truncate font-mono text-[10.5px] text-zinc-500">
                          <ExternalLink size={10} className="shrink-0" />
                          <span className="truncate">{l.url}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onAttachLink(l);
                            onClose();
                          }}
                          className="rounded-lg bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
                        >
                          Attach
                        </button>
                        <button
                          type="button"
                          disabled={fetchingLinkId === l.id}
                          onClick={() => refreshLinkCache(l)}
                          title="Re-fetch Markdown snapshot"
                          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-40"
                        >
                          <RefreshCw
                            size={12}
                            className={fetchingLinkId === l.id ? "animate-spin" : ""}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePinLink(l)}
                          title={l.pinned ? "Unpin" : "Pin"}
                          className={`rounded-md p-1.5 hover:bg-zinc-800 ${
                            l.pinned ? "text-accent-400" : "text-zinc-500 hover:text-zinc-200"
                          }`}
                        >
                          <Pin size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteLink(l.id)}
                          title="Delete link"
                          className="rounded-md p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-rose-400"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Footer tip */}
        <div className="flex items-center justify-between border-t border-zinc-800/80 px-4 py-2 text-[10.5px] text-zinc-500">
          <span>
            Tip: Type <code className="font-mono text-zinc-300">/</code> for presets &amp; commands ·{" "}
            <code className="font-mono text-zinc-300">@</code> for files, diffs, URLs &amp; sessions
          </span>
          <span>Esc to close</span>
        </div>
      </div>
    </div>
  );
};
