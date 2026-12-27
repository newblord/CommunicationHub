// Calendar reminders: a small always-on-top window in the bottom-right corner (like Outlook's
// reminders) that stays until each reminder is joined, opened, snoozed or dismissed.
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');

const WIDTH = 460;
const HEAD = 52;      // window header height (px)
const ROW = 112;      // one reminder card
const MAX_ROWS = 3;   // beyond this the list scrolls
const MARGIN = 16;

let rwin = null;
let deps = null;      // { icon, joinMeet(url), openEvent(key) }
const items = new Map();   // key -> reminder
const snoozed = new Map(); // key -> timeout, replaced as the time gets closer
let chime = false;
let pendingMove = false;
let accent = '#3b6ef5';
let text = null; // { css, scale }: the font and text size from Settings
let position = 'bottom-right'; // from Settings: bottom-right | bottom-left | center | top-right | top-left

function clean(r) {
  const s = (v, n) => String(v ?? '').slice(0, n);
  const start = Date.parse(r?.start);
  const end = Date.parse(r?.end);
  const link = s(r?.meetLink, 300);
  return {
    key: s(r?.key, 300),
    title: s(r?.title, 200) || '(No title)',
    start: Number.isFinite(start) ? new Date(start).toISOString() : new Date().toISOString(),
    end: Number.isFinite(end) ? new Date(end).toISOString() : null,
    location: s(r?.location, 200),
    calendar: s(r?.calendar, 100),
    color: /^#[0-9a-f]{3,8}$/i.test(r?.color) ? r.color : '#3b6ef5',
    meetLink: /^https:\/\/meet\.google\.com\/[\w\-?=&.%/]*$/i.test(link) ? link : '',
  };
}

// Open on the monitor the user is working on (where the mouse pointer is), not always the primary one.
let displayId = null;
function targetDisplay() {
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === displayId) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
}

function bounds(count) {
  const area = targetDisplay().workArea;
  const grow = Math.max(1, text?.scale || 1); // larger text needs a larger window
  const width = Math.round(WIDTH * grow);
  const height = Math.ceil((HEAD + Math.min(count, MAX_ROWS) * ROW) * grow) + 8 + 2; // + list padding + 1px border top/bottom
  const left = area.x + MARGIN;
  const right = area.x + area.width - width - MARGIN;
  const top = area.y + MARGIN;
  const bottom = area.y + area.height - height - MARGIN;
  const spots = {
    'bottom-right': [right, bottom],
    'bottom-left': [left, bottom],
    'top-right': [right, top],
    'top-left': [left, top],
    center: [Math.round(area.x + (area.width - width) / 2), Math.round(area.y + (area.height - height) / 2)],
  };
  const [x, y] = spots[position] || spots['bottom-right'];
  return { width, height, x, y };
}

function ensureWindow() {
  // Each new reminder appears on the screen the user is on now; resizes in between stay put.
  if (pendingMove) {
    displayId = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id;
    pendingMove = false;
  }
  if (rwin) {
    rwin.setBounds(bounds(items.size));
    if (!rwin.isVisible()) rwin.showInactive();
    rwin.moveTop();
    rwin.flashFrame(true);
    return;
  }
  rwin = new BrowserWindow({
    ...bounds(items.size),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    show: false,
    title: 'Communication Hub – Reminders',
    icon: deps.icon,
    backgroundColor: require('electron').nativeTheme.shouldUseDarkColors ? '#202c3b' : '#f1f4f8',
    webPreferences: {
      preload: path.join(__dirname, '..', 'reminder-preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required', // so the chime can play before any click
    },
  });
  rwin.setAlwaysOnTop(true, 'pop-up-menu');
  rwin.loadFile(path.join(__dirname, '..', 'renderer', 'reminder.html'));
  // Show without stealing the keyboard from whatever the user is typing in; flash the taskbar button.
  rwin.once('ready-to-show', () => { rwin.showInactive(); rwin.flashFrame(true); });
  rwin.webContents.on('will-navigate', (e) => e.preventDefault());
  rwin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  rwin.on('focus', () => rwin && rwin.flashFrame(false));
  // Reminders stay on screen until the user acts on one: undo minimize / "Show desktop" / hiding.
  const keepVisible = () => setTimeout(() => {
    if (!rwin || !items.size) return;
    if (rwin.isMinimized()) rwin.restore();
    if (!rwin.isVisible()) rwin.showInactive();
    rwin.setAlwaysOnTop(true, 'pop-up-menu');
    rwin.moveTop();
  }, 150);
  rwin.on('minimize', keepVisible);
  rwin.on('hide', keepVisible);
  rwin.on('blur', () => rwin && rwin.moveTop());
  // If the page inside ever crashes, reload it rather than leave a blank box.
  rwin.webContents.on('render-process-gone', () => rwin && rwin.webContents.reload());
  rwin.on('closed', () => { rwin = null; items.clear(); }); // closing the window (Alt+F4) dismisses all
}

function push() {
  if (!items.size) { if (rwin) rwin.destroy(); return; }
  ensureWindow();
  if (!rwin.webContents.isLoading()) {
    rwin.webContents.send('reminders', { list: [...items.values()], chime, accent, text });
    chime = false;
  }
}

/** The accent color from Settings; the pop-up's header and buttons use it. */
function setAccent(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color) || color === accent) return;
  accent = color;
  if (rwin && items.size && !rwin.webContents.isLoading()) rwin.webContents.send('reminders', { list: [...items.values()], chime: false, accent, text });
}

