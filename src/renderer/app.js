'use strict';
/* App shell: login screen, account-type detection, navigation between views. */

const VIEW_DEFS = [
  { id: 'mail', name: 'Mail', icon: 'mail', View: MailView, available: () => true },
  // Google Chat's API only works for Google Workspace accounts.
  { id: 'chat', name: 'Chat', icon: 'chat', View: ChatView, available: (s) => s.accountType === 'workspace' },
  { id: 'calendar', name: 'Calendar', icon: 'calendar', View: CalendarView, available: () => true },
  { id: 'meet', name: 'Meet', icon: 'video', View: MeetView, available: () => true },
];

const App = {
  state: null,
  userId: null,
  active: null,
  views: {},
  sections: {},
  navButtons: {},
  badges: {},
  otherUnread: {}, // { accountId: unread count } for signed-in accounts not on screen
};

// Context handed to each view.
const ctx = {
  get state() { return App.state; },
  setBadge(id, count) {
    App.badges[id] = count;
    const badge = App.navButtons[id]?.querySelector('.badge');
    if (badge) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.toggle('show', count > 0);
    }
    hub.setBadges(App.badges);
  },
  show: (id) => show(id),
  isActive: (id) => App.active === id && document.hasFocus(),
};

/** A red circle with the unread count, for the app's taskbar button. Returns a PNG address. */
function drawCount(n) {
  const label = n > 99 ? '99+' : String(n);
  const c = h('canvas', { width: 64, height: 64 });
  const g = c.getContext('2d');
  g.fillStyle = '#d93025';
  g.beginPath();
  g.arc(32, 32, 32, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#fff';
  g.font = `700 ${[48, 42, 31][label.length - 1]}px "Segoe UI", sans-serif`;
  g.textAlign = 'center';
  const m = g.measureText(label);
  g.fillText(label, 32, 32 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2); // centered by its real height
  return c.toDataURL('image/png');
}

// ---------- zoom (Mail and Chat, each with its own) ----------

const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
const VIEW_SCALE = { mail: 1, chat: 0.85 }; // the size of each view at 100%
const zoomOf = (id) => appSettings.zoom?.[id] || 100;

function applyZoom() {
  // A conversation showing its newest message keeps showing it.
  const atEnd = [...document.querySelectorAll('.view-chat .messages')].filter((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 60);
  for (const [id, scale] of Object.entries(VIEW_SCALE)) if (App.sections[id]) App.sections[id].style.zoom = (zoomOf(id) / 100) * scale;
  for (const el of atEnd) el.scrollTop = el.scrollHeight;
}

/** direction: 'in', 'out' or 'reset'. Returns once it is saved. */
async function changeZoom(id, direction) {
  const now = zoomOf(id);
  const next = direction === 'reset' ? 100
    : direction === 'in' ? ZOOM_STEPS.find((z) => z > now) : ZOOM_STEPS.findLast((z) => z < now);
  if (!next) return; // already at the end
  appSettings = { ...appSettings, zoom: { ...appSettings.zoom, [id]: next } }; // so quick repeats add up
  applyZoom();
  await hub.settings.set({ zoom: { [id]: next } }); // not updateSetting: an older reply could undo a newer step
}

/** Ctrl with + - 0 or the mouse wheel: zooms the view on screen and shows the new size. */
function zoomShown(direction) {
  const id = App.active;
  if (!VIEW_SCALE[id]) return;
  changeZoom(id, direction);
  $('#toasts .zoom-toast')?.remove();
  toast(`${id === 'mail' ? 'Mail' : 'Chat'} zoom: ${zoomOf(id)}%`, zoomOf(id) === 100 ? {} : { action: { label: 'Reset', run: () => changeZoom(id, 'reset') } });
  $('#toasts').lastElementChild.classList.add('zoom-toast');
}

// ---------- login ----------

function setLoginMode(mode) {
  $('#login').dataset.mode = mode;
}

function showLoginError(text) {
  $('#login-error').textContent = text || '';
}

// One button per Google client bundled with the app: a personal one, a work (company) one, or both.
function renderSignInButtons(state) {
  const clients = state.clients || ['personal'];
  const work = state.work || {};
  const workLabel = work.name ? `Sign in with ${work.name} account` : 'Sign in with work account';
  const both = clients.length > 1;
  $('#signin-buttons').replaceChildren(...clients.map((kind) => h('button', {
    class: `btn big ${kind === clients[0] ? 'primary' : ''}`,
    onclick: () => startSignIn(kind),
  }, kind === 'work' ? workLabel : (both ? 'Sign in with personal Google account' : 'Sign in with Google'))));
}

async function startSignIn(kind = 'personal') {
  showLoginError('');
  setLoginMode('wait');
  const r = await hub.auth.signIn(kind);
  if (!r.ok) {
    setLoginMode('main');
    if (r.error) showLoginError(r.error);
  }
  // On success the main process sends 'auth-changed' and we switch to the app.
}

// ---------- shell ----------

function teardown() {
  for (const v of Object.values(App.views)) v.stop?.();
  App.views = {};
  App.sections = {};
  App.navButtons = {};
  App.badges = {};
  App.active = null;
  App.userId = null;
  $('#nav-items').replaceChildren();
  $('#views').replaceChildren();
  closeAccountMenu();
}

function buildShell(state) {
  const defs = VIEW_DEFS.filter((d) => d.available(state));
  defs.forEach((d, i) => {
    const btn = h('button', { class: 'nav-btn', title: `${d.name} (Ctrl+${i + 1})`, onclick: () => show(d.id) },
      h('span', { class: 'nav-ic' }, icon(d.icon)),
      h('span', { class: 'nav-label' }, d.name),
      h('span', { class: 'badge' }));
    $('#nav-items').append(btn);
    App.navButtons[d.id] = btn;

    const section = h('section', { class: `view view-${d.id}` });
    $('#views').append(section);
    App.sections[d.id] = section;
    App.views[d.id] = new d.View(section, ctx);
  });
  // Settings is a page of its own, opened from the account menu rather than the sidebar.
  const section = h('section', { class: 'view view-settings' });
  $('#views').append(section);
  App.sections.settings = section;
  App.views.settings = new SettingsView(section, ctx);
  applyZoom();
  renderAccountButton(state);
  show(defs[0].id);
}

function show(id) {
  if (!App.views[id]) return;
  App.active = id;
  for (const [k, s] of Object.entries(App.sections)) s.classList.toggle('active', k === id);
  for (const [k, b] of Object.entries(App.navButtons)) b.classList.toggle('active', k === id);
  $('#account-btn').classList.toggle('active', id === 'settings');
  App.views[id].activate?.();
}

function applyState(state, message) {
  App.state = state;
  if (!state.signedIn) {
    teardown();
    $('#shell').classList.add('hidden');
    $('#login').classList.remove('hidden');
    renderSignInButtons(state);
    setLoginMode(state.hasClient ? 'main' : 'setup');
    showLoginError(message || '');
    hub.setBadges({});
    return;
  }
  $('#login').classList.add('hidden');
  $('#shell').classList.remove('hidden');
  if (App.userId !== state.profile.id) {
    teardown();
    App.userId = state.profile.id;
    buildShell(state);
  } else {
    for (const v of Object.values(App.views)) v.update?.();
    renderAccountButton(state);
  }
}

// ---------- account menu ----------

function otherUnreadTotal() {
  const ids = new Set((App.state?.accounts || []).filter((a) => !a.active).map((a) => a.id));
  return Object.entries(App.otherUnread).reduce((n, [id, c]) => n + (ids.has(id) ? c : 0), 0);
}

function renderAccountButton(state) {
  const btn = $('#account-btn');
  const others = otherUnreadTotal();
  // replaceChildren would print null as text, so only pass the dot when there is one.
  btn.replaceChildren(...[avatar(state.profile.name, state.profile.picture, 36), others ? h('span', { class: 'acct-dot' }) : null].filter(Boolean));
  btn.title = `${state.profile.name}\n${state.profile.email}${others ? `\nOther accounts: ${others} unread` : ''}`;
}

// ---------- accounts ----------

function switchAccount(id) {
  closeAccountMenu();
  hub.auth.switchTo(id); // the main process sends 'auth-changed' and the window rebuilds for that account
}

/** Signs in another Google account in the browser; it becomes the account on screen. */
async function addAccount(kind = 'personal') {
  closeAccountMenu();
  const overlay = h('div', { class: 'modal-backdrop add-wait' },
    h('div', { class: 'modal add-wait-card' },
      h('div', { class: 'spinner' }),
      h('p', {}, 'Finish signing in in your browser…'),
      h('p', { class: 'muted small' }, 'Pick the account to add on Google\'s page.'),
      h('button', { class: 'btn', onclick: () => hub.auth.cancel() }, 'Cancel')));
  document.body.append(overlay);
  try {
    const r = await hub.auth.signIn(kind);
    if (!r.ok && r.error) toast(r.error, { error: true });
  } finally {
    overlay.remove();
  }
}

/** "Add account" entries: one, or one per kind when this copy has both a personal and a work client.
    None while an organization (Workspace) account is on screen. */
function addAccountItems(state, make) {
  if (state.accountType === 'workspace') return [];
  const clients = state.clients?.length ? state.clients : ['personal'];
  if (clients.length < 2) return [make('Add another account', () => addAccount(clients[0]))];
  const work = state.work?.name ? `${state.work.name} account` : 'work account';
  return clients.map((k) => make(k === 'work' ? `Add ${work}` : 'Add personal account', () => addAccount(k)));
}

function closeAccountMenu() {
  $('#account-menu').classList.add('hidden');
}

function openSettings() {
  closeAccountMenu();
  show('settings');
}

function toggleAccountMenu() {
  const menu = $('#account-menu');
  if (!menu.classList.contains('hidden')) { closeAccountMenu(); return; }
  const s = App.state;
  const type = s.accountType === 'workspace'
    ? `Google Workspace account · ${s.profile.domain}`
    : 'Personal Google account';
  const others = (s.accounts || []).filter((a) => !a.active);
  const item = (label, ic, onclick) => h('button', { class: 'menu-item', onclick }, icon(ic), label);
  menu.replaceChildren(...[
    h('div', { class: 'acct-head' },
      avatar(s.profile.name, s.profile.picture, 44),
      h('div', { class: 'acct-id' },
        h('div', { class: 'acct-name' }, s.profile.name),
        h('div', { class: 'muted' }, s.profile.email))),
    h('div', { class: 'acct-type' }, type),
    others.length ? h('div', { class: 'acct-others' },
      ...others.map((a) => h('button', { class: 'acct-row', title: `Switch to ${a.email}`, onclick: () => switchAccount(a.id) },
        avatar(a.name, a.picture, 30),
        h('div', { class: 'acct-id grow' }, h('div', { class: 'acct-row-name' }, a.name), h('div', { class: 'muted small' }, a.email)),
        App.otherUnread[a.id] ? h('span', { class: 'acct-count' }, App.otherUnread[a.id] > 99 ? '99+' : String(App.otherUnread[a.id])) : null))) : null,
    ...addAccountItems(s, (label, fn) => item(label, 'plus', fn)),
    item('Settings', 'settings', openSettings),
    item(others.length ? 'Sign out of this account' : 'Sign out', 'logout', () => { closeAccountMenu(); hub.auth.signOut(); }),
    others.length ? item('Sign out of all accounts', 'logout', () => { closeAccountMenu(); hub.auth.signOutAll(); }) : null,
  ].filter(Boolean)); // replaceChildren would print null as text
  menu.classList.remove('hidden');
}

// ---------- startup ----------

async function init() {
  $('#signin-cancel').addEventListener('click', () => hub.auth.cancel());
  $('#import-client').addEventListener('click', async () => {
    showLoginError('');
    const r = await hub.auth.importClient();
    if (!r.ok && r.error) showLoginError(r.error);
  });
  $('#account-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleAccountMenu(); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#account-menu')) closeAccountMenu();
    const a = e.target.closest('a[data-ext]');
    if (a) { e.preventDefault(); hub.openExternal(a.getAttribute('href')); }
  });
  document.addEventListener('keydown', (e) => {
    if (!App.userId || !e.ctrlKey || e.shiftKey || e.altKey) return;
    const n = Number(e.key);
    const ids = Object.keys(App.navButtons); // the sidebar views, not Settings
    if (n >= 1 && n <= ids.length) { e.preventDefault(); show(ids[n - 1]); }
    if (e.key === ',') { e.preventDefault(); openSettings(); } // Ctrl+, opens Settings
  });

  hub.settings.get().then((st) => { applyAccent(st.accent); applyText(st.text); });
  await NotifyPrefs.load();
  hub.onAuthChanged(({ state, message }) => applyState(state, message));
  hub.onNavigate((id) => show(id));
  hub.onZoom(zoomShown);
  hub.onDrawCount((n) => hub.countDrawn(n, drawCount(n)));
  hub.onOpenThread((threadId) => { show('mail'); App.views.mail?.openThread(threadId); });
  hub.onOtherUnread((map) => {
    App.otherUnread = map || {};
    if (App.state?.signedIn) renderAccountButton(App.state);
  });
  hub.otherUnread().then((map) => { App.otherUnread = map || {}; });
  applyState(await hub.auth.state());
}

init();
