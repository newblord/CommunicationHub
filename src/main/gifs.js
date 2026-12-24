// GIF search for Chat, from GIPHY (giphy.com). Google's own GIF search is closed to other apps. The key is in
// gif-key.json, { "giphy": "..." }, next to package.json or in userData.
// The search runs here so the key stays out of the page. GIPHY asks that its GIFs are always loaded from their
// own address, unchanged, and never copied, so a GIF is sent as a link and Chat shows the picture.
// GIPHY's optional tracking of which GIFs people see, click and send is left out.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const MEDIA = /^https:\/\/(?:media\d*|i)\.giphy\.com\/\S+$/i;
const PAGE = 48; // a new key allows 100 requests an hour and 50 GIFs in each, so ask for plenty at once
const LAST = { search: 4999, trending: 499 }; // the furthest GIPHY goes

function key() {
  for (const dir of [app.getPath('userData'), app.getAppPath()]) {
    try {
      const k = String(JSON.parse(fs.readFileSync(path.join(dir, 'gif-key.json'), 'utf8').replace(/^\uFEFF/, '')).giphy || '').trim();
      if (/^[\w-]{8,200}$/.test(k)) return k;
    } catch { /* not there */ }
  }
  return null;
}

/** GIFs for q, or the popular ones when q is empty: { list: [{ title, preview, width, height, url }], more } */
async function search({ q, page } = {}) {
  const k = key();
  if (!k) throw new Error('GIF search isn\'t set up yet.');
  const words = String(q || '').trim().slice(0, 50);
  const kind = words ? 'search' : 'trending';
  const offset = (Math.max(1, Math.trunc(Number(page)) || 1) - 1) * PAGE;
  if (offset > LAST[kind]) return { list: [], more: false };
  const u = new URL(`https://api.giphy.com/v1/gifs/${kind}`);
  u.search = new URLSearchParams({ api_key: k, ...(words ? { q: words } : {}), limit: PAGE, offset, rating: 'g' });
  let r;
  let body;
  try {
    r = await fetch(u, { signal: AbortSignal.timeout(15000) });
    body = await r.json().catch(() => null);
  } catch {
    // Never pass on the error itself: it could hold the address, which has the key in it.
    throw new Error('GIF search couldn\'t be reached.');
  }
  if (r.status === 429) throw new Error('Too many GIF searches this hour. Try again later.');
  if (r.status === 401 || r.status === 403) throw new Error('GIPHY didn\'t accept the key for GIF search.');
  if (!r.ok || !Array.isArray(body?.data)) throw new Error(`GIF search failed (${r.status}).`);
  const list = body.data.map((g) => {
    const im = g?.images || {};
    const small = im.fixed_width || {};
    const preview = [small.webp, small.url, im.original?.webp, im.original?.url].find((x) => MEDIA.test(x || ''));
    const url = [im.downsized_medium?.url, im.downsized_large?.url, im.original?.url, im.downsized?.url].find((x) => MEDIA.test(x || '')); // up to 5 MB
    const size = small.width ? small : im.original || {};
    return preview && url ? { title: String(g.alt_text || g.title || 'GIF').slice(0, 200), preview, width: Number(size.width) || 1, height: Number(size.height) || 1, url } : null;
  }).filter(Boolean);
  const next = offset + body.data.length;
  return { list, more: body.data.length > 0 && next < (body.pagination?.total_count ?? Infinity) && offset + PAGE <= LAST[kind] };
}

module.exports = { search };
