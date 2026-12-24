// GIF search for Chat, from KLIPY (klipy.com). Google's own GIF service is closed to other apps. The key is in
// gif-key.json, { "klipy": "..." }, next to package.json or in userData; without one, search isn't offered.
// The search runs here so the key stays out of the page. KLIPY asks that its GIFs are always loaded from
// their own address and never copied, so a GIF is sent as a link and Chat shows the picture.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const MEDIA = /^https:\/\/static\d?\.klipy\.com\/\S+$/i;

function key() {
  for (const dir of [app.getPath('userData'), app.getAppPath()]) {
    try {
      const k = JSON.parse(fs.readFileSync(path.join(dir, 'gif-key.json'), 'utf8').replace(/^\uFEFF/, '')).klipy;
      if (/^[\w-]{8,200}$/.test(k)) return k;
    } catch { /* not there */ }
  }
  return null;
}

/** GIFs for q, or the popular ones when q is empty: { list: [{ title, preview, width, height, url }], more } */
async function search({ q, page } = {}) {
  const k = key();
  if (!k) throw new Error('GIF search isn\'t set up.');
  const words = String(q || '').trim().slice(0, 100);
  const u = new URL(`https://api.klipy.com/api/v1/${k}/gifs/${words ? 'search' : 'trending'}`);
  if (words) u.searchParams.set('q', words);
  u.searchParams.set('page', String(Math.max(1, Math.trunc(Number(page)) || 1)));
  u.searchParams.set('per_page', '24');
  u.searchParams.set('content_filter', 'high');
  let body;
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(r.status === 429 ? 'Too many GIF searches right now. Try again later.' : `GIF search failed (${r.status}).`);
    body = await r.json();
  } catch (e) {
    // Never pass on an error that could hold the address, which has the key in it.
    throw new Error(/^(Too many|GIF search failed)/.test(e.message) ? e.message : 'GIF search couldn\'t be reached.');
  }
  const list = (body?.data?.data || []).map((g) => {
    const pick = (...sizes) => sizes.map((s) => g?.file?.[s]?.gif).find((f) => MEDIA.test(f?.url || ''));
    const small = pick('sm', 'xs', 'md', 'hd');
    const full = pick('md', 'hd', 'sm');
    return small && full ? { title: String(g.title || 'GIF').slice(0, 200), preview: small.url, width: Number(small.width) || 1, height: Number(small.height) || 1, url: full.url } : null;
  }).filter(Boolean);
  return { list, more: !!body?.data?.has_next };
}

module.exports = { enabled: () => !!key(), search };
