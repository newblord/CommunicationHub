const {
  app, BrowserWindow, ipcMain, shell, Menu, Tray, nativeImage, dialog, Notification, nativeTheme,
} = require('electron');

// Self-test switches (README → Self-tests) only work when run from source. The installed app
// ignores them, so nobody can start it in a test mode that adds stand-in accounts or saves screenshots.
const TEST_SWITCHES = ['SMOKE_TEST', 'NOTIFY_TEST', 'REMINDER_TEST', 'PREVIEW_TEST', 'POSITION_TEST', 'SETTINGS_TEST',
  'MAIL_TEST', 'MAIL_INDEX', 'MULTI_TEST', 'SHOT', 'BG_TEST'];
if (app.isPackaged) for (const name of TEST_SWITCHES) delete process.env[name];
const fs = require('fs');
const path = require('path');
const auth = require('./auth');
const google = require('./google');
const mail = require('./mail');
const chat = require('./chat');
const gifs = require('./gifs');
const meeting = require('./meeting');
const reminders = require('./reminders');
const settings = require('./settings');
const background = require('./background');

const APP_ID = 'com.commshub.app'; // must match build.appId in package.json
const ROOT = path.join(__dirname, '..', '..');
const ICON = path.join(ROOT, 'assets', 'icon.png');
const ICON_UNREAD = path.join(ROOT, 'assets', 'icon-unread.png');
const START_HIDDEN = process.argv.includes('--hidden'); // launched at Windows sign-in
const LOGIN_SIZE = { width: 440, height: 600 };
const APP_SIZE = { width: 1320, height: 860 };
const VIEW_NAMES = { mail: 'Mail', chat: 'Chat', calendar: 'Calendar', meet: 'Meet' };

// ---------- notifications ----------

const liveNotifications = new Map(); // keep references so Windows click events still arrive

/** onClick (main process only): run instead of telling the window which notification was clicked. */
function showNotification({ id, title, body, silent }, onClick) {
  if (!Notification.isSupported()) return { ok: false, error: 'Notifications are not supported on this system.' };
  const note = new Notification({
    title: String(title || 'Communication Hub').slice(0, 200),
    body: String(body || '').slice(0, 500),
    icon: ICON,
    silent: !!silent,
  });
  liveNotifications.set(id, note);
  note.on('click', () => {
    liveNotifications.delete(id);
    if (onClick) { onClick(); return; }
    showWindow();
    if (win) win.webContents.send('notification-click', id);
  });
  note.on('close', () => liveNotifications.delete(id));
  // Report what Windows actually did: 'show' means it accepted the toast, 'failed' means it refused.
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: true, unconfirmed: true }), 4000);
    note.once('show', () => { clearTimeout(timer); resolve({ ok: true }); });
    note.once('failed', (_e, err) => {
      clearTimeout(timer);
      console.error('Notification failed:', err);
      liveNotifications.delete(id);
      resolve({ ok: false, error: String(err || 'Windows refused the notification') });
    });
    note.show();
  });
}

// Windows only shows notifications for apps that have a Start-menu shortcut carrying their app ID.
// The installer creates one; when running from source we add a "Communication Hub (dev)" shortcut ourselves.
function ensureDevShortcut() {
  if (app.isPackaged || process.platform !== 'win32') return;
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const lnk = path.join(programs, 'Communication Hub (dev).lnk');
  try { fs.unlinkSync(path.join(programs, `${OLD_NAME} (dev).lnk`)); } catch { /* not there */ }
  try {
    shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', {
      target: process.execPath,
      args: `"${app.getAppPath()}"`,
      appUserModelId: APP_ID,
      description: 'Communication Hub (running from source)',
    });
  } catch (err) {
    console.error('Could not create dev shortcut:', err);
  }
}

let win = null;
let tray = null;
let trayImages = null;
let isQuitting = false;
let badges = {};
let otherUnread = {};
let lastBackgroundNote = null; // BG_TEST only // unread inbox conversations in the signed-in accounts that aren't on screen

// ---------- window ----------

