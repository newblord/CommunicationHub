// Google sign-in for a desktop app: OAuth 2.0 with PKCE, completed in the user's own browser
// and returned to a one-time loopback server on 127.0.0.1. Tokens are stored encrypted with
// the OS keychain (safeStorage).
const { app, shell, safeStorage } = require('electron');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const SCOPE = {
  gmail: 'https://www.googleapis.com/auth/gmail.modify',
  calendarRead: 'https://www.googleapis.com/auth/calendar.events.readonly', // granted by older versions
  calendar: 'https://www.googleapis.com/auth/calendar.events',              // read + create/edit/RSVP
  calendarList: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  meet: 'https://www.googleapis.com/auth/meetings.space.created',
};
const CALENDAR_SCOPES = [SCOPE.calendar, SCOPE.calendarList];
const BASE_SCOPES = ['openid', 'email', 'profile', SCOPE.gmail, ...CALENDAR_SCOPES, SCOPE.meet];
// Requested only for Workspace accounts, after the first sign-in (personal accounts can't use the Chat API).
const CHAT = 'https://www.googleapis.com/auth/chat.';
const CHAT_SCOPES = [
  `${CHAT}spaces`,                   // see, create and rename conversations, pin messages, history on/off
  `${CHAT}messages`,                 // read, send, edit, delete, react, search
  `${CHAT}memberships`,              // see, add and remove people, leave
  `${CHAT}users.readstate`,          // read and unread
  `${CHAT}users.spacesettings`,      // mute and notification choices
  `${CHAT}users.sections`,           // sections in the conversation list
  `${CHAT}users.availability`,       // your own status
  `${CHAT}customemojis.readonly`,
  'https://www.googleapis.com/auth/directory.readonly', // names and photos of coworkers
];
// What Chat needs to work at all. Sign-ins from before the newer features were added have only these.
const CHAT_CORE = [
  [`${CHAT}spaces`, `${CHAT}spaces.readonly`],
  [`${CHAT}messages`],
  [`${CHAT}memberships`, `${CHAT}memberships.readonly`],
  [`${CHAT}users.readstate`],
];

const events = new EventEmitter();
// Several Google accounts can be signed in at once; one is "active" (shown in the window).
// Each account: { refresh_token, access_token, expires_at, scopes[], profile, client }
let accounts = [];
let activeId = null;
let pending = null;          // in-progress browser sign-in: { cancel }
const refreshing = new Map(); // account id -> pending token refresh

const idOf = (a) => a?.profile?.sub || null;
const active = () => accounts.find((a) => idOf(a) === activeId) || null;
/** The account with this id, or the active one when no id is given. */
const account = (id) => (id ? accounts.find((a) => idOf(a) === id) || null : active());

const userFile = (name) => path.join(app.getPath('userData'), name);
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---------- OAuth client (from the JSON downloaded in Google Cloud console) ----------

// Notepad and PowerShell may save UTF-8 with a byte-order mark, which JSON.parse rejects.
const readText = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

function readClientFile(file) {
  let json;
  try { json = JSON.parse(readText(file)); } catch { throw new Error("That file isn't valid JSON."); }
  if (json.web) throw new Error('This is a "Web application" client. Create an OAuth client of type "Desktop app" and download its JSON.');
  const c = json.installed || json;
  if (!c.client_id || !c.client_secret) throw new Error('No client_id/client_secret found. Download the JSON for a "Desktop app" OAuth client.');
  return { id: c.client_id, secret: c.client_secret };
}

// Two possible OAuth clients:
//   personal: google-oauth.json      — an "External" project; works for listed test users (e.g. a personal Gmail)
//   work:     google-oauth-work.json — an "Internal" project in a company's Workspace; works for everyone there
// Optional work-account.json { "name": "Acme", "domain": "acme.com" } labels the work button and
// limits Google's account chooser to that domain.
const CLIENT_FILES = { personal: 'google-oauth.json', work: 'google-oauth-work.json' };

