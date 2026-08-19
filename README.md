# Sticky Notes

Always-on-top desktop sticky notes for Windows, with global hotkeys, a click-through
mode, and a timer. Built on Electron.

## Launching it

There is a **Sticky Notes** shortcut on your Desktop and in the Start menu — double-click
either one. (Search "Sticky Notes" in the Start menu and it comes up.)

Both point at **`Sticky Notes.vbs`** in this folder, which you can also double-click
directly. It starts with no console window. Only one copy ever runs at a time.

To quit: the red `✕` on the control bar. To **start it automatically with Windows**,
press `Win+R`, run `shell:startup`, and drop a copy of the Desktop shortcut in the
folder that opens.

First time only, if `node_modules` is missing: open a terminal here and run `npm install`.

A small dark control bar appears in the top-right corner. That bar is the app's home
base — everything is reachable from it or from a hotkey.

## Hotkeys (global — they work from inside any other app)

| Hotkey | Action |
| --- | --- |
| `Ctrl+Alt+M` | New note ("make") |
| `Ctrl+Alt+H` | Hide / show **all** notes |
| `Ctrl+Alt+T` | Toggle click-through mode ("through") |
| `Ctrl+Alt+B` | Hide / show the control bar |
| `Ctrl+Alt+D` | History — deleted notes, ready to restore |
| `Ctrl+Alt+/` | Open / close the cheat sheet |

### Why these letters (AltGr / Latvian keyboards)

Windows reports **AltGr as Ctrl+Alt**, and a global shortcut swallows its combo
system-wide — so every `Ctrl+Alt+<letter>` the app claims is a letter you can no longer
type with AltGr *in any application*.

The Latvian layout puts its diacritics on AltGr + `a c e g i k l n o r s u z`, so the
hotkeys deliberately avoid all of them. **ā č ē ģ ī ķ ļ ņ š ū ž keep working.** (This is
why new-note is `M` rather than the obvious `N`, which would have eaten **ņ**, and
click-through is `T` rather than `C`, which would have eaten **č**.)

Safe letters if you want to rebind: `b d f h j m p q t v w x y`. They're all in one
`HOTKEYS` constant at the top of [main.js](main.js).

**Forgot them?** Hit `Ctrl+Alt+/` or click **?** on the bar — a cheat sheet lists every
hotkey, every note button and how the timers work. `Esc` closes it.

If another app already owns one of these, the app logs a warning and that hotkey does
nothing — change the accelerators in the `shortcuts` map in [main.js](main.js).

## Notes

- **New note from a note** — the `＋` at the top-left of every note. It cascades the new
  note off that one and matches its size, so making a row of them is quick.
- **Move** — drag the strip along the top of a note.
- **Resize** — drag any edge, or the ribbed corner at the bottom-right.
- **Bold** — the `B` button or `Ctrl+B`.
- **More formatting** (`Aa`) — italic, underline, strikethrough, highlight colours,
  text size, and "Clear" to strip formatting from the selection.
- **Highlight** — pick a colour under `Aa`, or hit `Ctrl+H` for yellow.
- **Pictures** (`🖼`) — pick a file, **paste** an image straight from the clipboard, or
  **drag and drop** one onto the note.
- **Colour** — `◍` opens a 7-colour palette.
- **Text size** — under `Aa`, or `Ctrl` + mouse wheel over the text.
- **Timer** (`⏱`) — gives *this note* its own countdown (see below).
- **Pin** (`📌`) — on by default: the note floats above every other window. Turn it off
  and that note behaves like a normal window, so it can go behind your browser.
- **Delete** (`✕`) — click once to arm (turns red), click again to confirm. Empty notes
  delete on the first click.

Text, position, size, colour, font size and pin state are saved automatically and
restored on the next launch.

## Click-through mode

Toggle **🖱 Click‑thru** on the bar (or `Ctrl+Alt+T`). The notes stay fully visible on
top of everything, but the mouse passes straight through them — you can click, scroll
and drag in the app underneath as if the notes weren't there. This is the "read my
notes while I work" mode, and it is deliberately separate from hiding: nothing
disappears.

The control bar stays clickable in this mode, so you always have a way back. `Ctrl+Alt+T`
also works from anywhere.

## Timers

There are two kinds, and they run independently:

