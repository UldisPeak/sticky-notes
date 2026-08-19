'use strict';

// With ELECTRON_RUN_AS_NODE set, Electron boots as plain Node and
// require('electron') hands back a path string instead of the API - every call
// below then dies with an unhelpful "Cannot read properties of undefined".
// Fail loudly and say how to fix it.
const electron = require('electron');
if (typeof electron === 'string' || !electron.app) {
  console.error(
    '[sticky] Cannot start: Electron booted in Node mode.\n'
    + '         ELECTRON_RUN_AS_NODE is set in this environment (VS Code exports it,\n'
    + '         and a launcher that sets it to "" rather than deleting it counts as set).\n'
    + '         Clear it, then relaunch.',
  );
  process.exit(1);
}

const {
  app, BrowserWindow, globalShortcut, ipcMain, screen, Notification, Menu, dialog,
} = electron;
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** @type {BrowserWindow|null} */
let bar = null;
/** @type {BrowserWindow|null} */
let help = null;
/** @type {BrowserWindow|null} */
let historyWin = null;
/** @type {Map<string, BrowserWindow>} */
const noteWins = new Map();
/** @type {Map<string, object>} */
const noteData = new Map();
/** Deleted notes, newest first - the "history" the user can restore from. */
let archive = [];

let clickThrough = false;   // notes stay visible but mouse passes through to apps below
let notesHidden = false;    // notes hidden by hotkey
let barHidden = false;
let barCollapsed = false;   // bar shrunk to a small handle
/** The bar's expanded bounds, tracked separately so collapsing can't lose them. */
let barBounds = null;
// Set once the app is genuinely shutting down. Windows closing during a quit
// must NOT be treated as the user deleting notes.
let quitting = false;

// Per-window scratch state for custom edge/corner resizing.
/** @type {Map<number, {edge: string, bounds: Electron.Rectangle}>} */
const resizeAnchors = new Map();

const PALETTE = ['#ffe9a3', '#ffb8c9', '#a9d9ff', '#b7efc5', '#dbc7ff', '#ffc9a3', '#e6eaee'];
const MIN_W = 216;
const MIN_H = 140;
const DEFAULT_DURATION = 25 * 60 * 1000;
const ARCHIVE_LIMIT = 200;

const ICON = path.join(__dirname, 'icon.ico');
const storeFile = () => path.join(app.getPath('userData'), 'notes.json');
const imagesDir = () => path.join(app.getPath('userData'), 'images');

/*
 * Global hotkeys. Change them here - the labels in help.html and README.md are
 * the only other places they appear.
 *
 * IMPORTANT: Windows reports AltGr as Ctrl+Alt, and a global shortcut swallows
 * the combo system-wide. So any Ctrl+Alt+<letter> we take is a letter the user
 * can no longer type with AltGr, in ANY app. The Latvian layout puts its
 * diacritics on AltGr + a c e g i k l n o r s u z - all of those are off
 * limits. Safe letters: b d f h j m p q t v w x y.
 */
const HOTKEYS = {
  newNote:     'CommandOrControl+Alt+M',   // "Make" - N would eat ņ
  toggleHide:  'CommandOrControl+Alt+H',
  clickThrough:'CommandOrControl+Alt+T',   // "Through" - C would eat č
  toggleBar:   'CommandOrControl+Alt+B',
  history:     'CommandOrControl+Alt+D',
  help:        'CommandOrControl+Alt+/',
};

// Offered in the duration picker, in minutes.
const DURATIONS = [1, 2, 3, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120];