function fitWindowToState(signedIn) {
  if (!win) return;
  if (signedIn) {
    win.setResizable(true);
    win.setMaximizable(true);
    win.setMinimumSize(960, 600);
    if (win.getNormalBounds().width < APP_SIZE.width - 100) {
      win.setSize(APP_SIZE.width, APP_SIZE.height);
      win.center();
    }
  } else {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    win.setMinimumSize(LOGIN_SIZE.width, LOGIN_SIZE.height);
    win.setSize(LOGIN_SIZE.width, LOGIN_SIZE.height);
    win.center();
    win.setResizable(false);
    win.setMaximizable(false);
  }
}

function createWindow() {
  const signedIn = auth.state().signedIn;
  const size = signedIn ? APP_SIZE : LOGIN_SIZE;
  win = new BrowserWindow({
    ...size,
    minWidth: signedIn ? 960 : LOGIN_SIZE.width,
    minHeight: signedIn ? 600 : LOGIN_SIZE.height,
    resizable: signedIn,
    maximizable: signedIn,
    show: false,
    title: 'Communication Hub',
    icon: ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#17212e' : '#d9e1ea',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false, // keep polling for new mail/chat while minimized or hidden
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (!START_HIDDEN || !signedIn) win.show(); });

  // The UI is a single local page: never navigate away, send links to the browser.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });

  // Ctrl + mouse wheel. Touchpads send many of these at once, so take one step at a time.
  let lastWheel = 0;
  win.webContents.on('zoom-changed', (_e, direction) => {
    if (Date.now() - lastWheel < 80) return;
    lastWheel = Date.now();
    sendZoom(direction);
  });

  // Windows forgets the count while the window is hidden in the tray, so put it back once the button is there again.
  win.on('show', () => setTimeout(showTaskbarCount, 500));

  // Signed in: closing minimizes to the taskbar, so notifications keep coming. Signed out: closing quits.
  win.on('close', (e) => {
    if (!isQuitting && auth.state().signedIn) { e.preventDefault(); win.minimize(); }
  });
}

function showWindow(viewId) {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (viewId) win.webContents.send('navigate', viewId);
}

/** Zooms the view on screen, if it is one that zooms (Mail and Chat). direction: 'in', 'out' or 'reset'. */
function sendZoom(direction) {
  if (win) win.webContents.send('zoom', direction);
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function openExternal(url) {
  if (meeting.isMeeting(url)) { meeting.open(url); return; }
  if (/^(https:|http:|mailto:)/i.test(String(url))) shell.openExternal(url);
}

function broadcastAuth(message) {
  const st = auth.state();
  fitWindowToState(st.signedIn);
  if (!st.signedIn) badges = {};
  if (win) win.webContents.send('auth-changed', { state: st, message: message || null });
  updateTray();
}

// ---------- settings ----------

function startWithWindows() {
  return { available: app.isPackaged, on: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin };
}

function setStartWithWindows(on) {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
  updateTray();
  if (win) win.webContents.send('settings-changed', allSettings());
  return startWithWindows();
}

function allSettings() {
  return { ...settings.get(), startWithWindows: startWithWindows(), version: app.getVersion() };
}

function applyAppearance() {
  const s = settings.get();
  if (win) win.setBackgroundColor(s.dark ? '#17212e' : '#d9e1ea');
  reminders.setAccent(s.accent);
  reminders.setPosition(s.reminderPosition);
}

// ---------- tray ----------

function availableViews(st) {
  if (!st.signedIn) return [];
  return ['mail', ...(st.accountType === 'workspace' ? ['chat'] : []), 'calendar', 'meet'];
}

function buildTrayMenu() {
  const st = auth.state();
  const login = app.getLoginItemSettings({ args: ['--hidden'] });
  const items = [{ label: 'Open Communication Hub', click: () => showWindow() }];
  if (st.signedIn && st.accounts.length > 1) {
    items.push({
      label: 'Switch account',
      submenu: st.accounts.map((a) => ({
        label: otherUnread[a.id] ? `${a.email} (${otherUnread[a.id]})` : a.email,
        type: 'radio',
        checked: a.active,
        click: () => { auth.switchTo(a.id); showWindow(); },
      })),
    });
  }
  const views = availableViews(st);
  if (views.length) {
    items.push({ type: 'separator' });
    for (const id of views) {
      items.push({ label: badges[id] ? `${VIEW_NAMES[id]} (${badges[id]})` : VIEW_NAMES[id], click: () => showWindow(id) });
    }
  }
  items.push(
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: login.openAtLogin,
      enabled: app.isPackaged,
      click: (item) => setStartWithWindows(item.checked),
    },
  );
  if (st.signedIn) items.push({ label: `Sign out (${st.profile.email})`, click: () => auth.signOut() });
  items.push({ type: 'separator' }, { label: 'Quit', click: quitApp });
  return Menu.buildFromTemplate(items);
}

