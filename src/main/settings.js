// App-wide settings, kept by the main process in userData/settings.json. That folder belongs to the
// user, not the install, so the choices survive restarts, reinstalls and upgrades.
//   theme:            'system' (follow Windows, the default) | 'light' | 'dark'
//   accent:           one of ACCENTS
//   notify:           { mail, chat, calendar, sound } on/off switches
//   reminderPosition: where the event reminder pop-up opens on screen
//   showImages:       load pictures from the web in emails without asking (never in Spam)
//   mailPanels:       { folders, list } widths in pixels, set by dragging the dividers in Mail
//   chatPanels:       { spaces, side } the same, for the conversation list and side panel in Chat
//   zoom:             { mail, chat } zoom of each view, in percent
const { app, nativeTheme } = require('electron');
const fs = require('fs');
const path = require('path');

const THEMES = ['system', 'light', 'dark'];
const ACCENTS = ['#3b6ef5', '#7c4dff', '#0f9d8a', '#1e8e3e', '#e8710a', '#d81b60'];
const POSITIONS = ['bottom-right', 'bottom-left', 'center', 'top-right', 'top-left'];
const NOTIFY_KEYS = ['mail', 'chat', 'calendar', 'sound'];
const DEFAULTS = {
  theme: 'system',
  accent: ACCENTS[0],
  notify: { mail: true, chat: true, calendar: true, sound: true },
  reminderPosition: 'bottom-right',
  showImages: true,
  mailPanels: { folders: 210, list: 380 },
  chatPanels: { spaces: 290, side: 360 },
  zoom: { mail: 100, chat: 100 },
};

let current = structuredClone(DEFAULTS);
let notifySaved = false; // false until the switches have been saved here (older versions kept them in the page)
const file = () => path.join(app.getPath('userData'), 'settings.json');

function load() {
  current = structuredClone(DEFAULTS);
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8').replace(/^﻿/, ''));
    merge(raw);
    notifySaved = !!raw?.notify;
  } catch { /* first run, or an unreadable file: defaults */ }
  nativeTheme.themeSource = current.theme;
  return get();
}

// Only known keys and values get through; anything else keeps its current value.
function merge(v) {
  if (THEMES.includes(v?.theme)) current.theme = v.theme;
  if (ACCENTS.includes(String(v?.accent).toLowerCase())) current.accent = String(v.accent).toLowerCase();
  if (POSITIONS.includes(v?.reminderPosition)) current.reminderPosition = v.reminderPosition;
  if (typeof v?.showImages === 'boolean') current.showImages = v.showImages;
  for (const view of ['mailPanels', 'chatPanels']) {
    for (const k of Object.keys(DEFAULTS[view])) {
      const w = v?.[view]?.[k];
      if (Number.isFinite(w) && w >= 100 && w <= 2000) current[view][k] = Math.round(w);
    }
  }
  for (const k of Object.keys(DEFAULTS.zoom)) {
    const z = v?.zoom?.[k];
    if (Number.isFinite(z) && z >= 50 && z <= 200) current.zoom[k] = Math.round(z);
  }
  if (v?.notify && typeof v.notify === 'object') {
    for (const k of NOTIFY_KEYS) if (typeof v.notify[k] === 'boolean') current.notify[k] = v.notify[k];
  }
}

function get() {
  return { ...structuredClone(current), notifySaved, dark: nativeTheme.shouldUseDarkColors, accents: ACCENTS, positions: POSITIONS };
}

function set(patch) {
  merge(patch);
  if (patch?.notify) notifySaved = true;
  nativeTheme.themeSource = current.theme;
  // Write to a temporary file, then swap it in, so a crash mid-write can't leave a broken file.
  try {
    const out = { theme: current.theme, accent: current.accent, reminderPosition: current.reminderPosition, showImages: current.showImages, mailPanels: current.mailPanels, chatPanels: current.chatPanels, zoom: current.zoom };
    if (notifySaved) out.notify = current.notify;
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, file());
  } catch (err) { console.error('Could not save settings:', err); }
  return get();
}

module.exports = { load, get, set, ACCENTS, POSITIONS };