/** The font and text size from Settings. An open pop-up changes right away. */
function setText(t) {
  if (!t || (t.css === text?.css && t.scale === text?.scale)) return;
  text = t;
  if (rwin && items.size) push();
}

/** Where the pop-up opens (Settings → Notifications). An open pop-up moves there right away. */
function setPosition(p) {
  if (!['bottom-right', 'bottom-left', 'center', 'top-right', 'top-left'].includes(p) || p === position) return;
  position = p;
  if (rwin && items.size) rwin.setBounds(bounds(items.size));
}

function add(reminder, { silent } = {}) {
  const r = clean(reminder);
  if (!r.key) return { ok: false };
  clearTimeout(snoozed.get(r.key));
  snoozed.delete(r.key);
  items.set(r.key, r);
  pendingMove = true;
  if (!silent) chime = true;
  push();
  return { ok: true };
}

/** Shows r again at a time. Looks at the clock every minute, since one long timer runs late after the PC sleeps
    and can't cover an event that is weeks away. */
function wakeAt(r, time) {
  const left = time - Date.now();
  if (left <= 0) { snoozed.delete(r.key); add(r); return; }
  snoozed.set(r.key, setTimeout(() => wakeAt(r, time), Math.min(left, 60000)));
}

function act(key, action, minutes) {
  if (action === 'dismissAll') {
    items.clear();
    push();
    return;
  }
  const r = items.get(key);
  if (!r) return;
  items.delete(key);
  if (action === 'join' && r.meetLink) deps.joinMeet(r.meetLink);
  else if (action === 'open') deps.openEvent(r.key);
  else if (action === 'snooze') {
    // 'start' waits until the event begins; otherwise a number of minutes from now.
    if (minutes === 'start') wakeAt(r, Date.parse(r.start));
    else wakeAt(r, Date.now() + Math.min(Math.max(Number(minutes) || 5, 1), 24 * 60) * 60000);
  }
  push();
}

function clearAll() {
  for (const t of snoozed.values()) clearTimeout(t);
  snoozed.clear();
  items.clear();
  push();
}

function init(d) {
  deps = d;
  // Monitor unplugged, resolution or taskbar changed: move back into the visible corner.
  const reposition = () => { if (rwin && items.size) rwin.setBounds(bounds(items.size)); };
  screen.on('display-metrics-changed', reposition);
  screen.on('display-removed', reposition);
  screen.on('display-added', reposition);
  const fromPopup = (e) => rwin && e.sender === rwin.webContents;
  ipcMain.on('reminder:ready', (e) => {
    if (!fromPopup(e)) return;
    e.sender.send('reminders', { list: [...items.values()], chime, accent, text });
    chime = false;
  });
  ipcMain.on('reminder:action', (e, a) => {
    if (fromPopup(e)) act(String(a?.key ?? ''), String(a?.action ?? ''), a?.minutes);
  });
}

module.exports = { init, add, clearAll, setAccent, setText, setPosition, act, count: () => items.size, window: () => rwin }; // act/count/window: self-test only