function createTray() {
  const img = (f) => nativeImage.createFromPath(f).resize({ width: 32, height: 32, quality: 'best' });
  trayImages = { normal: img(ICON), unread: img(ICON_UNREAD) };
  tray = new Tray(trayImages.normal);
  tray.setToolTip('Communication Hub');
  tray.on('click', () => (win.isVisible() && win.isFocused() ? win.close() : showWindow()));
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const parts = Object.entries(badges).filter(([, n]) => n > 0).map(([id, n]) => `${VIEW_NAMES[id]}: ${n}`);
  const others = Object.values(otherUnread).reduce((a, b) => a + b, 0);
  if (others) parts.push(`Other accounts: ${others}`);
  tray.setToolTip(parts.length ? `Communication Hub\n${parts.join('\n')}` : 'Communication Hub');
  tray.setImage(parts.length ? trayImages.unread : trayImages.normal);
  tray.setContextMenu(buildTrayMenu());
  const total = Object.values(badges).reduce((a, b) => a + (b || 0), 0);
  if (win) win.setTitle(total ? `Communication Hub (${total})` : 'Communication Hub');
  setTaskbarCount(total + others);
}

// The unread count on the taskbar button. Windows takes a small picture for it, which the page draws.
let taskbarCount = 0;
let taskbarImage = null; // the picture for taskbarCount, once drawn

function setTaskbarCount(n) {
  if (n !== taskbarCount) { taskbarCount = n; taskbarImage = null; }
  if (n && !taskbarImage) { if (win) win.webContents.send('draw-count', n); } else showTaskbarCount();
}

function showTaskbarCount() {
  if (!win || win.isDestroyed()) return;
  if (!taskbarCount) win.setOverlayIcon(null, '');
  else if (taskbarImage) win.setOverlayIcon(taskbarImage, `${taskbarCount} unread`);
}

// ---------- IPC (only from our own window) ----------

function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!win || e.sender !== win.webContents) throw new Error('Unauthorized');
    return fn(...args);
  });
}

async function attempt(fn) {
  try {
    const data = await fn();
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err.message === 'CANCELLED' ? null : err.message };
  }
}