- **The bar timer** — one global countdown, always on the control bar.
- **Per-note timers** — click `⏱` on any note and a timer strip appears along its
  bottom edge. Every note gets its own; run as many at once as you like. Click `⏱`
  again (or `✕` on the strip) to put it away.

Both work the same way:

- Click the digits to type a duration — `7` means 7 minutes, `1:30` means 1 min 30 sec.
- `5` / `15` / `25` are one-click presets that set **and** start the timer. On a note
  these only appear once it's about 285 px wide — widen a narrow note to see them.
- `▶` / `❚❚` start and pause, `↺` resets to the last duration.

Timers run off an absolute wall-clock deadline rather than a decrementing counter, so
they can't drift while a window is hidden or throttled — and a running timer keeps
correct time across a full app restart.

When one finishes: three beeps, a Windows notification, and the clock pulses red. A
note timer also pulls its note back into view if notes were hidden, and floats it above
its siblings. The bar timer flashes the taskbar entry instead.

Shared timer logic lives in [timer-core.js](timer-core.js) so the bar and the notes
can't drift apart.

## The control bar

If the bar is in your way, it has two levels of getting out of it:

- **`❯` collapse** — shrinks it to a small sticky-note handle with a note count. One
  click on the handle brings the toolbar back. This is the one to use; nothing is
  hidden behind a hotkey you have to remember.
- **`−` hide** — removes it entirely. Only `Ctrl+Alt+B` brings it back.

Everything on the bar has a hotkey, so hiding it costs you nothing.

## Files

| File | What it is |
| --- | --- |
| [main.js](main.js) | Electron main process — windows, hotkeys, click-through, persistence, history |
| [note.html](note.html) | A single note's UI: rich text, pictures, its own timer |
| [bar.html](bar.html) | Control bar, global timer, collapsed handle |
| [help.html](help.html) | The cheat sheet |
| [history.html](history.html) | Deleted-notes list with restore |
| [timer-core.js](timer-core.js) | Countdown logic shared by the bar and every note |
| [make-icon.js](make-icon.js) | Generates `icon.ico` (no image deps); run `node make-icon.js` |
| [preload.js](preload.js) | Context-isolated IPC bridge |

## Saving, and history

Everything is saved continuously and comes back on the next launch — text and
formatting, pictures, position, size, colour, pin state and timers (a running timer
keeps correct time across a restart). There is nothing to press.

Deleting a note doesn't destroy it: it goes to **History** (`🗑` on the bar or
`Ctrl+Alt+D`), which keeps the last 200 deleted notes with the date you deleted them.
From there **Restore** brings a note back exactly as it was, or **Delete** removes it
for good. Blank notes are skipped so the list stays useful.

### Where it lives

| Path | What |
| --- | --- |
| `%APPDATA%\sticky-notes\notes.json` | notes, history, bar position |
| `%APPDATA%\sticky-notes\images\` | pictures you added |

Pictures are stored as files here rather than inlined into `notes.json` — a couple of
screenshots as base64 would turn the store into megabytes that get rewritten on every
keystroke. Images no note or history entry refers to any more are swept up on startup
(only ones older than a day, so a just-pasted image can never be collected early).

If `notes.json` is ever unreadable the app starts empty **but copies it to
`notes.corrupt-<timestamp>.json` first**, so a bad write can't quietly wipe your notes.
A UTF-8 BOM is tolerated — some editors and PowerShell's `Set-Content -Encoding UTF8`
add one.

## Note on `ELECTRON_RUN_AS_NODE`

VS Code and some terminals export this variable. If Electron sees it, it boots as plain
Node, `require('electron')` returns a path string instead of the API, and the app dies
immediately. `main.js` now detects that and prints a clear message instead of a cryptic
`Cannot read properties of undefined`.

Both launchers clear it, but **how** matters, and it is an easy trap:

```vbscript
sh.Environment("Process").Item("ELECTRON_RUN_AS_NODE") = ""   ' WRONG - defines it as empty
sh.Environment("Process").Remove "ELECTRON_RUN_AS_NODE"       ' right - deletes it
```

Assigning an empty string **creates** the variable rather than deleting it, and Electron
switches to Node mode when the variable is merely *present*, whatever its value. The
first form therefore breaks startup on machines that never had the variable set at all.
(`.cmd` is different: there, `set "VAR="` really does delete.)

If you start the app by hand from a VS Code terminal, clear it yourself first:
`Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`.