function durationLabel(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (m) return `${h} h ${m} min`;
  return h === 1 ? '1 hour' : `${h} hours`;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

let saveTimer = null;

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

function saveNow() {
  clearTimeout(saveTimer);
  const payload = {
    version: 2,
    clickThrough,
    barCollapsed,
    bar: barBounds,
    notes: [...noteData.values()],
    archive,
  };
  try {
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    fs.writeFileSync(storeFile(), JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    console.error('[sticky] save failed:', err);
  }
}

function loadStore() {
  let raw;
  try {
    raw = fs.readFileSync(storeFile(), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[sticky] could not read store:', err);
    return { notes: [] };
  }

  try {
    // Strip a UTF-8 BOM: any editor or script that rewrites this file by hand
    // can leave one behind, and JSON.parse rejects it.
    const parsed = JSON.parse(raw.replace(/^﻿/, ''));
    if (parsed && Array.isArray(parsed.notes)) {
      if (!Array.isArray(parsed.archive)) parsed.archive = [];
      return parsed;
    }
    throw new Error('store has no notes array');
  } catch (err) {
    // Never start empty on top of a file we failed to understand - that would
    // silently destroy every note the moment we next save.
    const backup = storeFile().replace(/\.json$/, `.corrupt-${Date.now()}.json`);
    try {
      fs.copyFileSync(storeFile(), backup);
      console.error(`[sticky] unreadable store (${err.message}); kept a copy at ${backup}`);
    } catch (copyErr) {
      console.error('[sticky] unreadable store and the backup failed too:', copyErr);
    }
    return { notes: [] };
  }
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

function newId() {
  return `n${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
}

/** Move a deleted note into history. Blank notes aren't worth keeping. */
function archiveNote(data) {
  if (!data) return;
  const hasText = String(data.text || '').trim().length > 0;
  const hasImage = /<img\b/i.test(data.html || '');
  if (!hasText && !hasImage) return;

  archive.unshift({ ...data, deletedAt: Date.now(), key: `${data.id}@${Date.now()}` });
  if (archive.length > ARCHIVE_LIMIT) archive.length = ARCHIVE_LIMIT;
  saveSoon();
  pushHistory();
}

function pushHistory() {
  if (historyWin && !historyWin.isDestroyed()) {
    historyWin.webContents.send('history:changed', archive);
  }
  pushState();
}

/** Escape plain text from a v1 store into the rich-text body used from v2 on. */
function textToHtml(text) {
  const esc = String(text || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc.split('\n').map((line) => `<div>${line || '<br>'}</div>`).join('');
}

/** Keep a note fully on some connected display, cascading new notes so they don't stack. */
function defaultBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const step = (noteData.size % 8) * 26;
  return {
    x: area.x + 80 + step,
    y: area.y + 80 + step,
    width: 260,
    height: 230,
  };
}

function clampToDisplay(b) {
  const nearest = screen.getDisplayMatching(b).workArea;
  const width = Math.max(MIN_W, Math.round(b.width));
  const height = Math.max(MIN_H, Math.round(b.height));
  return {
    width,
    height,
    x: Math.round(Math.min(Math.max(b.x, nearest.x - width + 60), nearest.x + nearest.width - 60)),
    y: Math.round(Math.min(Math.max(b.y, nearest.y), nearest.y + nearest.height - 40)),
  };
}

function createNote(seed = {}, { focus = false } = {}) {
  const bounds = clampToDisplay({ ...defaultBounds(), ...seed });
  const data = {
    id: seed.id || newId(),
    // `html` is the source of truth (bold, highlights, images); `text` is the
    // plain-text shadow kept for previews and notification labels.
    html: seed.html != null ? seed.html : textToHtml(seed.text),
    text: seed.text || '',
    color: PALETTE.includes(seed.color) ? seed.color : PALETTE[0],
    fontSize: Math.min(28, Math.max(11, seed.fontSize || 14)),
    pinned: seed.pinned !== false,
    // Each note owns an independent countdown. `deadline` is an absolute
    // timestamp, so a timer left running survives an app restart.
    timer: seed.timer || {
      enabled: false,
      durationMs: DEFAULT_DURATION,
      remainingMs: DEFAULT_DURATION,
      deadline: null,
      finished: false,
    },
    ...bounds,
  };

  const win = new BrowserWindow({
    ...bounds,
    minWidth: MIN_W,
    minHeight: MIN_H,
    frame: false,
    resizable: true,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    show: false,
    backgroundColor: data.color,
    icon: ICON,
    title: 'Sticky note',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: true,
    },
  });

  noteWins.set(data.id, win);
  noteData.set(data.id, data);

  if (data.pinned) win.setAlwaysOnTop(true, 'floating');
  if (clickThrough) win.setIgnoreMouseEvents(true, { forward: true });

  const syncBounds = () => {
    const d = noteData.get(data.id);
    if (!d || win.isDestroyed()) return;
    Object.assign(d, win.getBounds());
    saveSoon();
  };
  win.on('moved', syncBounds);
  win.on('resized', syncBounds);

  win.on('closed', () => {
    resizeAnchors.delete(win.id);
    // During a quit every window closes; that is not the user deleting notes.
    // Without this guard a Windows shutdown would archive and then erase them.
    if (quitting) return;
    archiveNote(noteData.get(data.id));
    noteWins.delete(data.id);
    noteData.delete(data.id);
    saveSoon();
    pushState();
  });

  win.loadFile(path.join(__dirname, 'note.html'), { query: { id: data.id } });
  win.once('ready-to-show', () => {
    if (!notesHidden) win.show();
    if (focus && !clickThrough && !notesHidden) {
      win.focus();
      win.webContents.send('note:focus-text');
    }
  });

  saveSoon();
  pushState();
  return win;
}

function eachNote(fn) {
  for (const win of noteWins.values()) if (!win.isDestroyed()) fn(win);
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

function setNotesHidden(hidden) {
  notesHidden = hidden;
  eachNote((win) => (hidden ? win.hide() : win.showInactive()));
  pushState();
}

function setClickThrough(on) {
  clickThrough = on;
  // Notes let the mouse pass straight through to whatever app is underneath,
  // but stay visible. `forward: true` keeps hover events flowing so the note
  // still repaints normally.
  eachNote((win) => win.setIgnoreMouseEvents(on, { forward: true }));
  if (on) eachNote((win) => win.blur());
  saveSoon();
  pushState();
}

function pushState() {
  if (bar && !bar.isDestroyed()) {
    bar.webContents.send('state', {
      clickThrough,
      notesHidden,
      noteCount: noteWins.size,
      helpOpen: !!(help && !help.isDestroyed()),
      historyOpen: !!(historyWin && !historyWin.isDestroyed()),
      historyCount: archive.length,
    });
  }
}

// ---------------------------------------------------------------------------
// Control bar
// ---------------------------------------------------------------------------

const BAR_W = 690;
const BAR_H = 66;
const PILL_W = 52;
const PILL_H = 44;

/**
 * Collapse the bar down to a small handle instead of hiding it outright, so it
 * stays reachable with a click rather than only via a remembered hotkey.
 */
function setBarCollapsed(on) {
  if (!bar || bar.isDestroyed()) return;
  barCollapsed = on;

  const current = bar.getBounds();
  if (!on && !barBounds) barBounds = current;
  const area = screen.getDisplayMatching(current).workArea;

  const width = on ? PILL_W : BAR_W;
  const height = on ? PILL_H : BAR_H;
  // Keep the right edge planted so a right-docked bar collapses "into" itself.
  const right = current.x + current.width;
  const x = Math.min(Math.max(right - width, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(current.y, area.y), area.y + area.height - height);

  bar.setMinimumSize(width, height);
  bar.setMaximumSize(width, height);
  bar.setBounds({ x: Math.round(x), y: Math.round(y), width, height });

  if (!on) barBounds = bar.getBounds();
  bar.webContents.send('collapsed', on);
  saveSoon();
}

function createBar(saved, collapsed) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = BAR_W;
  const height = BAR_H;
  // The bar is the app's only permanent control surface, so unlike a note it is
  // kept entirely inside the work area - never tucked behind the taskbar.
  let bounds = { x: area.x + area.width - width - 24, y: area.y + 24, width, height };
  if (saved && Number.isFinite(saved.x)) {
    const near = screen.getDisplayMatching({ ...saved, width, height }).workArea;
    bounds = {
      width,
      height,
      x: Math.round(Math.min(Math.max(saved.x, near.x), near.x + near.width - width)),
      y: Math.round(Math.min(Math.max(saved.y, near.y), near.y + near.height - height)),
    };
  }

  barBounds = { ...bounds };

  bar = new BrowserWindow({
    ...bounds,
    minWidth: width,
    minHeight: height,
    maxWidth: width,
    maxHeight: height,
    frame: false,
    // Resizable so the collapse/expand calls can change the size; the min/max
    // pair still pins it to exactly one size at a time.
    resizable: true,
    maximizable: false,
    skipTaskbar: false,
    show: false,
    backgroundColor: '#1b1d21',
    icon: ICON,
    title: 'Sticky Notes',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  bar.setAlwaysOnTop(true, 'screen-saver');
  bar.loadFile(path.join(__dirname, 'bar.html'));
  bar.once('ready-to-show', () => {
    bar.show();
    if (collapsed) setBarCollapsed(true);
    pushState();
  });
  bar.on('moved', () => {
    if (!barCollapsed && bar && !bar.isDestroyed()) barBounds = bar.getBounds();
    saveSoon();
  });
  bar.on('closed', () => { bar = null; });
}

// ---------------------------------------------------------------------------
// History (deleted notes)
// ---------------------------------------------------------------------------

function toggleHistory() {
  if (historyWin && !historyWin.isDestroyed()) {
    historyWin.close();
    return;
  }

  const anchor = bar && !bar.isDestroyed() ? bar.getBounds() : screen.getPrimaryDisplay().workArea;
  const area = screen.getDisplayMatching(anchor).workArea;
  const width = 430;
  const height = Math.min(560, area.height - 40);

  let y = anchor.y + (anchor.height || 0) + 12;
  if (y + height > area.y + area.height - 10) y = anchor.y - height - 12;
  y = Math.min(Math.max(y, area.y + 10), area.y + area.height - height - 10);
  const x = Math.min(Math.max(anchor.x, area.x + 10), area.x + area.width - width - 10);

  historyWin = new BrowserWindow({
    width,
    height,
    x: Math.round(x),
    y: Math.round(y),
    minWidth: 320,
    minHeight: 240,
    frame: false,
    resizable: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#1b1d21',
    icon: ICON,
    title: 'Sticky Notes - History',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  historyWin.setAlwaysOnTop(true, 'screen-saver');
  historyWin.loadFile(path.join(__dirname, 'history.html'));
  historyWin.once('ready-to-show', () => { historyWin.show(); historyWin.focus(); });
  historyWin.on('closed', () => { historyWin = null; pushState(); });
  pushState();
}

// ---------------------------------------------------------------------------
// Help / cheat sheet
// ---------------------------------------------------------------------------

function closeHelp() {
  if (help && !help.isDestroyed()) help.close();
  help = null;
}

function toggleHelp() {
  if (help && !help.isDestroyed()) return closeHelp();

  const anchor = bar && !bar.isDestroyed() ? bar.getBounds() : screen.getPrimaryDisplay().workArea;
  const area = screen.getDisplayMatching(anchor).workArea;
  const width = 470;
  const height = Math.min(580, area.height - 40);

  // Sit under the bar, but flip above it when the bar lives near the bottom of
  // the screen - otherwise the sheet ends up behind the taskbar.
  let y = anchor.y + (anchor.height || 0) + 12;
  if (y + height > area.y + area.height - 10) y = anchor.y - height - 12;
  y = Math.min(Math.max(y, area.y + 10), area.y + area.height - height - 10);

  const x = Math.min(Math.max(anchor.x + (anchor.width - width) / 2, area.x + 10),
    area.x + area.width - width - 10);

  help = new BrowserWindow({
    width,
    height,
    x: Math.round(x),
    y: Math.round(y),
    frame: false,
    resizable: true,
    minWidth: 380,
    minHeight: 260,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#1b1d21',
    icon: ICON,
    title: 'Sticky Notes - Help',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  help.setAlwaysOnTop(true, 'screen-saver');
  help.loadFile(path.join(__dirname, 'help.html'));
  help.once('ready-to-show', () => { help.show(); help.focus(); });
  help.on('closed', () => { help = null; pushState(); });
  pushState();
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

const senderNote = (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return {};
  for (const [id, w] of noteWins) if (w === win) return { id, win, data: noteData.get(id) };
  return { win };
};

ipcMain.handle('note:init', (event) => {
  const { data } = senderNote(event);
  return { data, palette: PALETTE };
});

ipcMain.on('note:patch', (event, patch) => {
  const { win, data } = senderNote(event);
  if (!data || !win || win.isDestroyed()) return;
  Object.assign(data, patch);
  if (patch.color) win.setBackgroundColor(patch.color);
  if ('pinned' in patch) win.setAlwaysOnTop(!!patch.pinned, 'floating');
  saveSoon();
});

ipcMain.on('note:delete', (event) => {
  const { win } = senderNote(event);
  if (win && !win.isDestroyed()) win.close();
});

ipcMain.on('note:new', (event) => {
  // Spawned from a note's own "+" button: cascade off that note and inherit its
  // size, so "one more like this one" lands where you expect.
  const { id, win } = senderNote(event);
  if (id && win && !win.isDestroyed()) {
    const b = win.getBounds();
    return createNote({ x: b.x + 28, y: b.y + 28, width: b.width, height: b.height },
      { focus: true });
  }
  return createNote({}, { focus: true });
});

// Custom resize: frameless windows only expose a couple of pixels of native
// resize border, so the note renders its own grips and streams screen-space
// deltas here.
ipcMain.on('resize:start', (event, edge) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  resizeAnchors.set(win.id, { edge, bounds: win.getBounds() });
});

ipcMain.on('resize:move', (event, { dx, dy }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  const anchor = resizeAnchors.get(win.id);
  if (!anchor) return;
  const { edge, bounds } = anchor;
  const next = { ...bounds };

  if (edge.includes('e')) next.width = Math.max(MIN_W, bounds.width + dx);
  if (edge.includes('s')) next.height = Math.max(MIN_H, bounds.height + dy);
  if (edge.includes('w')) {
    next.width = Math.max(MIN_W, bounds.width - dx);
    next.x = bounds.x + (bounds.width - next.width);
  }
  if (edge.includes('n')) {
    next.height = Math.max(MIN_H, bounds.height - dy);
    next.y = bounds.y + (bounds.height - next.height);
  }

  win.setBounds({
    x: Math.round(next.x), y: Math.round(next.y),
    width: Math.round(next.width), height: Math.round(next.height),
  });
});

ipcMain.on('resize:end', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  resizeAnchors.delete(win.id);
  const { id } = senderNote(event);
  if (id) Object.assign(noteData.get(id), win.getBounds());
  saveSoon();
});

ipcMain.on('app:toggle-hide', () => setNotesHidden(!notesHidden));
ipcMain.on('app:toggle-clickthrough', () => setClickThrough(!clickThrough));
ipcMain.on('app:hide-bar', () => {
  if (!bar || bar.isDestroyed()) return;
  barHidden = true;
  bar.hide();
});
ipcMain.on('app:quit', () => { quitting = true; saveNow(); app.quit(); });

ipcMain.on('app:toggle-help', toggleHelp);
ipcMain.on('app:close-help', closeHelp);
ipcMain.on('app:toggle-history', toggleHistory);
ipcMain.on('app:collapse-bar', (_event, on) => setBarCollapsed(!!on));

// ---- history --------------------------------------------------------------

ipcMain.handle('history:list', () => archive);

ipcMain.on('history:close', () => {
  if (historyWin && !historyWin.isDestroyed()) historyWin.close();
});

ipcMain.on('history:restore', (_event, key) => {
  const idx = archive.findIndex((e) => e.key === key);
  if (idx < 0) return;
  const [entry] = archive.splice(idx, 1);
  const { deletedAt, key: _k, ...seed } = entry;
  // Reuse the original id only if nothing live is holding it.
  createNote(noteWins.has(seed.id) ? { ...seed, id: undefined } : seed, { focus: true });
  saveSoon();
  pushHistory();
});

ipcMain.on('history:forget', (_event, key) => {
  const before = archive.length;
  archive = archive.filter((e) => e.key !== key);
  if (archive.length !== before) { saveSoon(); pushHistory(); }
});

ipcMain.on('history:clear', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Delete them', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Clear history',
    message: `Permanently delete all ${archive.length} note(s) in history?`,
    detail: 'This cannot be undone.',
  });
  if (response !== 0) return;
  archive = [];
  saveSoon();
  pushHistory();
});

// ---- images ---------------------------------------------------------------

function newImageFile(ext) {
  const safe = /^[a-z0-9]{1,5}$/i.test(ext) ? ext.toLowerCase() : 'png';
  const name = `img-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}.${safe}`;
  fs.mkdirSync(imagesDir(), { recursive: true });
  return path.join(imagesDir(), name);
}

// Images live as files beside the store rather than as base64 inside it - a
// couple of screenshots would otherwise turn notes.json into megabytes that get
// rewritten on every keystroke.
ipcMain.handle('image:save', (_event, { bytes, ext }) => {
  try {
    const file = newImageFile(ext);
    fs.writeFileSync(file, Buffer.from(bytes));
    return pathToFileURL(file).href;
  } catch (err) {
    console.error('[sticky] could not save pasted image:', err);
    return null;
  }
});

ipcMain.handle('image:choose', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: 'Add a picture',
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (res.canceled) return [];
  return res.filePaths.map((src) => {
    try {
      const dest = newImageFile(path.extname(src).slice(1));
      fs.copyFileSync(src, dest);
      return pathToFileURL(dest).href;
    } catch (err) {
      console.error('[sticky] could not copy image:', err);
      return null;
    }
  }).filter(Boolean);
});

/** Drop image files no live note or archived note refers to any more. */
function gcImages() {
  try {
    if (!fs.existsSync(imagesDir())) return;
    const used = new Set();
    const scan = (html) => {
      const re = /img-[A-Za-z0-9._-]+/g;
      let m;
      while ((m = re.exec(html || ''))) used.add(m[0]);
    };
    [...noteData.values(), ...archive].forEach((n) => scan(n.html));

    // Only sweep files older than a day, so an image written moments ago can
    // never be collected before its note has been saved.
    const cutoff = Date.now() - 24 * 3600 * 1000;
    for (const name of fs.readdirSync(imagesDir())) {
      if (used.has(name)) continue;
      const file = path.join(imagesDir(), name);
      if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
    }
  } catch (err) {
    console.error('[sticky] image cleanup skipped:', err);
  }
}

// A native menu rather than an in-page dropdown: a note window can be as small
// as 190x130, and an OS menu is free to spill outside those bounds.
ipcMain.on('timer:pick', (event, { durationMs } = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;

  const send = (channel, payload) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, payload);
  };

  const template = DURATIONS.map((min) => ({
    label: durationLabel(min),
    type: 'checkbox',
    checked: durationMs === min * 60000,
    click: () => send('timer:set', min * 60000),
  }));
  template.push(
    { type: 'separator' },
    { label: 'Custom…', click: () => send('timer:custom') },
  );

  Menu.buildFromTemplate(template).popup({ window: win });
});

ipcMain.on('timer:done', (event, { label } = {}) => {
  if (Notification.isSupported()) {
    new Notification({
      title: "Time's up",
      body: label ? `${label} finished.` : 'Your timer finished.',
      urgency: 'critical',
    }).show();
  }

  const { id, win } = senderNote(event);
  if (id && win && !win.isDestroyed()) {
    // A note timer firing is worth interrupting for: if notes were hidden,
    // bring them back, and float the one that fired above its siblings.
    if (notesHidden) setNotesHidden(false);
    win.showInactive();
    win.moveTop();
    return;
  }

  if (bar && !bar.isDestroyed()) {
    if (barHidden) { barHidden = false; bar.show(); }
    bar.flashFrame(true);
    bar.setAlwaysOnTop(true, 'screen-saver');
    setTimeout(() => bar && !bar.isDestroyed() && bar.flashFrame(false), 4000);
  }
});

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (bar && !bar.isDestroyed()) { barHidden = false; bar.show(); bar.focus(); }
  });

  app.whenReady().then(() => {
    const store = loadStore();
    clickThrough = false; // always start interactive; the saved flag is informational
    archive = Array.isArray(store.archive) ? store.archive : [];
    createBar(store.bar, store.barCollapsed);

    if (store.notes.length) {
      store.notes.forEach((n) => createNote(n));
    } else {
      createNote({
        text: 'Welcome 👋\n\nForgot a hotkey? Press Ctrl+Alt+/ or click ? on the bar.\n\nCtrl+Alt+M  new note\nCtrl+Alt+H  hide / show all\nCtrl+Alt+T  click-through\nCtrl+Alt+B  show this bar\nCtrl+Alt+D  history (restore deleted)\n\nDrag the top strip to move.\nDrag any edge or the corner to resize.\n⏱ gives this note its own timer.\n＋ makes another note.',
      });
    }

    if (store.clickThrough) setClickThrough(true);

    const shortcuts = {
      [HOTKEYS.newNote]: () => createNote({}, { focus: true }),
      [HOTKEYS.toggleHide]: () => setNotesHidden(!notesHidden),
      [HOTKEYS.clickThrough]: () => setClickThrough(!clickThrough),
      [HOTKEYS.toggleBar]: () => {
        if (!bar || bar.isDestroyed()) return;
        barHidden = !barHidden;
        if (barHidden) bar.hide();
        else { bar.show(); bar.focus(); }
      },
      [HOTKEYS.help]: toggleHelp,
      // Reachable even when the bar is collapsed or hidden.
      [HOTKEYS.history]: toggleHistory,
    };
    for (const [accel, fn] of Object.entries(shortcuts)) {
      if (!globalShortcut.register(accel, fn)) {
        console.warn(`[sticky] hotkey already taken by another app: ${accel}`);
      }
    }

    app.on('activate', () => {
      if (bar && !bar.isDestroyed()) bar.show();
    });

    gcImages();
  });

  // Notes and the bar are all frameless helpers - closing them must not quit.
  app.on('window-all-closed', () => app.quit());
  // Flip `quitting` before any window closes, so the per-window 'closed'
  // handlers know not to treat a shutdown as a pile of deletions.
  app.on('before-quit', () => { quitting = true; saveNow(); });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); saveNow(); });
}