function registerIpc() {
  handle('auth:state', () => auth.state());
  handle('auth:signIn', (kind) => attempt(() => auth.signIn(kind === 'work' ? 'work' : 'personal')));
  handle('auth:connect', (feature) => attempt(() => auth.connect(feature)));
  handle('notify', (n) => showNotification(n || {}));
  handle('reminder:show', (r) => reminders.add(r, { silent: !!r?.silent }));
  handle('auth:cancel', () => auth.cancel());
  handle('settings:get', () => allSettings());
  handle('settings:set', (patch) => {
    settings.set(patch || {});
    applyAppearance();
    return allSettings();
  });
  handle('settings:startWithWindows', (on) => setStartWithWindows(on));
  handle('auth:signOut', (id) => auth.signOut(id ? String(id) : null));
  handle('auth:signOutAll', () => auth.signOutAll());
  handle('auth:switch', (id) => auth.switchTo(String(id || '')));
  handle('accounts:unread', () => background.unread());
  handle('auth:importClient', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose your Google OAuth client file',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (r.canceled) return { ok: false, error: null };
    const res = await attempt(() => auth.importClient(r.filePaths[0]));
    if (res.ok) broadcastAuth();
    return res;
  });

  handle('api', (req) => google.request({ method: req?.method, url: req?.url, query: req?.query, body: req?.body, accountId: req?.accountId ? String(req.accountId) : null }));

  handle('mail:pick', (kind) => mail.pickAttachments(win, kind));
  handle('mail:send', (msg) => attempt(() => {
    // Never send from a different account than the one the message was written in.
    if (msg?.accountId && msg.accountId !== auth.state().profile?.id) throw new Error('You switched accounts, so this message was not sent.');
    return mail.send(msg, auth.state().profile);
  }));
  handle('mail:save', (args) => attempt(() => mail.saveAttachment(win, args)));

  // The page says which account it is showing, so a file can't go out as another one.
  handle('chat:upload', (args) => attempt(() => chat.upload(args || {})));
  handle('chat:preview', (args) => attempt(() => chat.preview(args || {})));
  handle('gifs:enabled', () => gifs.enabled());
  handle('gifs:search', (args) => attempt(() => gifs.search(args || {})));
  handle('chat:save', (args) => attempt(() => chat.save(win, args || {})));

  handle('shell:open', (url) => openExternal(url));
  handle('shell:showItem', (p) => { if (mail.savedFiles.has(p)) shell.showItemInFolder(p); });

  ipcMain.on('badges', (e, b) => {
    if (!win || e.sender !== win.webContents) return;
    badges = {};
    for (const [k, v] of Object.entries(b || {})) if (VIEW_NAMES[k]) badges[k] = Math.max(0, Number(v) || 0);
    updateTray();
  });
  ipcMain.on('count-drawn', (e, n, url) => {
    if (!win || e.sender !== win.webContents || n !== taskbarCount || !/^data:image\/png;base64,/.test(String(url))) return;
    taskbarImage = nativeImage.createFromDataURL(url);
    showTaskbarCount();
  });
  ipcMain.on('focus', (e) => { if (win && e.sender === win.webContents) showWindow(); });
}

function buildMenu() {
  // Each zoom command also answers to the number pad, and zooming in to Ctrl+= (plus without Shift).
  const zoom = (label, direction, ...keys) => keys.map((k, i) => ({ label, accelerator: `CmdOrCtrl+${k}`, visible: !i, click: () => sendZoom(direction) }));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'File',
      submenu: [
        { label: 'Close', accelerator: 'CmdOrCtrl+W', click: () => win.close() },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: quitApp },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        ...zoom('Actual size', 'reset', '0', 'num0'), ...zoom('Zoom in', 'in', 'Plus', '=', 'numadd'), ...zoom('Zoom out', 'out', '-', 'numsub'), { type: 'separator' },
        { role: 'togglefullscreen' }, { role: 'toggleDevTools' },
      ],
    },
  ]));
}

// ---------- lifecycle ----------

if (process.platform === 'win32') app.setAppUserModelId(APP_ID); // required for Windows notifications

// The app was renamed from "Comms Hub". Its data folder (sign-in, settings) is named after the app,
// so people who used the old version keep using their existing folder. (Electron creates the new
// folder at startup, so moving the old one isn't reliable; the folder name is never shown anyway.)
const OLD_NAME = ['Comms', 'Hub'].join(' '); // spelled this way so a rename search never rewrites it
(() => {
  const oldDir = path.join(app.getPath('appData'), OLD_NAME);
  if (fs.existsSync(oldDir)) app.setPath('userData', oldDir);
})();

