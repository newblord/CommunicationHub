// New mail for the signed-in accounts that are NOT on screen. (The window checks the account it
// shows.) Every minute: a cheap profile call per account; only when its mailbox changed do we
// count unread mail and announce new messages.
const google = require('./google');
const auth = require('./auth');

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const INTERVAL = 60 * 1000;
let query = 'is:unread in:inbox newer_than:2d'; // the self-test may widen this

let deps = null; // { notify({ title, body, onClick }), onUnread(map) }
const accts = new Map(); // id -> { history, seen: Set|null, unread }
let timer = null;
let running = false;

const header = (m, name) => m?.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value || '';
function sender(from) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>/.exec(from || '');
  return m ? (m[1].trim() || m[2]) : (from || '').trim();
}

async function checkAccount(id) {
  const call = (url, query) => google.request({ url, query, accountId: id });
  const prof = await call(`${GMAIL}/profile`);
  if (!prof.ok) return;
  const st = accts.get(id) || { history: null, seen: null, unread: 0 };
  accts.set(id, st);
  if (st.history === prof.data.historyId) return;
  st.history = prof.data.historyId;

  const inbox = await call(`${GMAIL}/labels/INBOX`);
  if (inbox.ok) st.unread = inbox.data.threadsUnread || 0;

  const list = await call(`${GMAIL}/messages`, { q: query, maxResults: 10 });
  if (!list.ok) return;
  const msgs = list.data.messages || [];
  if (st.seen) {
    const who = auth.accountSummary(id);
    for (const m of msgs.filter((x) => !st.seen.has(x.id)).slice(0, 3)) {
      const d = await call(`${GMAIL}/messages/${m.id}`, { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
      if (!d.ok) continue;
      deps.notify({
        title: sender(header(d.data, 'From')) || 'New mail',
        body: `${header(d.data, 'Subject') || '(no subject)'}\nTo ${who?.email || 'another account'}`,
        onClick: () => deps.openMail(id, d.data.threadId),
      });
    }
  } else {
    st.seen = new Set(); // first look at this account: remember what's there, announce only what comes next
  }
  msgs.forEach((m) => st.seen.add(m.id));
}

async function tick() {
  if (running) return;
  running = true;
  try {
    const { all, active } = auth.accountIds();
    for (const id of [...accts.keys()]) if (!all.includes(id)) accts.delete(id); // signed out
    // The account on screen is the window's job; start fresh if it goes back to the background later.
    if (active) accts.delete(active);
    for (const id of all) {
      if (id === active) continue;
      try { await checkAccount(id); } catch { /* try again next time */ }
    }
  } finally {
    running = false;
    deps.onUnread(unread());
  }
}

/** Unread inbox conversations for each background account: { id: count }. */
function unread() {
  const out = {};
  for (const [id, st] of accts) out[id] = st.unread || 0;
  return out;
}

function init(d) {
  deps = d;
  clearInterval(timer);
  timer = setInterval(tick, INTERVAL);
  setTimeout(tick, 5000);
}

/** Check right away (after switching or adding accounts). */
function refresh() { setTimeout(tick, 1500); }

/** Self-test only (BG_TEST): forget the newest unread email so the next check announces it again. */
function testForgetNewest(id) {
  if (require('electron').app.isPackaged) return; // test helper: never in the installed app
  const st = accts.get(id);
  const newest = st?.seen && [...st.seen][0];
  if (!newest) return false;
  st.seen.delete(newest);
  st.history = null; // make the next check look at the mailbox even though nothing changed
  return true;
}

/** Self-test only (BG_TEST): also watch read mail, so the test works on an inbox with nothing unread. */
function testWatchReadMail() {
  if (require('electron').app.isPackaged) return; // test helper: never in the installed app
  query = 'in:inbox newer_than:14d';
}

module.exports = { init, refresh, unread, testForgetNewest, testWatchReadMail };