function findFile(name) {
  for (const file of [userFile(name), path.join(app.getAppPath(), name)]) {
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function loadClient(kind = 'personal') {
  const file = findFile(CLIENT_FILES[kind] || CLIENT_FILES.personal);
  if (!file) return null;
  try { return readClientFile(file); } catch { return null; }
}

function workAccount() {
  const file = findFile('work-account.json');
  let cfg = {};
  if (file) { try { cfg = JSON.parse(readText(file)); } catch { /* use defaults */ } }
  const domain = /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(cfg.domain || '') ? cfg.domain.toLowerCase() : null;
  return { name: String(cfg.name || '').slice(0, 60) || null, domain };
}

function availableClients() {
  return Object.keys(CLIENT_FILES).filter((k) => loadClient(k));
}

function importClient(file) {
  readClientFile(file); // validate first
  fs.copyFileSync(file, userFile('google-oauth.json'));
}

// ---------- session storage ----------
// session.bin holds { v: 2, active, accounts: [...] }, encrypted with the Windows user's key.
// Versions with a single account stored that one account's object directly; it's read the same way.

// Saves run one after another, each with the accounts as they were when it was asked for, so a
// slower save can never overwrite a newer one. Electron's encryption calls are asynchronous.
let saving = Promise.resolve();
let pendingSaves = 0;

function saveSession() {
  const json = accounts.length ? JSON.stringify({ v: 2, active: activeId, accounts }) : null;
  pendingSaves++;
  saving = saving.then(async () => {
    const file = userFile('session.bin');
    if (!json) { try { fs.unlinkSync(file); } catch { /* already gone */ } return; }
    const data = (await safeStorage.isAsyncEncryptionAvailable())
      ? Buffer.concat([Buffer.from('ENC1'), await safeStorage.encryptStringAsync(json)])
      : Buffer.from(json);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }).catch((err) => console.error('Could not save sign-in:', err.message))
    .finally(() => { pendingSaves--; });
  return saving;
}

/** Resolves once every save asked for so far is on disk. Null when nothing is waiting. */
function savesPending() { return pendingSaves ? saving : null; }

async function loadSession() {
  accounts = [];
  activeId = null;
  try {
    const buf = fs.readFileSync(userFile('session.bin'));
    let text = buf.toString();
    let reEncrypt = false;
    if (buf.subarray(0, 4).toString() === 'ENC1') {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf.subarray(4));
      text = result;
      reEncrypt = shouldReEncrypt;
    }
    const json = JSON.parse(text);
    accounts = (json.v === 2 ? json.accounts : [json]).filter((a) => a?.refresh_token && idOf(a));
    activeId = accounts.some((a) => idOf(a) === json.active) ? json.active : idOf(accounts[0]);
    // Windows asked for the key to be renewed: store the sign-in again with the current key.
    if (reEncrypt && accounts.length) saveSession();
  } catch { /* no saved sign-in */ }
}

function summary(a) {
  const p = a.profile || {};
  return { id: p.sub, email: p.email, name: p.name || p.email, picture: p.picture || null, accountType: p.hd ? 'workspace' : 'personal' };
}

// What the UI is allowed to know: never the tokens.
function state() {
  const session = active();
  if (!session) {
    const clients = availableClients();
    return { signedIn: false, hasClient: clients.length > 0, clients, work: workAccount() };
  }
  const p = session.profile || {};
  const has = (s) => session.scopes.includes(s);
  return {
    signedIn: true,
    hasClient: true,
    clients: availableClients(),
    work: workAccount(),
    profile: { id: p.sub, email: p.email, name: p.name || p.email, picture: p.picture || null, domain: p.hd || null },
    accountType: p.hd ? 'workspace' : 'personal', // Workspace accounts carry a hosted domain ("hd")
    accounts: accounts.map((a) => ({ ...summary(a), active: idOf(a) === activeId })),
    access: {
      mail: has(SCOPE.gmail),
      calendar: has(SCOPE.calendar) || has(SCOPE.calendarRead),
      calendarFull: CALENDAR_SCOPES.every(has),
      meetCreate: has(SCOPE.meet),
      chat: CHAT_CORE.every((either) => either.some(has)),
      chatFull: CHAT_SCOPES.every(has),
    },
  };
}

/** Ids of every signed-in account, and of the active one. */
function accountIds() { return { all: accounts.map(idOf), active: activeId }; }
function accountSummary(id) { const a = account(id); return a ? summary(a) : null; }

// ---------- OAuth flow ----------

async function tokenRequest(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error_description || json.error || `Token request failed (${res.status})`);
    err.code = json.error;
    throw err;
  }
  return json;
}

