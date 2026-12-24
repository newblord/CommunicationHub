// Opens Google Meet calls in a window of their own, with no tabs or address bar.
// The window belongs to your default browser (Chrome, Edge or Brave): Google doesn't allow signing in inside
// other apps' windows, and in your browser you're signed in already, with the camera and microphone allowed.
const path = require('path');
const { spawn } = require('child_process');
const { app, shell } = require('electron');

const APP_WINDOWS = ['chrome.exe', 'msedge.exe', 'brave.exe']; // browsers that can open a page as its own window

function isMeeting(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && u.hostname === 'meet.google.com';
  } catch { return false; }
}

async function open(url) {
  const address = new URL(String(url)).href;
  let exe = '';
  try { exe = (await app.getApplicationInfoForProtocol('https://')).path || ''; } catch { /* no default browser set */ }
  if (!APP_WINDOWS.includes(path.basename(exe).toLowerCase())) { shell.openExternal(address); return; }
  // The size counts only the first time: after that the browser remembers how you left the window.
  const child = spawn(exe, [`--app=${address}`, '--window-size=1200,800'], { detached: true, stdio: 'ignore' });
  child.once('error', () => shell.openExternal(address));
  child.unref();
}

module.exports = { isMeeting, open };
