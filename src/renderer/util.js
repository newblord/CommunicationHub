'use strict';
/* Shared helpers for the renderer. Loaded first; everything here is global. */

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CHAT = 'https://chat.googleapis.com/v1';
const CAL = 'https://www.googleapis.com/calendar/v3';
const MEET = 'https://meet.googleapis.com/v2';
const PEOPLE = 'https://people.googleapis.com/v1';

const $ = (sel, root = document) => root.querySelector(sel);

/** h('div', { class: 'x', onclick: fn }, child, 'text', ...) */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

const ICONS = {
  blank: '',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14a4.2 4.2 0 0 0 7 0M9 9.5v.1M15 9.5v.1"/>',
  thread: '<path d="M4 4h16v12H9l-5 4z"/><path d="M8 8h8M8 12h5"/>',
  quote: '<path d="M5 6v12M9 8h11M9 12h11M9 16h6"/>',
  tack: '<path d="M9 3h6l-1 7 4 4H6l4-4zM12 14v7"/>',
  mute: '<path d="M6 8a6 6 0 0 1 9.5-4.9M18 9c0 6 3 8 3 8H8M4 17s2-1.4 2.700-4.500M10 21h4M3 3l18 18"/>',
  home: '<path d="m4 11 8-7 8 7v9h-5v-6H9v6H4z"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5.500a2.500 2.500 0 0 0 5 0V12a9 9 0 1 0-3.500 7.100"/>',
  up: '<path d="m6 15 6-6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  format: '<path d="M6 18 11 5h2l5 13M8 13.500h8"/>',
  bold: '<path d="M7 5h6a3.500 3.500 0 0 1 0 7H7zM7 12h7a3.500 3.500 0 0 1 0 7H7z"/>',
  italic: '<path d="M10 5h7M7 19h7M14 5l-4 14"/>',
  strike: '<path d="M4 12h16M16.500 7.500C16 5.500 14 5 12 5c-2.500 0-4.500 1-4.500 3.500M7.500 16c.5 2 2.500 3 4.500 3 2.500 0 4.500-1 4.500-3.500"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11M4 6v.1M4 12v.1M4 18v.1"/>',
  mail: '<path d="M3 6h18v12H3z"/><path d="m3 7 9 6 9-6"/>',
  phone: '<path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3z"/>',
  inbox: '<path d="M3 13h5l1.5 3h5l1.5-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z"/>',
  send: '<path d="M4 12 20 4l-6 16-3-7z"/><path d="m11 13 9-9"/>',
  draft: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  all: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  spam: '<path d="M12 3 3 19h18z"/><path d="M12 10v4M12 17v.01"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  label: '<path d="M3 12V4h8l10 10-7 7z"/><circle cx="7.5" cy="8.5" r="1"/>',
  archive: '<path d="M3 4h18v4H3z"/><path d="M5 8v12h14V8M10 12h4"/>',
  reply: '<path d="M10 8 4 13l6 5"/><path d="M4 13h10a6 6 0 0 1 6 6"/>',
  replyAll: '<path d="M8 8 3 13l5 5"/><path d="M13 8l-5 5 5 5"/><path d="M8 13h6a6 6 0 0 1 6 6"/>',
  forward: '<path d="m14 8 6 5-6 5"/><path d="M20 13H10a6 6 0 0 0-6 6"/>',
  unread: '<path d="M3 6h18v12H3z"/><path d="m3 7 9 6 9-6"/><circle cx="19" cy="6" r="3" fill="currentColor"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  gif: '<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M9.5 10a2 2 0 1 0 0 4v-2H8.7M12.8 9.8v4.4M15.6 14.2V9.8h2.6M15.6 12h2"/>',
  clip: '<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V4H4v12h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 4v12M6 10l6 6 6-6M4 20h16"/>',
  restore: '<path d="M4 12a8 8 0 1 0 2.3-5.7"/><path d="M4 4v5h5"/>',
  logout: '<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4M6 12h10"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18c1.1 0 1.7-.8 1.7-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.7-1.7H16a5 5 0 0 0 5-5c0-4-4-7.2-9-7.2z"/><circle cx="7.5" cy="11.5" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
  text: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v6H4V6h6"/>',
};