const donePage = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="font-family:Segoe UI,system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#1f2328">
<div style="text-align:center"><h2>${title}</h2><p>${text}</p></div></body>`;

async function authorize(scopes, { kind = 'personal', loginHint, domain } = {}) {
  const client = loadClient(kind);
  if (!client) throw new Error('Add your Google OAuth client file first.');
  if (pending) pending.cancel();

  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const expectedState = b64url(crypto.randomBytes(16));

  const server = http.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const redirectUri = `http://127.0.0.1:${server.address().port}`;

  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const params = {
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: expectedState,
    access_type: 'offline',
    prompt: loginHint ? 'consent' : 'select_account consent', // let the user pick which Google account
    include_granted_scopes: 'true',
  };
  if (loginHint) params.login_hint = loginHint;
  if (domain) params.hd = domain; // only offer accounts from the company's domain
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  let timer;
  let code;
  try {
    code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Sign-in timed out. Please try again.')), 5 * 60 * 1000);
      pending = { cancel: () => reject(new Error('CANCELLED')) };
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirectUri);
        if (u.pathname !== '/') { res.writeHead(404).end(); return; }
        const error = u.searchParams.get('error');
        const ok = !error && u.searchParams.get('state') === expectedState && u.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ok
          ? donePage("You're signed in", 'You can close this tab and go back to Communication Hub.')
          : donePage("Sign-in didn't finish", 'Go back to Communication Hub and try again.'));
        if (ok) resolve(u.searchParams.get('code'));
        else reject(new Error(error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : `Sign-in failed (${error || 'state mismatch'}).`));
      });
      shell.openExternal(url.toString());
    });
  } finally {
    clearTimeout(timer);
    pending = null;
    server.close();
    server.closeAllConnections?.();
  }

  return tokenRequest({
    client_id: client.id,
    client_secret: client.secret,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
}

function applyTokens(session, tok) {
  session.access_token = tok.access_token;
  session.expires_at = Date.now() + (tok.expires_in - 60) * 1000;
  if (tok.refresh_token) session.refresh_token = tok.refresh_token;
  if (tok.scope) session.scopes = [...new Set([...(session.scopes || []), ...tok.scope.split(' ')])];
}

const revoke = (token) => {
  if (token) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {});
};

/** Signs in a Google account (the first one, or another one added later) and makes it the active account. */
async function signIn(kind = 'personal') {
  if (!CLIENT_FILES[kind]) throw new Error(`Unknown account type: ${kind}`);
  const { domain } = kind === 'work' ? workAccount() : {};
  const tok = await authorize(BASE_SCOPES, { kind, domain });
  const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  });
  if (!res.ok) throw new Error(`Couldn't read your Google profile (${res.status}).`);
  const profile = await res.json();
  // The hd parameter only filters the chooser; check the account really belongs to the company.
  if (domain && profile.hd !== domain) {
    revoke(tok.refresh_token || tok.access_token);
    throw new Error(`Use your ${domain} account for the work sign-in.`);
  }
  // Signing in to an account that's already here refreshes it instead of adding a copy.
  const session = { scopes: [], client: kind, profile };
  applyTokens(session, tok);
  const i = accounts.findIndex((a) => idOf(a) === profile.sub);
  if (i >= 0) accounts[i] = session; else accounts.push(session);
  activeId = profile.sub;
  saveSession();
  events.emit('changed');
}

