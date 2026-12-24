// Authorized calls to Google APIs. Runs in the main process so tokens never reach the UI.
const auth = require('./auth');

const ALLOWED_HOSTS = new Set([
  'gmail.googleapis.com',
  'www.googleapis.com',       // Calendar
  'chat.googleapis.com',
  'meet.googleapis.com',
  'people.googleapis.com',
]);

// accountId: which signed-in account to call as. The window passes the account it is showing, so a
// request started just before switching accounts can never run as the other account.
async function request({ method = 'GET', url, query, body, rawBody, contentType, accountId = null, binary = false }) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, status: 0, message: 'Bad URL' }; }
  if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname)) {
    return { ok: false, status: 0, message: `Blocked request to ${u.hostname}` };
  }
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || v === '') continue;
    for (const item of [].concat(v)) u.searchParams.append(k, String(item));
  }

  const send = async (forceRefresh) => {
    const token = await auth.getAccessToken(forceRefresh, accountId);
    const headers = { Authorization: `Bearer ${token}` };
    let payload;
    if (rawBody !== undefined) { payload = rawBody; headers['Content-Type'] = contentType; }
    else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    return fetch(u, { method, headers, body: payload });
  };

  try {
    let res = await send(false);
    if (res.status === 401) res = await send(true);
    if (binary && res.ok) return { ok: true, data: Buffer.from(await res.arrayBuffer()) };
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = text; }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        reason: data?.error?.status,
        message: data?.error?.message || `Request failed (${res.status})`,
      };
    }
    return { ok: true, data };
  } catch (err) {
    if (err.message === 'NOT_SIGNED_IN') return { ok: false, status: 401, message: 'Not signed in' };
    return { ok: false, status: 0, message: err.code === 'invalid_grant' ? 'Signed out' : `Network error: ${err.message}` };
  }
}

module.exports = { request };