function icon(name, cls = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `ic ${cls}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

/** Google writes and reads formatted messages in one of two ways, and picks Markdown for some projects. This app
    uses Google Chat's own (*bold*, <users/123>), so every request with message text says so. */
function withMarkup(method, url, opts) {
  const markupSyntax = 'MARKUP_SYNTAX_CHAT';
  const path = url.startsWith(`${CHAT}/`) ? url.slice(CHAT.length + 1) : '';
  if (path === 'spaces/-/messages:search') return { ...opts, body: { ...opts.body, markupSyntax } };
  if (!/^spaces\/[^/]+\/messages(\/[^/]+)?$/.test(path)) return opts;
  if (method === 'GET') return { ...opts, query: { ...opts.query, markupSyntax } };
  return opts.body?.text ? { ...opts, body: { ...opts.body, markupSyntax } } : opts;
}

/** Calls a Google API through the main process. Throws on failure. */
async function api(method, url, opts = {}) {
  // Tied to the account on screen: after switching accounts, late replies for the old one are refused.
  const accountId = opts.accountId || (typeof App !== 'undefined' ? App.userId : null);
  opts = withMarkup(method, url, opts);
  const r = await hub.api({ method, url, query: opts.query, body: opts.body, accountId });
  if (!r.ok) {
    const err = new Error(r.message || 'Request failed');
    err.status = r.status;
    err.reason = r.reason;
    throw err;
  }
  // The answer to a sent message can come back as Markdown. What was sent is the same text in Chat's own markup.
  if (opts.body?.markupSyntax && opts.body.text && r.data?.formattedText) r.data.formattedText = opts.body.text;
  return r.data;
}

/** Runs fn over items with at most `limit` in flight. Failed items become { __error }. */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { __error: e }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const ok = (x) => x && !x.__error;

// ---------- formatting ----------

function sameDay(a, b) { return a.toDateString() === b.toDateString(); }

function fmtShort(value) {
  const d = new Date(value), now = new Date();
  if (sameDay(d, now)) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return d.toLocaleDateString();
}
const fmtLong = (value) => new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const fmtTime = (value) => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function fmtDay(value) {
  const d = new Date(value), now = new Date();
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (sameDay(d, now)) return 'Today';
  if (sameDay(d, tomorrow)) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
}

function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

function decodeEntities(s) {
  const ta = document.createElement('textarea');
  ta.innerHTML = s || '';
  return ta.value;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/gi;

/** Plain text -> DOM fragment with clickable links (opened in the browser). */
function linkify(text) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of String(text || '').matchAll(URL_RE)) {
    frag.append(text.slice(last, m.index), h('a', { href: m[0], 'data-ext': '' }, m[0]));
    last = m.index + m[0].length;
  }
  frag.append(String(text || '').slice(last));
  return frag;
}

/** Plain text -> escaped HTML with links (for the email iframe). */
function linkifyHtml(text) {
  return escapeHtml(text).replace(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/gi, (u) => `<a href="${u}">${u}</a>`);
}

// ---------- email addresses ----------

function parseAddress(s) {
  const str = String(s || '').trim();
  const m = str.match(/^(.*?)\s*<([^>]+)>$/);
  if (m) return { name: m[1].replace(/^"|"$/g, '').trim(), email: m[2].trim() };
  return { name: '', email: str };
}

function splitAddresses(list) {
  const out = [];
  let cur = '', quoted = false, angled = false;
  for (const ch of String(list || '')) {
    if (ch === '"') quoted = !quoted;
    if (ch === '<') angled = true;
    if (ch === '>') angled = false;
    if ((ch === ',' || ch === ';') && !quoted && !angled) { if (cur.trim()) out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ---------- base64url ----------

function b64urlToBytes(s) {
  const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeText(data, charset) {
  const bytes = b64urlToBytes(data);
  try { return new TextDecoder(charset || 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}

const b64urlToDataUri = (data, mime) => `data:${mime};base64,${String(data).replace(/-/g, '+').replace(/_/g, '/')}`;

// ---------- UI bits ----------

function colorFor(s) {
  let hash = 0;
  for (const ch of String(s || '')) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(hash) % 360} 45% 52%)`;
}

