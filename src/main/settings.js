// App-wide settings, kept by the main process in userData/settings.json. That folder belongs to the
// user, not the install, so the choices survive restarts, reinstalls and upgrades.
//   theme:            'system' (follow Windows, the default) | 'light' | 'dark'
//   accent:           one of ACCENTS
//   font, textSize:   the ids of one of FONTS and one of TEXT_SIZES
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
// Fonts that come with Windows, so there is nothing to download.
const FONTS = [
  { id: 'segoe', name: 'Segoe UI', css: '"Segoe UI", system-ui, sans-serif' },
  { id: 'arial', name: 'Arial', css: 'Arial, sans-serif' },
  { id: 'calibri', name: 'Calibri', css: 'Calibri, "Segoe UI", sans-serif' },
  { id: 'verdana', name: 'Verdana', css: 'Verdana, sans-serif' },
  { id: 'georgia', name: 'Georgia', css: 'Georgia, serif' },
  { id: 'times', name: 'Times New Roman', css: '"Times New Roman", serif' },
  { id: 'comic', name: 'Comic Sans', css: '"Comic Sans MS", "Segoe UI", sans-serif' },
];
const TEXT_SIZES = [
  { id: 'small', name: 'Small', scale: 0.9 },
  { id: 'normal', name: 'Normal', scale: 1 },
  { id: 'large', name: 'Large', scale: 1.15 },
  { id: 'xlarge', name: 'Extra large', scale: 1.3 },
];
const POSITIONS = ['bottom-right', 'bottom-left', 'center', 'top-right', 'top-left'];
const NOTIFY_KEYS = ['mail', 'chat', 'calendar', 'sound'];
const DEFAULTS = {
  theme: 'system',
  accent: ACCENTS[0],
  font: 'segoe',
  textSize: 'normal',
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
  if (FONTS.some((f) => f.id === v?.font)) current.font = v.font;
  if (TEXT_SIZES.some((t) => t.id === v?.textSize)) current.textSize = v.textSize;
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
  const text = { css: FONTS.find((f) => f.id === current.font).css, scale: TEXT_SIZES.find((t) => t.id === current.textSize).scale };
  return { ...structuredClone(current), text, fonts: FONTS, textSizes: TEXT_SIZES, notifySaved, dark: nativeTheme.shouldUseDarkColors, accents: ACCENTS, positions: POSITIONS };
}

function set(patch) {
  merge(patch);
  if (patch?.notify) notifySaved = true;
  nativeTheme.themeSource = current.theme;
  // Write to a temporary file, then swap it in, so a crash mid-write can't leave a broken file.
  try {
    const out = { theme: current.theme, accent: current.accent, font: current.font, textSize: current.textSize, reminderPosition: current.reminderPosition, showImages: current.showImages, mailPanels: current.mailPanels, chatPanels: current.chatPanels, zoom: current.zoom };
    if (notifySaved) out.notify = current.notify;
    const tmp = `${file()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
    fs.renameSync(tmp, file());
  } catch (err) { console.error('Could not save settings:', err); }
  return get();
}

module.exports = { load, get, set, ACCENTS, POSITIONS };
