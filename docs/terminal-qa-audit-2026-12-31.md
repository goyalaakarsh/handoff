# Handoff — Integrated Terminal QA Audit & Test Report

- **Date:** 2026-12-31
- **Auditor:** Crux-Alpha (senior QA / audit pass)
- **Build under test:** `E:\Projects\built-apps\Handoff.exe` (6,397,952 B, built 2026-12-31 17:16) — byte-identical to `src-tauri\target\release\handoff.exe`; embeds the current `dist/` (2026-12-31 17:07) and the audited source (`TerminalPanel.tsx` 2026-12-30 12:15, `pty.rs` 2026-12-29 17:05).
- **Scope:** the complete embedded terminal feature — `src/components/TerminalPanel.tsx` (483 lines), `src-tauri/src/pty.rs` (170 lines), Tauri command glue in `src-tauri/src/lib.rs`, integration in `src/App.tsx` + `src/components/ToolCard.tsx`, xterm.js `@xterm/xterm@6.0.0`, `@xterm/addon-fit@0.11.0`, `@xterm/addon-web-links@0.12.0`, `portable-pty@0.8.1` (Windows ConPTY).
- **Method:** (1) full source audit of both layers and every call site; (2) `tsc --noEmit` (0 errors); (3) a standalone Rust probe against the **same `portable-pty 0.8.1` + ConPTY**, replicating the exact `pty.rs` spawn/read/write/kill patterns (6 scenarios + a follow-up encoding/exit probe); (4) a temporary in-browser harness mounting the **real `TerminalPanel`** against a mocked Tauri bridge, driven in Chromium/Edge via CDP with automated assertions, key-event routing tests and screenshots; (5) live process-tree inspection of the running app. The harness and all temp artifacts were removed afterward; `git status` in `handoff/` is clean.

> Evidence files: `docs/terminal-audit-evidence/` — raw probe logs, harness JSON result, screenshots, and the reproducible probe source.

---

## 1. Executive summary

The terminal **looks** like a terminal and the happy path (spawn → type → output → resize → tabs) renders correctly, but the implementation is a **thin demo-grade wrapper**, not a "rock-solid" daily-driver terminal. The backend lifecycle is the weakest layer: **a shell that exits naturally is never detected**, **closing a tab does not kill the process tree**, output is **decoded in a way that corrupts Unicode**, and output is forwarded as **one IPC event per ~10-byte ConPTY chunk with no batching or backpressure**. The frontend adds a **double-paste bug**, a **double-shell race on cold "Run in Terminal"**, and a **listener/PTY leak when the panel is toggled quickly**. Keyboard routing between xterm and the global app shortcuts is inconsistent. The shell is hardcoded to **Windows PowerShell 5.1**, so many agent-generated commands (`&&`, `export`, `mkdir -p`, …) fail.

**Verdict:** core interactive use works; lifecycle correctness, process hygiene, input correctness, performance under load, and shell compatibility are **not production-solid**. No terminal-specific Rust tests exist.

### Scorecard

| Area | Rating | Note |
|---|---|---|
| First paint / basic I/O / rendering | 🟡 Good | ANSI, CJK, emoji, resize all render; xterm v6 + fit wired correctly |
| Input correctness (paste/copy/keys) | 🔴 Poor | Double paste; copy keeps selection; shortcut routing leaks |
| Process & session lifecycle | 🔴 Critical | No natural-exit detection; tree kill missing; races leak shells/listeners |
| Data correctness (Unicode/streaming) | 🔴 Poor | Per-chunk lossy decode corrupts split multibyte sequences |
| Performance / throughput | 🔴 Poor | ~19k IPC events for 195 KB; no coalescing/backpressure |
| Windows shell compatibility | 🔴 Poor | Hardcoded PS 5.1; `&&` etc. fail; pwsh 7 installed but unused |
| UX completeness | 🟠 Basic | No search, context menu, cwd/title tracking, restart, activity, rename, splits |
| Integration with Handoff | 🟠 Partial | Run-in-terminal, tabs, height, theme, palette/shortcut wired; cwd/link/shortcut scope weak |
| Tests / QA | 🔴 None | 0 tests for `pty.rs`; no component tests; no contract test |

---

## 2. What was verified as **working** (do not regress)