// Extra permissions asked for later, from inside the app.
const FEATURE_SCOPES = { chat: CHAT_SCOPES, calendar: CALENDAR_SCOPES };

async function connect(feature) {
  const session = active();
  if (!session) throw new Error('Not signed in.');
  const scopes = FEATURE_SCOPES[feature];
  if (!scopes) throw new Error(`Unknown feature: ${feature}`);
  const tok = await authorize(scopes, { kind: session.client || 'personal', loginHint: session.profile.email });
  applyTokens(session, tok);
  saveSession();
  events.emit('changed');
}

function cancel() {
  if (pending) pending.cancel();
}

/** A valid access token for the given account (the active one by default), refreshing it if needed. */
async function getAccessToken(force = false, id = null) {
  const session = account(id);
  if (!session) throw new Error('NOT_SIGNED_IN');
  if (!force && session.access_token && Date.now() < session.expires_at) return session.access_token;
  const key = idOf(session);
  if (!refreshing.has(key)) {
    refreshing.set(key, (async () => {
      const client = loadClient(session.client || 'personal'); // sessions from before work accounts are personal
      try {
        if (!client) throw Object.assign(new Error('The Google client for this account is missing.'), { code: 'invalid_grant' });
        const tok = await tokenRequest({
          client_id: client.id,
          client_secret: client.secret,
          refresh_token: session.refresh_token,
          grant_type: 'refresh_token',
        });
        applyTokens(session, tok);
        saveSession();
        return session.access_token;
      } catch (err) {
        if (err.code === 'invalid_grant' && accounts.includes(session)) {
          dropAccount(key);
          events.emit('changed', `Your Google sign-in for ${session.profile?.email || 'an account'} expired. Please sign in again.`);
        }
        throw err;
      } finally {
        refreshing.delete(key);
      }
    })());
  }
  return refreshing.get(key);
}

function dropAccount(id) {
  accounts = accounts.filter((a) => idOf(a) !== id);
  if (activeId === id) activeId = idOf(accounts[0]);
  saveSession();
}

/** Shows another signed-in account in the window. */
function switchTo(id) {
  if (!account(id) || id === activeId) return false;
  activeId = id;
  saveSession();
  events.emit('changed');
  return true;
}

/** Signs one account out (the active one by default); the next account, if any, becomes active. */
async function signOut(id = null) {
  const session = account(id);
  if (!session) return;
  dropAccount(idOf(session));
  events.emit('changed');
  revoke(session.refresh_token);
}

async function signOutAll() {
  const tokens = accounts.map((a) => a.refresh_token);
  accounts = [];
  activeId = null;
  saveSession();
  events.emit('changed');
  tokens.forEach(revoke);
}

// Self-test only (MULTI_TEST): a stand-in second account that reuses the active account's tokens.
// It never revokes anything when removed, and is dropped before the test ends.
function testAddClone() {
  if (app.isPackaged) return; // test helper: never in the installed app
  const a = active();
  if (!a) return null;
  const clone = JSON.parse(JSON.stringify(a));
  clone.profile = { ...clone.profile, sub: 'self-test-clone', email: 'second@example.com', name: 'Second Account', picture: null };
  accounts.push(clone);
  return 'self-test-clone';
}
function testRemoveClone() {
  if (app.isPackaged) return; // test helper: never in the installed app
  if (!account('self-test-clone')) return;
  dropAccount('self-test-clone');
  events.emit('changed');
}

module.exports = {
  testAddClone, testRemoveClone,
  events, loadSession, savesPending, state, signIn, connect, cancel, signOut, signOutAll, switchTo, getAccessToken, importClient,
  accountIds, accountSummary,
};