function initials(name) {
  return String(name || '?').replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
    .slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

function avatar(name, photo, size = 32) {
  const el = h('span', {
    class: 'avatar',
    style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px;background:${colorFor(name)}`,
  }, initials(name));
  if (photo) {
    const img = h('img', { src: photo, alt: '', referrerpolicy: 'no-referrer' });
    img.onerror = () => img.remove();
    el.append(img);
  }
  return el;
}

const spinner = () => h('div', { class: 'loading' }, h('div', { class: 'spinner' }));

function emptyState(iconName, text) {
  return h('div', { class: 'empty' }, icon(iconName, 'empty-ic'), h('p', {}, text));
}

function errorState(message, retry) {
  return h('div', { class: 'empty error-state' },
    h('p', {}, message),
    retry ? h('button', { class: 'btn', onclick: retry }, 'Try again') : null);
}

/** The line between two panels: drag it, use the arrow keys, or double-click for the normal width.
    p: { min, max, normal, label }. left: the panel is to the right of the line, so it grows leftwards. */
function panelDivider(p, { root, width, resize, save, left = false }) {
  const dir = left ? -1 : 1;
  const el = h('div', {
    class: 'divider', role: 'separator', tabindex: '0', title: 'Drag to resize. Double-click to reset.',
    'aria-orientation': 'vertical', 'aria-label': p.label, 'aria-valuemin': p.min, 'aria-valuemax': p.max,
  });
  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, width: width(), moved: false };
    el.setPointerCapture(e.pointerId);
    root.classList.add('resizing');
  });
  const follow = (e) => {
    if (!drag || (!drag.moved && e.clientX === drag.x)) return;
    drag.moved = true;
    resize(drag.width + dir * (e.clientX - drag.x) / (root.currentCSSZoom || 1)); // the mouse moves in unzoomed pixels
  };
  el.addEventListener('pointermove', follow);
  el.addEventListener('pointerup', follow); // end exactly where the button was released
  el.addEventListener('lostpointercapture', () => {
    if (drag?.moved) save();
    drag = null;
    root.classList.remove('resizing');
  });
  el.addEventListener('dblclick', () => { resize(p.normal); save(); });
  el.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    resize(width() + dir * step);
    save();
  });
  return el;
}

function toast(message, { error = false, action } = {}) {
  const el = h('div', { class: `toast${error ? ' toast-error' : ''}` }, h('span', {}, message),
    action ? h('button', { class: 'link-btn', onclick: () => { action.run(); el.remove(); } }, action.label) : null);
  $('#toasts').append(el);
  setTimeout(() => el.remove(), error ? 7000 : 4000);
}

// ---------- notifications (shown natively by the main process) ----------

const NOTIFY_KINDS = [
  { id: 'mail', label: 'New mail' },
  { id: 'chat', label: 'Chat messages' },
  { id: 'calendar', label: 'Event reminders' },
];
/** The latest app settings from the main process, for code that needs them right away. */
let appSettings = {};
hub.settings.onChanged((s) => { appSettings = s; });
async function updateSetting(patch) {
  appSettings = await hub.settings.set(patch);
  return appSettings;
}

// The switches live in the app's settings file (main process), so they survive restarts and upgrades.
const NotifyPrefs = {
  defaults: { mail: true, chat: true, calendar: true, sound: true },
  cache: null,
  /** Call once at startup. Moves switches saved by older versions (in page storage) into the settings file. */
  async load() {
    let s = await hub.settings.get();
    appSettings = s;
    if (!s.notifySaved) {
      let legacy = null;
      try { legacy = JSON.parse(localStorage.getItem('notify-prefs') || 'null'); } catch { /* ignore */ }
      if (legacy) s = appSettings = await hub.settings.set({ notify: legacy });
    }
    this.cache = { ...this.defaults, ...s.notify };
  },
  get() { return { ...this.defaults, ...this.cache }; },
  set(key, value) {
    this.cache = { ...this.get(), [key]: value };
    hub.settings.set({ notify: this.cache });
  },
};

const notifyHandlers = new Map(); // notification id -> click handler
let notifyCounter = 0;

/** kind: 'mail' | 'chat' | 'calendar' | 'test' — respects the user's notification settings. */
async function notify(kind, title, body, onClick) {
  const prefs = NotifyPrefs.get();
  if (kind !== 'test' && !prefs[kind]) return { ok: false, error: 'off' };
  const id = `n${Date.now()}-${notifyCounter++}`;
  if (onClick) {
    notifyHandlers.set(id, onClick);
    if (notifyHandlers.size > 50) notifyHandlers.delete(notifyHandlers.keys().next().value);
  }
  return hub.notify({ id, title, body, silent: !prefs.sound });
}

hub.onNotificationClick((id) => {
  const fn = notifyHandlers.get(id);
  notifyHandlers.delete(id);
  if (fn) fn();
});

/** Friendlier text for common Google API errors. */
function explainError(err, apiName) {
  if (err.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(err.message)) {
    return `The ${apiName} isn't turned on in your Google Cloud project. Enable it in the console, then try again.`;
  }
  if (err.status === 403) return `Google refused access: ${err.message}`;
  return err.message;
}