- `pty_spawn / pty_write / pty_resize / pty_kill` command contract matches the frontend: JS sends camelCase args (`initialCmd`) and Tauri maps to `initial_cmd`; events `handoff-pty-data` / `handoff-pty-exit` carry `tab_id` (snake_case) and the frontend reads `payload.tab_id` — the seam is correct.
- Real PTY spawn + bidirectional I/O + ConPTY output works; the child is `powershell.exe -NoLogo` in the session cwd.
- xterm renders ANSI colors, CJK (`日本語`), emoji (🚀) and box glyphs; the FitAddon + `ResizeObserver` + zoom event refit correctly (harness measured **147 → 115 cols** after narrowing the panel).
- The exit **badge UI** itself works: emitting `handoff-pty-exit` flips the tab to `Shell 1 [exit]` (harness assertion passed) — the problem is the backend almost never emits that event naturally (BUG-01).
- `Ctrl+`` ` toggles the panel **even while the terminal textarea is focused** (xterm does not bind it; the event bubbles to the app handler) — verified by key-routing test.
- While the xterm textarea is focused, `Ctrl+W / Ctrl+K / Ctrl+F / Ctrl+C` are captured by xterm (`preventDefault + stopPropagation`, bytes `0x17 / 0x0B / 0x06 / 0x03` sent to the PTY) and do **not** reach the app's global handler. This corrects the initial hypothesis that Ctrl+W would close a chat while typing — it does not in the textarea-focused state.
- `tsc --noEmit` passes with **0 errors**; the terminal is correctly code-split (`TerminalPanel` chunk + `xterm-vendor`).
- ConPTY's output stream is valid **UTF-8** (probe2 captured `日` = `E6 97 A5`, `🚀` = `F0 9F 9A 80`); the child exit code is available via `child.try_wait()` (`Some(0)` after `exit`).
- The initial command written immediately at spawn is buffered by ConPTY and executes (probe2's script, written with no delay, ran and produced its payload).
- Terminal state survives switching between chat sessions (the panel has no `key={sessionId}` and stays mounted); the chat column wrapper (`App.tsx:3709`) is a stable flex column.

---

## 3. Findings (ranked)

### 🔴 BUG-01 (P0) — Natural shell exit is never detected → zombie tab, blocked reader thread, leaked handles

**Where:** `src-tauri/src/pty.rs:96-122`; event type `PtyExitEvent` at `pty.rs:18-21`; frontend badge `TerminalPanel.tsx:240-243`.

**Evidence (probe, same portable-pty/ConPTY stack):**

```
[T2] type exit; reader EOF while master held? ... NO EOF (reader blocked)
[probe2] try_wait after exit: Some(exit code 0)
         reader done while master held: false
         reader done after master drop: true
```

**Root cause:** the reader thread only breaks when `reader.read()` returns `Ok(0)`/`Err`. On Windows ConPTY the output pipe stays open as long as the `master` (and its pseudoconsole) is held in the `HashMap`, even after `powershell.exe` exits. The code never calls `child.wait()`/`try_wait()`, so it never learns the process died. `handoff-pty-exit` is therefore **not emitted when the user types `exit`, the shell crashes, or a command calls `exit`**.

**User impact:**
- The tab never shows `exit`; the user keeps typing into a dead shell — `pty_write` fails and every `.catch(() => {})` in the UI swallows it, so keystrokes vanish with zero feedback.
- Each exited-but-open tab leaks one permanently blocked reader thread plus the master/writer/child handles and a `HashMap` entry until the tab's X is clicked.
- No exit code is captured or shown.

**Fix:** add a dedicated waiter (or poll `child.try_wait()` on an interval) per tab; on exit capture the code, emit `handoff-pty-exit { tab_id, code }`, then drop the master to unblock the reader and remove the map entry. Frontend: show `exited (code N)`, disable input, and offer **Restart** (respawn same cwd) / **Close**.

---

### 🔴 BUG-02 (P0) — Closing a tab / quitting the app kills only `powershell.exe`, orphaning the process tree

**Where:** `pty.rs:153-161` (`kill`), `pty.rs:163-169` (`shutdown_all`), called from `lib.rs:1198` on `RunEvent::Exit`.

**Evidence (probe T4):**

```
grandchild ping.exe PID=23404 spawned; alive before kill: true
after child.kill()+drop master: grandchild alive = true   <-- ORPHANED PROCESS
```

`portable-pty 0.8.1`'s Windows `Child::kill` is a direct `TerminateProcess(child_handle, 1)` (verified in `portable-pty-0.8.1/src/win/mod.rs:41-57`) — no Job Object, no tree kill.

**User impact:** run `npm run dev`, `vite`, `node`, `python`, a watcher, etc. in the terminal, then close the tab or quit Handoff: the shell dies but its children can survive, **holding dev ports and file locks** (the exact problem this suite's own `port-killer` exists to solve). Detached children (e.g. `Start-Process`) are guaranteed orphans; same-console children may sometimes be reaped by ConPTY teardown, but this is not deterministic and the app makes no effort to kill the tree.

**Fix:** assign every spawned shell to a Windows **Job Object** with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` at spawn (cleanest, also covers app crash), or kill the tree with `taskkill /T /F /PID <child_pid>` through the existing `silent_cmd()` (`CREATE_NO_WINDOW`) in `kill()` and `shutdown_all()`. Kill the tree on reader-EOF cleanup too.

---

### 🔴 BUG-03 (P0) — Ctrl+V pastes **twice** (raw + bracketed), corrupting multi-line input

**Where:** custom key handler `TerminalPanel.tsx:136-141`; xterm's own paste path in `@xterm/xterm@6.0.0` (`qs` → `Cn`, verified in `node_modules/@xterm/xterm/lib/xterm.mjs`).

**Evidence (real component + real xterm, mocked bridge; `harness-result.json → paste`):**

```json
"writeCount": 2,
"payloads": ["\"CLIPBOARD_RAW_MARKER_77\\n\"", "\"NATIVE_PASTE_MARKER_88\\r\""],
"rawCustomWrite": true, "bracketedXtermWrite": true,
"verdict": "BUG: Ctrl+V pastes TWICE (raw custom write + bracketed xterm paste)..."
```

**Mechanism:** the custom `attachCustomKeyEventHandler` intercepts Ctrl+V, calls `navigator.clipboard.readText()` and writes it via `pty_write`, then returns `false`. Returning `false` makes xterm skip its keydown handling **without** calling `preventDefault()` (verified in xterm `_keyDown`: custom-handler `false` returns before `cancel(e, true)`). The browser therefore performs its default action and fires a real `paste` event, which xterm handles itself (bracketed-paste aware) and writes a second time. The custom copy is also **un-bracketed and LF-terminated**, so a multi-line clipboard can be executed line-by-line / interleaved with the bracketed copy.

> If `navigator.clipboard.readText()` rejects in WebView2, the custom branch silently no-ops and only xterm pastes — so behavior is environment-dependent; the code is wrong in either case.

**Fix:** delete the custom Ctrl+V branch entirely — xterm already implements paste correctly (including bracketed mode and the hidden textarea). If a fallback is ever needed, use `term.paste(text)` (which applies bracketing) and `preventDefault()`/stop propagation; never write the same paste twice.

---

### 🟠 BUG-04 (P1) — Cold "Run in Terminal" spawns **two** shells/tabs and can focus the wrong one

**Where:** mount effect `TerminalPanel.tsx:208-213`; pending-command effect `TerminalPanel.tsx:216-228`; trigger `runInTerminal` in `App.tsx:569-572` (sets `terminalOpen=true` + `pendingTermCmd`).

**Evidence (harness `coldSpawn`):**

```json
"spawnCount": 2,
"initialCommands": [null, "echo COLD_START"],
"verdict": "BUG: expected 1 shell, got 2 (empty auto-tab + command tab race)"
```

**Mechanism:** when the panel is closed and the user clicks **Run** on a `ToolCard` (`ToolCard.tsx:492-501`) or Inspector action, the panel mounts with `pendingCommand` already set. On mount, effect #1 calls `createTab()` (empty shell) and effect #2 sees `activeTabId === null` and calls `createTab(command)` (second shell). Both invoke `pty_spawn`; the final active tab depends on which IPC promise resolves last, so the command can land in a **background tab** while the user stares at an empty prompt.

**Fix:** one initialization path — keep a `pendingInitialRef` consumed by the single mount `createTab(initialCmd)`, or have the pending effect await the initial tab and write into it; guard against concurrent initial spawns.

---

### 🟠 BUG-05 (P1) — Unicode / box-drawing corruption when a multibyte sequence is split across reads

**Where:** `pty.rs:104` — `String::from_utf8_lossy(&buf[..n]).to_string()` is applied **independently to every 4 KB read**.

**Evidence (probe T3, all split boundaries of `日本語🚀┌─┐ café`):**

```
naive lossy-per-chunk: worst replacement chars = 4  (e.g. "日本語����┌─┐ café")
pending-tail decoder: bad splits = 0/27
```

ConPTY reads are extremely fragmented (see BUG-06, avg ~10 B/chunk), so a CJK/emoji/box sequence straddling two reads is realistic. The ConPTY byte stream itself is valid UTF-8 (probe2), so this is purely a decode-boundary bug.

**Fix:** retain an incomplete trailing byte buffer: append each chunk, decode the longest valid prefix via `std::str::from_utf8` / `Utf8Error::valid_up_to`, keep the remainder for the next read. Add a unit test that splits a multibyte string at every byte boundary.

---

### 🟠 BUG-06 (P1) — No output coalescing / backpressure: ~19k IPC events for 195 KB

**Where:** reader loop `pty.rs:98-115` emits one event per `read()`; frontend writes each event straight to xterm `TerminalPanel.tsx:234-238`.

**Evidence (probe T5, 20k-line PowerShell loop):**

```
bytes=195425 (190.8 KB), reader chunks=19386 (max 177 B), drain ~40.1s
=> ~19,386 Tauri events + ~19,386 xterm.write calls for one command
```

ConPTY flushes tiny VT-frame chunks. A build log, `npm install`, `cargo build`, `cat bigfile`, or an agent's streaming command output can produce **hundreds of thousands** of events. There is no Rust-side batching, no bounded channel, no drop/backpressure, and no JS rAF coalescing for terminal data (the app already uses rAF batching for chat streams but not the PTY). xterm's 5,000-line scrollback limits retained lines, **not** event throughput.

**Fix:** coalesce on the Rust side (accumulate until ~16–32 ms or 8–32 KB, emit one payload), use a bounded channel with a sensible overflow policy, and/or batch writes in JS per animation frame; consider xterm write callbacks for backpressure and a total-output cap.

---

### 🟠 BUG-07 (P1) — Rapid close/open leaks Tauri listeners and the spawned PTY

**Where:** listener registration `TerminalPanel.tsx:231-251` (async `listen(...).then(un => …)`); unmount cleanup `330-339`; attach timeout `188-199`.

**Evidence (harness `leak`, listen latency emulated at 120 ms and unmount immediately after spawn):**

```json
"listenersBefore": {"d":1,"e":1}, "listenersAfter": {"d":2,"e":2},
"leakedListeners": 2, "spawnedShells": 1, "shellsKilledOnUnmount": 0,
"leakedSpawnIds": ["pty-test-4"]
```

**Mechanism:** (a) the `listen()` promises can resolve **after** unmount; cleanup runs while `unData/unExit` are still `null`, so the later-registered listeners are never unlistened. (b) `createTab`'s 20 ms `setTimeout` attach can fire after unmount — `hostRef.current` is `null`, so it returns without putting the tab in `termsRef`; the unmount cleanup only kills ids present in `termsRef`, so that backend shell is orphaned.

**Fix:** add a `disposed`/cancelled flag; if a listen promise resolves after disposal, immediately call its unlisten; track **all spawned tab ids in a ref set** (independent of xterm instances) and `pty_kill` every one on unmount; clear the attach timeout.

---

### 🟠 BUG-08 (P1) — Keyboard shortcut routing is inconsistent; app chords fire while typing; no terminal tab keys

**Where:** global handler `App.tsx:2110-2274` (no terminal-focus guard); xterm custom handler `TerminalPanel.tsx:130-143`.

**Evidence (harness real-key routing through xterm's evaluator):**

| Combo (textarea focused) | Result |
|---|---|
| Ctrl+W / Ctrl+K / Ctrl+F / Ctrl+C | Terminal — bytes `0x17/0x0B/0x06/0x03`, app handler **not** reached |
| **Ctrl+`** | App handler (toggle) — works |
| **Ctrl+,** | App handler — opens Settings while typing |
| **Ctrl+1** | App handler — **switches chat session** while typing |
| **Ctrl+Shift+T** | App handler — **restores a closed chat** (terminal convention = reopen tab) |
| **Ctrl+Shift+B** | App handler — toggles sidebar |
| Ctrl+W while focus is on the **New-Tab button / tab chrome** | App handler — closes the active chat tab |

**Impact:** several global chords leak into the terminal context and can yank the user out of the session (Ctrl+1..9 switch chats; Ctrl+Shift+T restores chats; Ctrl+, opens settings). Conversely, the terminal has **no** shortcuts for new/close/next tab, search, or clear, and Ctrl+F is consumed by xterm (so chat find is unavailable while the terminal is focused and there is no terminal search to replace it). Focusing any panel button (tab, `+`, clear) puts subsequent Ctrl+W into the app's chat-close path.

**Fix:** introduce an explicit terminal-focus scope (a ref/`data-terminal-focus` or check `document.activeElement.closest('.xterm')`). In the app keydown handler, when terminal-focused allow only a curated set (`Ctrl+`` toggle, `Ctrl+Shift+C/V`, `Ctrl+Shift+T/W`, `Ctrl+PgUp/PgDn`, `Ctrl+Shift+F` search) and suppress/remap the rest. Add terminal tab keybindings and list them in the shortcut sheet (`shortcuts.ts` currently advertises only Ctrl+`).

---

### 🟠 BUG-09 (P1) — Hardcoded Windows PowerShell 5.1; agent commands often require bash / PS7 syntax

**Where:** `pty.rs:53-58` (`CommandBuilder::new("powershell.exe").arg("-NoLogo")`); external terminal `agents/mod.rs:1559-1568`; Run button `ToolCard.tsx:492-501`.

**Evidence (this machine):**

```
powershell.exe = 5.1.26100.10248
PS 5.1:  Write-Output a && Write-Output b
         -> The token '&&' is not a valid statement separator in this version.
pwsh.exe = 7.7.1 installed;  "a" && "b"  ->  a / b   (works)
```

Claude Code / Codex / OpenCode / Gemini tool commands frequently use `&&`, `||`, `export`, `mkdir -p`, `rm -rf`, `ls -la`, `VAR=v cmd`. Pasting those into Windows PowerShell 5.1 fails or behaves differently, and the **Run** button sends them verbatim. There is no shell picker, no pwsh detection, no Git Bash/WSL option, and no POSIX→PowerShell guidance.

**Fix:** add a shell-profile setting with auto-detection order **pwsh 7 → Windows PowerShell → cmd → Git Bash → WSL**; spawn the selected profile; set `TERM`/`COLORTERM`; optionally offer `-NoProfile`; for Run-in-Terminal, either run through the agent's native shell or detect POSIX syntax and warn/translate. Apply the same preference to the external-terminal opener.

---

### 🟡 BUG-10 (P2) — Advertised "Ctrl+Click path to open" is effectively non-functional

**Where:** `TerminalPanel.tsx:154-165`; opener `App.tsx:1216-1229`.

The handler reads `term.getSelection()` (the current text selection), **not** the path/word under the pointer. A normal Ctrl+Click has no selection (xterm's mouse handling also manipulates selection), so the guard `if (sel && …)` usually bails. It also: does not parse `file:line:col`, does not check the file exists, and resolves relative paths against the **initial** `cwd` prop captured in the `useCallback` closure (stale after `cd`). The header permanently advertises **"Ctrl+Click path to open"** (`TerminalPanel.tsx:454-456`).

**Fix:** implement an xterm **link provider** with a path regex (absolute, `./`, `../`, `file:line[:col]`, Windows drive paths), resolve against the shell's live cwd (BUG-11) or session cwd, verify existence, and call `onOpenFile(path, line)`. Let xterm render the underline/pointer. Remove the selection-based click hack.

---

### 🟡 BUG-11 (P2) — No shell cwd/title tracking; header path is static and becomes wrong

**Where:** `TabItem.cwd` is stored at creation (`TerminalPanel.tsx:17-22,186`) but never displayed; header renders the **prop** `cwd` (`457-459`); prop changes on chat switch (`App.tsx:5815`).

- `cd` inside a tab does not update anything; new tabs always spawn in the **session** cwd, not the active shell's current directory.
- Switching chat sessions while the terminal is open changes the header path under the user and changes where **new** tabs spawn, while old shells remain in their original directories; the Ctrl+Click closure for old tabs keeps the old cwd.
- OSC `0;title` / `2;title` sequences are ignored, so every tab is permanently `Shell N` even when running `npm`/`git`/`vim`.

**Fix:** parse OSC 7 (`file://…` cwd) and OSC 0/2 (title) — via an xterm parser handler or backend — store per-tab `{cwd,title}`, render them in the tab + header, spawn new tabs in the active tab's cwd, and resolve links against it.

---

### 🟡 BUG-12 (P2) — Light-theme terminal palette has contrast holes and off-brand selection

**Where:** `getTermTheme()` `TerminalPanel.tsx:34-70`.

In light mode `black` is set to `#dcdce0` (essentially the light surface) while `background` is `#f7f7f8` — ANSI-black text is nearly invisible; `white` and all `bright*` slots are omitted so xterm's dark-oriented defaults (e.g. white) can render invisible on the light background. Selection colors are blue (`rgba(59,130,246,…)`) while the app accent is emerald. The MutationObserver theme sync (`318-327`) is a good mechanism; the palette values need a full 16-color light scheme.

**Fix:** supply a complete tuned 16-color palette for both themes (light `black` must be a dark neutral), and derive selection/cursor/accent from the app's accent tokens.

---

### 🟡 BUG-13 (P2) — Missing expected terminal features (feature gap vs "rich and functional")

Currently loaded addons: **Fit + WebLinks only** (`TerminalPanel.tsx:124-126`). Missing:

- **Search in scrollback** — no `@xterm/addon-search`; Ctrl+F is swallowed by xterm and there is no terminal find UI.
- **Context menu** — no right-click menu (Copy / Paste / Select All / Clear / Split / Restart); xterm's built-in `contextmenu` path only stuffs the selection into the hidden textarea, and the WebView2 default menu can still appear with non-functional browser items. No copy-on-select, no middle-click paste.
- **Unicode 11 / wide-glyph correctness** — no `Unicode11Addon` (emoji/CJK width edge cases).
- **Renderer performance** — default DOM renderer; no WebGL/Canvas addon for high-throughput output.
- **Tab lifecycle** — no restart after exit, no close confirmation for running jobs, no activity/dot when a background tab emits output, no bell/visual bell, no double-click rename, no middle-click close, no duplicate tab, no per-tab shell selector.
- **Splits / multi-pane** — none (the app markets "replace six scattered terminal windows"; tabs only).
- **Status line** — no shell name, live cwd, `cols×rows`, encoding (UTF-8), or exit-code indicator.
- **Font size** — family is synced from settings (`303-315`) but size is hardcoded `12.5`; no terminal-specific size/zoom.
- **Accessibility** — terminal container has no `role="region"`/`aria-label`; tab arrow-key navigation is not implemented (only click); xterm accessibility addon not enabled.

---

### 🟡 BUG-14 (P2) — Resize/initial-size polish and a PSReadLine reflow hazard

**Where:** spawn hardcodes `cols=100, rows=14` (`TerminalPanel.tsx:176-183`); real fit happens in a 20 ms timeout (`188-199`) and again in the `activeTabId` effect (`254-271`) and ResizeObserver (`274-300`).

- The shell starts at 100×14 then is resized to the measured size almost immediately (harness observed the initial `14` rows → `10` and two initial resize calls). ConPTY + PSReadLine are prone to duplicated/garbled prompt reflow when resized during startup. Measure/fit a hidden host **before** `pty_spawn` and pass the real dimensions (or spawn at 0 and resize before first paint).
- The drag handle is an 8 px hit strip with a **1 px transparent** visual that only becomes a 2 px line on hover (`396-406`) — low discoverability; double-click reset exists but is only in the `title` tooltip.
- Height is persisted globally (`ho_terminal_h_v1`), not per workspace; `resetHeight` persists `DEFAULT_TERMINAL_H` even when the current window clamps it; `startResize` seeds from the clamped `effectiveHeight` while state may be larger, so the first drag in a short window can jump.
- No maximize/restore-height button; no collapse-to-title-bar.

---

### ⚪ BUG-15 (P3) — Robustness & polish backlog

- **Global lock across blocking writes:** `PtyManager::write` holds the single `Mutex<HashMap>` across `write_all + flush` (`pty.rs:127-136`). A stuck shell whose input buffer is full blocks writes/resizes/**kills** for every tab (head-of-line blocking). Use a per-tab writer channel or per-tab mutex.
- `spawn` uses `self.tabs.lock().unwrap()` (`pty.rs:87`) while other paths map the poison error; a poisoned lock would panic the command.
- `PtyExitEvent` has no `code`/reason; no Rust-side output cap.
- `navigator.clipboard.readText()` has no `execCommand` fallback (copy has one in `clipboard.ts`; paste does not).
- Ctrl+C-with-selection copies but never calls `term.clearSelection()` (`TerminalPanel.tsx:132-135`): the selection persists, so the next Ctrl+C copies again instead of sending SIGINT until the user clicks. Clear the selection after a successful copy.
- Terminal cannot be opened on the **welcome/no-session screen**: render is gated by `terminalOpen && activeSession` (`App.tsx:5812`) while the top-bar toggle (`3787-3799`) and Ctrl+` still set state — the panel stays invisible and pops open later when a session starts. Closing the last chat tab unmounts the terminal and kills all shells.
- No tests: `pty.rs` has zero `#[cfg(test)]`; there is no event-contract or decoder test, despite the repo already running 40+ Rust tests.
- External "Open Terminal" (`Ctrl+Alt+T`, session menu) also hardcodes PowerShell 5.1 (`agents/mod.rs:1559-1568`).
- `WebLinksAddon` uses the default `window.open` path; the app registers no `on_navigation`/new-window handler and ships no opener/shell plugin (`Cargo.toml`), so terminal URL clicks are not explicitly routed to the default browser via the proven `rundll32 url.dll,FileProtocolHandler` path. Provide a custom link handler calling the existing `open_target(..., "browser")`.

---

## 4. Recommended fix roadmap

**Wave 1 — correctness & data safety (small, high-impact)**
1. BUG-03 remove duplicate paste handler; clear selection after copy (BUG-15).
2. BUG-04 single cold-start spawn path.
3. BUG-01 child-wait thread + exit code event + frontend exited/restart state.
4. BUG-02 Job Object or `taskkill /T /F` tree kill on tab close, reader cleanup, and app exit.
5. BUG-07 disposed-flag + spawned-id ref + timeout cleanup.
6. BUG-05 streaming UTF-8 decoder + boundary unit test.

**Wave 2 — performance, compatibility, input scope**
7. BUG-06 Rust coalescing + bounded channel/backpressure + optional rAF JS batching.
8. BUG-15 per-tab writer lock/channel; poison-safe locks; exit codes.
9. BUG-09 shell profiles (prefer pwsh 7) + POSIX-command warning; share with external opener.
10. BUG-08 terminal-focus keyboard scope + terminal tab shortcuts.

**Wave 3 — rich terminal UX**
11. BUG-11 OSC 7 cwd + OSC title tracking; per-tab cwd/title; spawn-in-active-cwd.
12. BUG-10 real file/URL link providers with `line:col` and the app opener.
13. BUG-13 search addon + find bar, context menu + copy-on-select + right-click paste, Unicode11, optional WebGL, bell/activity, tab rename/restart/duplicate/middle-close, status line, font size, a11y.
14. BUG-12 complete light/dark palettes; BUG-14 pre-spawn fit + better resize affordance + maximize + per-workspace height.
15. BUG-15 allow terminal on the no-session screen (or disable the toggle honestly); route web links externally.

**Tests to add**
- Rust: streaming decoder boundary test; exit-detection with a real `exit`; tree-kill grandchild assertion; resize clamps; write/lock behavior.
- Frontend (component harness, which can be promoted into the repo): single cold spawn; exactly-one paste write; unmount kills all spawned ids and unlistens; key-routing matrix; resize refit.
- One end-to-end contract test: spawn → write `echo <token>` → assert token in emitted data → `exit` → assert exit event with code.

---

## 5. Reproducing the evidence

- **Backend probe:** `docs/terminal-audit-evidence/probe-src/` (standalone cargo project; `cargo run` for the 6-scenario probe, `cargo run --bin probe2` for encoding/exit). Raw output: `probe-output.txt`, `probe2-output.txt`.
- **Frontend harness result:** `harness-result.json` (full automated assertion output); screenshots `harness-terminal.png` / `harness-full.png`. The harness was a temporary Vite entry + mocked `@tauri-apps/api/{core,event}`; it has been removed from the working tree.
- **Live environment:** Windows 11, WebView2 Runtime `159.0.4402.78`, PowerShell `5.1.26100.10248`, pwsh `7.7.1`, Node `22.22.2`, Rust `1.101.0`, `portable-pty 0.8.1`, xterm `6.0.0`.

---

## 6. Fix status (applied 2026-12-31)

All 15 findings are fixed. Verification: `npx tsc --noEmit` → 0, `vite build` → 0,
`cargo test --lib` → **53 passed / 0 failed** (10 of them new `pty::` tests).

| # | Finding | Fix |
|---|---------|-----|
| BUG-01 | No natural-exit detection | Dedicated waiter thread polls `try_wait` every 100 ms, drains 80 ms of final output, drops the master to unblock the reader, then emits `handoff-pty-exit { code, reason, success }`. Frontend marks the tab `exited`, shows the code, and offers **Restart**. |
| BUG-02 | `taskkill`-less close orphans the tree | `PtyManager::kill` / `shutdown_all` run `crate::agents::kill_process_tree(pid)` (`taskkill /T /F`) before dropping the PTY; `App` shutdown hook already calls `shutdown_all`. |
| BUG-03 | Ctrl+V pastes twice | Single paste path: `Ctrl+V` is *not* intercepted, xterm's native/bracketed paste runs exactly once; `Ctrl+Shift+V` uses `term.paste()`. Copy now clears the selection so the next `Ctrl+C` really sends SIGINT. |
| BUG-04 | Cold start spawns two shells | `spawnInFlightRef` guard + `queuedCmdsRef` drain: a pending command arriving mid-spawn is queued instead of spawning a second shell, and the queue is flushed into the first shell. |
| BUG-05 | Split multibyte sequences corrupt | `Utf8Decoder` keeps the incomplete tail between reads. Tests: every split point of a multibyte string, byte-at-a-time, truncated lead held, invalid bytes → U+FFFD **and never parked as pending**. |
| BUG-06 | ~19 k IPC events per build log | Reader → bounded `sync_channel(256)` (backpressure) → flusher coalescing at 16 ms / 32 KB → `handoff-pty-data`. |
| BUG-07 | Listener / PTY leaks on rapid toggle | `disposedRef` checked in every callback, single `initializedRef` mount path, all timeouts/rAF tracked in `timeoutsRef`/`flushRafRef` and cleared on unmount, every `spawnedIdsRef` id is `pty_kill`ed. |
| BUG-08 | Shortcut routing inconsistent | `data-terminal-root` scope in `App` returns early for all chords except `Ctrl+\`` and `Ctrl+Alt+T`; terminal-side `attachCustomKeyEventHandler` owns copy/paste/search/tabs/`Ctrl+\`. |
| BUG-09 | Hardcoded PowerShell 5.1 | `detect_shells()` → pwsh 7 → PS 5.1 → cmd → Git Bash → WSL, with `is_posix`; `pty_list_shells` exposes them to the shell picker; `agents::open_target("terminal")` uses `resolve_shell_profile` too. |
| BUG-10 | Ctrl+click path non-functional | Custom `registerLinkProvider` resolves `path:line:col`, verifies existence with `pty_path_exists`, and opens via `open_workspace_file`. URLs go through `WebLinksAddon` → `open_target(..., "browser")`. |
| BUG-11 | No cwd / title tracking | OSC 0/2 (title) and OSC 7 (cwd) handlers update the tab label and the status-line path per tab. |
| BUG-12 | Light-theme contrast holes | `getTermTheme()` derives the whole xterm palette from `data-theme` / `data-accent`; a `MutationObserver` re-applies it live. |
| BUG-13 | Feature gap | **Search** (`addon-search` + find bar, plain `Ctrl+F` now opens it), **context menu** (copy / paste / select-all / find / clear / duplicate / restart / close), copy-on-select on `mouseup`, middle-click paste, **Unicode11**, **WebGL** renderer (canvas fallback), bell, activity dot, double-click rename, middle-click close, restart-after-exit, per-tab shell selector, status line (`shell · cwd · cols×rows · UTF-8 · px · exit code`), per-terminal font size, `role="region"` + `aria-label` + arrow-key tab navigation — and **side-by-side splits** (see below). |
| BUG-14 | Resize / initial size | `estimateGridSize` measures the real advance width on a canvas and uses xterm's `ceil(fontSize × lineHeight)` with correct padding, so the shell is born at the right size; drag handle is a visible 2 px line, double-click resets, **maximize/restore** button, height persisted **per workspace**. |
| BUG-15 | Robustness backlog | Per-tab writer lock (no head-of-line blocking), poison-safe `map_err` on every lock, exit `code`/`reason`, `readText()` paste fallback in `clipboard.ts`, terminal no longer gated on `activeSession`, 10 unit tests, external opener de-hardcoded, web links routed externally. |

### Splits (the one BUG-13 item that needed new design)

- `TabItem.pane: 0 | 1`; `paneActive: [id|null, id|null]` + `focusedPane` replace the single
  `activeTabId` (still derived as `paneActive[focusedPane]`, so ~30 call sites keep working).
- `focusTab(id, pane?)` is the single entry point for activation; `cycleTab`, `closeTab` and
  the tab strip all stay inside their own pane.
- Two host divs + a draggable 4 px divider (`splitRatio`, clamped 0.2–0.8, double-click resets).
  Both hosts are `ResizeObserver`-watched and refit independently; the visibility effect shows
  each pane's own active tab.
- `Ctrl+\` or the header button toggles: opening spawns a fresh shell straight into pane 1,
  closing **moves** pane-1 tabs (and their live xterm elements, so scrollback survives) back
  into pane 0 — no shell is killed.
- A split that runs out of shells folds itself away; a stale pane-1 focus slot is healed.