// The installer runs the app with --quit to close the copy that's already open.
const firstCopy = app.requestSingleInstanceLock(); // also passes --quit on to the open copy
if (!firstCopy || process.argv.includes('--quit')) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => { if (argv.includes('--quit')) app.quit(); else showWindow(); });
  app.on('before-quit', (e) => {
    isQuitting = true;
    // Finish writing the saved sign-in first, so a sign-out just before quitting isn't lost.
    const pending = auth.savesPending();
    if (pending) { e.preventDefault(); pending.finally(() => app.quit()); }
  });

  app.whenReady().then(async () => {
    ensureDevShortcut();
    await auth.loadSession();
    settings.load();
    // "Follow Windows" theme: tell the page when Windows switches between light and dark.
    nativeTheme.on('updated', () => { applyAppearance(); if (win) win.webContents.send('settings-changed', allSettings()); });
    reminders.init({
      icon: ICON,
      joinMeet: (link) => {
        const u = new URL(link);
        const email = auth.state().profile?.email;
        if (email) u.searchParams.set('authuser', email); // open the call as the signed-in account
        openExternal(u.toString());
      },
      openEvent: (key) => {
        showWindow('calendar');
        if (win) win.webContents.send('reminder-open', key);
      },
    });
    let shownAccount = auth.accountIds().active;
    auth.events.on('changed', (message) => {
      const now = auth.accountIds().active;
      if (now !== shownAccount) {
        reminders.clearAll(); // reminders belong to the account that was on screen
        shownAccount = now;
        background.refresh();
      }
      broadcastAuth(message);
      if (auth.state().signedIn) showWindow(); // come back to the front after browser sign-in
    });
    background.init({
      notify: async ({ title, body, onClick }) => {
        const s = settings.get();
        if (!s.notify.mail) return;
        const shown = await showNotification({ id: `bg-${Date.now()}-${Math.random()}`, title, body, silent: !s.notify.sound }, onClick);
        if (process.env.BG_TEST) lastBackgroundNote = { body, onClick, shown };
      },
      openMail: (id, threadId) => {
        auth.switchTo(id);
        showWindow('mail');
        if (win && threadId) win.webContents.send('open-thread', threadId);
      },
      onUnread: (map) => {
        otherUnread = map;
        updateTray();
        if (win) win.webContents.send('accounts-unread', map);
      },
    });
    registerIpc();
    buildMenu();
    createWindow();
    createTray();
    applyAppearance();

    // `NOTIFY_TEST=1 npm start`: send one notification, print what Windows did, then quit.
    if (process.env.NOTIFY_TEST) {
      setTimeout(async () => {
        const r = await showNotification({ id: 'selftest', title: 'Communication Hub', body: 'Notification self-test' });
        console.log('[notify-test]', JSON.stringify(r));
        setTimeout(() => app.exit(0), 1500);
      }, 2000);
    }

    // `REMINDER_TEST=<png path> npm start`: show sample reminders, save a picture of the pop-up, try the buttons, quit.
    if (process.env.REMINDER_TEST) {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      setTimeout(async () => {
        const at = (m) => new Date(Date.now() + m * 60000).toISOString();
        reminders.add({ key: 'a', title: 'Dentist appointment', start: at(10), end: at(70), location: '12 Main St', calendar: 'Personal', color: '#16a765' });
        reminders.add({ key: 'b', title: 'Design review', start: at(-2), end: at(30), calendar: 'Work', meetLink: 'https://meet.google.com/abc-defg-hij' });
        reminders.add({ key: 'c', title: '<img src=x onerror=alert(1)>', start: at(5), meetLink: 'https://evil.example/x' });
        await wait(2500);
        const rw = reminders.window();
        const img = await rw.capturePage();
        fs.writeFileSync(process.env.REMINDER_TEST, img.toPNG());
        const dom = await rw.webContents.executeJavaScript(`JSON.stringify({ cards: document.querySelectorAll('.card').length, title: document.getElementById('title').textContent, joins: document.querySelectorAll('.actions .primary').length, injected: !!document.querySelector('.name img') })`);
        console.log('[reminder-test] bounds', JSON.stringify(rw.getBounds()), 'onTop', rw.isAlwaysOnTop(), 'focused', rw.isFocused(), 'dom', dom);
        rw.minimize();
        await wait(800);
        console.log('[reminder-test] after minimize: minimized', rw.isMinimized(), 'visible', rw.isVisible(), 'count', reminders.count());
        rw.hide();
        await wait(800);
        console.log('[reminder-test] after hide: visible', rw.isVisible());
        rw.webContents.forcefullyCrashRenderer();
        await wait(2500);
        console.log('[reminder-test] after crash: cards', await rw.webContents.executeJavaScript(`document.querySelectorAll('.card').length`));
        reminders.act('a', 'snooze', 1);
        console.log('[reminder-test] after snooze', reminders.count());
        reminders.act('c', 'dismiss');
        console.log('[reminder-test] after dismiss', reminders.count(), 'height', reminders.window()?.getBounds().height);
        reminders.act('', 'dismissAll');
        await wait(300);
        console.log('[reminder-test] after dismiss all', reminders.count(), 'window gone', !reminders.window());
        app.exit(0);
      }, 2000);
    }

    // `PREVIEW_TEST=1 npm start`: click "Preview event reminders" the way the UI does, report, quit.
    if (process.env.PREVIEW_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const { screen } = require('electron');
        const r = await win.webContents.executeJavaScript(`(async () => {
          try { return JSON.stringify({ hasFn: typeof previewReminder, hasBridge: typeof hub.showReminder, result: await previewReminder() }); }
          catch (e) { return 'ERROR ' + e.message; }
        })()`);
        await new Promise((res) => setTimeout(res, 2000));
        const rw = reminders.window();
        if (rw && /\.png$/i.test(process.env.PREVIEW_TEST)) fs.writeFileSync(process.env.PREVIEW_TEST, (await rw.capturePage()).toPNG());
        console.log('[preview-test] renderer', r);
        console.log('[preview-test] count', reminders.count(), 'window', !!rw, 'visible', rw?.isVisible(), 'bounds', JSON.stringify(rw?.getBounds()));
        console.log('[preview-test] main window bounds', JSON.stringify(win.getBounds()));
        console.log('[preview-test] displays', JSON.stringify(screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea, scale: d.scaleFactor }))), 'primary', screen.getPrimaryDisplay().id);
        app.exit(0);
      }, 3000));
    }

    // `SHOT=<png path> npm start`: save a picture of the main window, then quit.
    if (process.env.SHOT) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        fs.writeFileSync(process.env.SHOT, (await win.webContents.capturePage()).toPNG());
        const st = auth.state();
        console.log('[shot] signedIn', st.signedIn, 'clients', JSON.stringify(st.clients), 'work', JSON.stringify(st.work));
        app.exit(0);
      }, 2000));
    }

    // `SETTINGS_TEST=<png path> npm start`: open the settings page, save a picture (light, then dark), quit.
    if (process.env.SETTINGS_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const before = settings.get();
        const r = await win.webContents.executeJavaScript(`(() => { try { openSettings(); return JSON.stringify({ active: App.active, sections: [...document.querySelectorAll('.set-card h2')].map((n) => n.textContent), nulls: document.querySelector('.view-settings').textContent.includes('null') }); } catch (e) { return 'ERROR ' + e.message; } })()`);
        console.log('[settings-test]', r);
        for (const theme of ['light', 'dark']) {
          settings.set({ theme }); applyAppearance(); win.webContents.send('settings-changed', allSettings());
          for (const view of ['settings', 'mail', 'calendar']) {
            await win.webContents.executeJavaScript(`show('${view}')`);
            await wait(view === 'settings' ? 800 : 3000);
            fs.writeFileSync(process.env.SETTINGS_TEST.replace(/\.png$/i, `-${theme}-${view}.png`), (await win.webContents.capturePage()).toPNG());
          }
        }
        await win.webContents.executeJavaScript(`toggleAccountMenu()`);
        await wait(500);
        fs.writeFileSync(process.env.SETTINGS_TEST.replace(/\.png$/i, '-menu.png'), (await win.webContents.capturePage()).toPNG());
        console.log('[settings-test] menu', await win.webContents.executeJavaScript(`JSON.stringify([...document.querySelectorAll('#account-menu .menu-item')].map((b) => b.textContent))`));
        settings.set({ theme: before.theme, accent: before.accent });
        console.log('[settings-test] restored', JSON.stringify(settings.get()));
        app.exit(0);
      }, 2500));
    }

    // `POSITION_TEST=<png path> npm start`: try each reminder position, print where the pop-up landed,
    // save a picture of the picker, then put the user's own choice back.
    if (process.env.POSITION_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const before = settings.get();
        console.log('[position-test] saved before', JSON.stringify({ theme: before.theme, notifySaved: before.notifySaved, notify: before.notify, pos: before.reminderPosition }));
        reminders.add({ key: 'pt', title: 'Position test', start: new Date(Date.now() + 300000).toISOString() }, { silent: true });
        await wait(1500);
        const { screen } = require('electron');
        for (const p of settings.POSITIONS) {
          await win.webContents.executeJavaScript(`hub.settings.set({ reminderPosition: '${p}' })`);
          await wait(400);
          const b = reminders.window().getBounds();
          const wa = screen.getDisplayMatching(b).workArea;
          console.log('[position-test]', p, JSON.stringify({ fromLeft: b.x - wa.x, fromTop: b.y - wa.y, fromRight: wa.x + wa.width - b.x - b.width, fromBottom: wa.y + wa.height - b.y - b.height }));
        }
        await win.webContents.executeJavaScript(`openSettings(); hub.settings.set({ reminderPosition: 'top-right' }).then(() => App.views.settings.activate())`);
        await wait(1200);
        await win.webContents.executeJavaScript(`document.getElementById('set-notifications').scrollIntoView()`);
        await wait(600);
        fs.writeFileSync(process.env.POSITION_TEST, (await win.webContents.capturePage()).toPNG());
        reminders.clearAll();
        settings.set({ reminderPosition: before.reminderPosition });
        console.log('[position-test] restored', settings.get().reminderPosition);
        app.exit(0);
      }, 2500));
    }

    // `MAIL_TEST=<png path> npm start`: open the second email in the inbox, report whether web images
    // were allowed or a banner was shown (no message content is printed), save a picture, quit.
    if (process.env.MAIL_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        await win.webContents.executeJavaScript(`show('mail'); document.querySelectorAll('.thread')[${Number(process.env.MAIL_INDEX) || 1}]?.click()`);
        await wait(5000);
        const r = await win.webContents.executeJavaScript(`JSON.stringify({
          showImages: appSettings.showImages,
          banners: document.querySelectorAll('.view-mail .images-banner').length,
          framesAllowingWeb: [...document.querySelectorAll('.view-mail iframe')].filter((f) => /img-src data: https:/.test(f.srcdoc)).length,
          frames: document.querySelectorAll('.view-mail iframe').length, zooms: [...document.querySelectorAll('.view-mail iframe')].map((f) => f.contentDocument.getElementById('hub-wrap').style.zoom || '1'), innerScroll: [...document.querySelectorAll('.view-mail iframe')].map((f) => f.contentDocument.documentElement.scrollHeight - f.contentDocument.documentElement.clientHeight),
        })`);
        console.log('[mail-test]', r);
        fs.writeFileSync(process.env.MAIL_TEST, (await win.webContents.capturePage()).toPNG());
        app.exit(0);
      }, 4000));
    }

    // `MULTI_TEST=<png path> npm start`: add a stand-in second account, check the menu, switch to it
    // and back, check a request tied to the old account is refused, then remove the stand-in.
    if (process.env.MULTI_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const shot = async (name) => fs.writeFileSync(process.env.MULTI_TEST.replace(/\.png$/i, `-${name}.png`), (await win.webContents.capturePage()).toPNG());
        const js = (code) => win.webContents.executeJavaScript(code);
        const realId = auth.accountIds().active;
        try {
          console.log('[multi-test] loaded accounts', auth.accountIds().all.length);
          const cloneId = auth.testAddClone();
          auth.events.emit('changed');
          await wait(1500);
          await js(`toggleAccountMenu()`);
          await wait(400);
          console.log('[multi-test] menu', await js(`JSON.stringify({ rows: [...document.querySelectorAll('.acct-row')].map((r) => r.querySelector('.muted').textContent), items: [...document.querySelectorAll('#account-menu .menu-item')].map((b) => b.textContent) })`));
          await shot('menu');
          await js(`document.querySelector('.acct-row').click()`);
          await wait(2500);
          console.log('[multi-test] after switch: active is clone', auth.accountIds().active === cloneId, 'window user is clone', await js(`App.userId === '${cloneId}'`), 'title', await js(`App.state.profile.email`));
          const stale = await google.request({ url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile', accountId: 'no-such-account' });
          console.log('[multi-test] request for a signed-out account refused', !stale.ok && stale.status === 401);
          await js(`openSettings()`);
          await wait(1200);
          await js(`document.getElementById('set-account').scrollIntoView()`);
          await wait(500);
          await shot('settings');
          console.log('[multi-test] settings rows', await js(`document.querySelectorAll('#set-account .set-account').length`));
          auth.switchTo(realId);
          await wait(2000);
          console.log('[multi-test] switched back', auth.accountIds().active === realId, await js(`App.userId === '${realId}'`));
          console.log('[multi-test] background unread keys', JSON.stringify(Object.keys(background.unread()).map((k) => (k === cloneId ? 'clone' : 'other'))));
        } catch (e) { console.log('[multi-test] ERROR', e.message); }
        auth.testRemoveClone();
        await wait(800);
        console.log('[multi-test] cleaned up: accounts', auth.accountIds().all.length, 'active is real', auth.accountIds().active === realId, 'menu items', await js(`(toggleAccountMenu(), [...document.querySelectorAll('#account-menu .menu-item')].map((b) => b.textContent).join(' | '))`));
        app.exit(0);
      }, 4000));
    }

    // `BG_TEST=1 npm start`: put a stand-in second account on screen so the real one is in the background,
    // replay its newest unread email as "new", check a Windows notification is shown, click it, check the
    // window switched to that account and opened the email, then remove the stand-in. Sends no email.
    if (process.env.BG_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const js = (code) => win.webContents.executeJavaScript(code);
        const realId = auth.accountIds().active;
        try {
          background.testWatchReadMail();
          const cloneId = auth.testAddClone();
          auth.switchTo(cloneId);
          await wait(8000);
          console.log('[bg-test] window shows stand-in', await js(`App.userId === '${cloneId}'`), '| real account checked in background', realId in background.unread());
          if (!background.testForgetNewest(realId)) {
            console.log('[bg-test] no inbox email from the last 14 days to replay');
          } else {
            background.refresh();
            await wait(8000);
            const n = lastBackgroundNote;
            console.log('[bg-test] notification:', n ? JSON.stringify({ windowsShowedIt: n.shown?.ok === true && !n.shown?.unconfirmed, result: n.shown, namesTheAccount: n.body.includes(auth.accountSummary(realId).email) }) : 'NONE');
            if (n) {
              n.onClick();
              await wait(4000);
              console.log('[bg-test] after click:', JSON.stringify({ switchedToAccount: auth.accountIds().active === realId, windowShowsIt: await js(`App.userId === '${realId}'`), view: await js('App.active'), emailOpen: await js('!!App.views.mail.openId'), windowVisible: win.isVisible() }));
            }
          }
        } catch (e) { console.log('[bg-test] ERROR', e.message); }
        if (auth.accountIds().active !== realId) auth.switchTo(realId);
        auth.testRemoveClone();
        await wait(800);
        console.log('[bg-test] cleaned up: accounts', auth.accountIds().all.length, '| real account on screen', auth.accountIds().active === realId);
        app.exit(0);
      }, 4000));
    }

    // `SMOKE_TEST=1 npm start`: report what the UI shows, then quit.
    if (process.env.SMOKE_TEST) {
      win.webContents.once('did-finish-load', () => setTimeout(async () => {
        const ui = await win.webContents.executeJavaScript(`JSON.stringify({
          loginVisible: !document.getElementById('login').classList.contains('hidden'),
          shellVisible: !document.getElementById('shell').classList.contains('hidden'),
          loginMode: document.getElementById('login').dataset.mode,
          size: [window.innerWidth, window.innerHeight],
          accountButtonText: document.getElementById('account-btn').textContent,
          menuShowsNull: App.state?.signedIn ? (toggleAccountMenu(), /\bnull\b/.test(document.getElementById('account-menu').textContent)) : 'not signed in',
        })`);
        const st = auth.state(); // no personal details in the log
        console.log('[smoke] auth:', JSON.stringify({ signedIn: st.signedIn, hasClient: st.hasClient, accountType: st.accountType, access: st.access }));
        console.log('[smoke] ui:', ui);
        console.log('[smoke] blocked host test:', JSON.stringify(await google.request({ url: 'https://example.com/x' })));
        console.log('[smoke] resizable:', win.isResizable(), 'tray:', !!tray);
        console.log('[smoke] notifications supported:', Notification.isSupported());
        quitApp();
      }, 1500));
    }
  });

  app.on('window-all-closed', () => app.quit());
}
