'use strict';
/* Building blocks for the Chat view: message formatting, emoji, pop-up menus and dialogs. */

// ---------- emoji ----------

const EMOJI = [
  ['Smileys', '😀 grinning|😃 smiley|😄 smile|😁 grin|😆 laughing|😅 sweat_smile|🤣 rofl|😂 joy|🙂 slight_smile|🙃 upside_down|😉 wink|😊 blush|😇 innocent|🥰 smiling_hearts|😍 heart_eyes|🤩 star_struck|😘 kissing_heart|😋 yum|😜 winking_tongue|🤪 zany|🤑 money_mouth|🤗 hugging|🤭 hand_over_mouth|🤫 shushing|🤔 thinking|🫡 salute|🤐 zipper_mouth|🤨 raised_eyebrow|😐 neutral|😶 no_mouth|😏 smirk|😒 unamused|🙄 rolling_eyes|😬 grimacing|😌 relieved|😔 pensive|😴 sleeping|😷 mask|🤒 sick|🤕 hurt|🤯 mind_blown|🥳 partying|😎 sunglasses|🤓 nerd|🧐 monocle|😕 confused|😟 worried|🙁 frowning|😮 open_mouth|😲 astonished|😳 flushed|🥺 pleading|😢 cry|😭 sob|😱 scream|😖 confounded|😩 weary|😫 tired|🥱 yawning|😤 triumph|😡 rage|😠 angry|🤬 cursing|💀 skull|💩 poop|🤖 robot|👻 ghost'],
  ['People', '👍 thumbsup|👎 thumbsdown|👌 ok_hand|🤌 pinched_fingers|✌️ victory|🤞 crossed_fingers|🤟 love_you|🤘 metal|🤙 call_me|👈 point_left|👉 point_right|👆 point_up|👇 point_down|☝️ index_up|👋 wave|🤚 raised_back|✋ raised_hand|🖖 vulcan|👏 clap|🙌 raised_hands|🫶 heart_hands|👐 open_hands|🤝 handshake|🙏 pray|✍️ writing|💪 muscle|👀 eyes|🧠 brain|🤷 shrug|🤦 facepalm|🙋 raising_hand|🙇 bow|💁 tipping_hand|🏃 running|💃 dancer|🕺 man_dancing'],
  ['Nature and food', '🐶 dog|🐱 cat|🐭 mouse|🦊 fox|🐻 bear|🐼 panda|🦁 lion|🐸 frog|🐵 monkey|🦄 unicorn|🐝 bee|🦋 butterfly|🐢 turtle|🐙 octopus|🌵 cactus|🌲 tree|🌱 seedling|🌸 blossom|🌻 sunflower|🌞 sun|🌙 moon|⭐ star|🌈 rainbow|☁️ cloud|⚡ zap|🔥 fire|❄️ snowflake|🌊 ocean|🍎 apple|🍌 banana|🍓 strawberry|🍕 pizza|🍔 burger|🌮 taco|🍣 sushi|🍜 noodles|🥗 salad|🍪 cookie|🎂 birthday|🍰 cake|🍩 doughnut|🍫 chocolate|☕ coffee|🍵 tea|🍺 beer|🍷 wine|🥂 cheers'],
  ['Activities and objects', '⚽ soccer|🏀 basketball|🏈 football|⚾ baseball|🎾 tennis|🏆 trophy|🥇 first_place|🎯 dart|🎮 video_game|🎲 dice|🎨 art|🎵 music|🎸 guitar|🎉 tada|🎊 confetti|🎁 gift|🎈 balloon|🚗 car|✈️ airplane|🚀 rocket|🏠 house|🏢 office|🏖️ beach|⛰️ mountain|📱 phone|💻 laptop|🖥️ desktop|🖨️ printer|📷 camera|📞 telephone|⏰ alarm|⏳ hourglass|💡 bulb|🔋 battery|💰 money|💳 credit_card|📈 chart_up|📉 chart_down|📊 bar_chart|📅 calendar|📌 pushpin|📎 paperclip|✏️ pencil|📝 memo|📁 folder|🔒 lock|🔑 key|🔨 hammer|🔧 wrench|📦 package|✉️ envelope|🔔 bell|🛠️ tools'],
  ['Symbols', '❤️ heart|🧡 orange_heart|💛 yellow_heart|💚 green_heart|💙 blue_heart|💜 purple_heart|🖤 black_heart|💔 broken_heart|💯 hundred|✅ check|☑️ checked|❌ x|❎ cross|➕ plus|➖ minus|❓ question|❗ exclamation|‼️ double_exclamation|⚠️ warning|🚫 no_entry|⛔ stop|♻️ recycle|💤 zzz|💥 boom|💫 dizzy|💬 speech|💭 thought|🔴 red_circle|🟡 yellow_circle|🟢 green_circle|🔵 blue_circle|⬆️ up|⬇️ down|➡️ right|⬅️ left|🔁 repeat|🆗 ok|🆕 new|🔗 link'],
].map(([group, list]) => ({ group, items: list.split('|').map((x) => { const i = x.indexOf(' '); return { char: x.slice(0, i), name: x.slice(i + 1) }; }) }));
const ALL_EMOJI = EMOJI.flatMap((g) => g.items);

const RecentEmoji = {
  key: 'chat-recent-emoji',
  get() {
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(this.key) || '[]'); } catch { /* start fresh */ }
    return [...new Set([...(Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : []), '👍', '❤️', '😆'])].slice(0, 16);
  },
  add(char) { localStorage.setItem(this.key, JSON.stringify([char, ...this.get().filter((c) => c !== char)].slice(0, 16))); },
};

// ---------- pop-ups ----------

let closePopup = () => {};

/** Shows el next to an element, kept on screen. Closes on Esc, an outside click, or another pop-up. */
function popup(anchor, el, { onClose } = {}) {
  closePopup();
  const back = document.activeElement;
  el.classList.add('chat-popup');
  document.body.append(el);
  const a = anchor.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const below = a.bottom + 4 + r.height <= innerHeight - 8;
  el.style.left = `${Math.max(8, Math.min(a.left, innerWidth - r.width - 8))}px`;
  el.style.top = `${Math.max(8, below ? a.bottom + 4 : a.top - r.height - 4)}px`;
  const outside = (e) => { if (!el.contains(e.target)) closePopup(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePopup(); if (back?.isConnected) back.focus(); } };
  const blur = () => closePopup();
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', key, true);
  window.addEventListener('resize', blur);
  closePopup = () => {
    closePopup = () => {};
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', key, true);
    window.removeEventListener('resize', blur);
    el.remove();
    onClose?.();
  };
  return el;
}

/** Shows a small card beside the mouse. The mouse passes through it, so it's never in the way of a click. */
function hoverCard(x, y, el) {
  el.classList.add('hover-card');
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(8, x + 14 + r.width <= innerWidth - 8 ? x + 14 : x - r.width - 10)}px`;
  el.style.top = `${Math.max(8, y + 16 + r.height <= innerHeight - 8 ? y + 16 : y - r.height - 10)}px`;
}

/** items: { label, icon, run, checked, danger, note } | '-' | null */
function popupMenu(anchor, items) {
  const shown = items.filter(Boolean);
  const el = h('div', { class: 'chat-menu', role: 'menu' }, ...shown.map((it) => (it === '-'
    ? h('div', { class: 'chat-menu-line' })
    : h('button', {
      class: `chat-menu-item${it.danger ? ' danger' : ''}`,
      role: it.checked === undefined ? 'menuitem' : 'menuitemradio',
      'aria-checked': it.checked === undefined ? null : String(!!it.checked),
      onclick: () => { closePopup(); it.run(); },
    }, icon(it.checked ? 'check' : it.icon || 'blank'),
    h('span', {}, it.label, it.note ? h('small', { class: 'muted' }, it.note) : null)))));
  el.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const b = [...el.querySelectorAll('button')];
    b[(b.indexOf(document.activeElement) + step + b.length) % b.length].focus();
  });
  popup(anchor, el);
  el.querySelector('button')?.focus();
  return el;
}

/** custom: [{ name, url, uid }] from the company's own emoji. pick gets { unicode } or { custom }. */
function emojiPicker(anchor, pick, custom = []) {
  const search = h('input', { type: 'search', placeholder: 'Search emoji', 'aria-label': 'Search emoji' });
  const list = h('div', { class: 'emoji-list' });
  const choose = (e) => { closePopup(); if (e.char) RecentEmoji.add(e.char); pick(e.char ? { unicode: e.char } : { custom: e }); };
  const btn = (e) => h('button', { class: 'emoji-btn', title: `:${e.name}:`, 'aria-label': e.name.replace(/_/g, ' '), onclick: () => choose(e) },
    e.char || h('img', { src: e.url, alt: e.name }));
  const draw = () => {
    const q = search.value.trim().toLowerCase().replace(/^:|:$/g, '').replace(/\s+/g, '_');
    const group = (title, items) => (items.length ? [h('div', { class: 'emoji-group' }, title), h('div', { class: 'emoji-grid' }, ...items.map(btn))] : []);
    const nodes = q
      ? group('Results', [...custom, ...ALL_EMOJI].filter((e) => e.name.toLowerCase().includes(q)))
      : [...group('Recently used', RecentEmoji.get().map((c) => ({ char: c, name: ALL_EMOJI.find((e) => e.char === c)?.name || 'emoji' }))),
        ...group('Custom', custom), ...EMOJI.flatMap((g) => group(g.group, g.items))];
    list.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'muted small' }, 'No emoji found')]));
  };
  search.addEventListener('input', draw);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.emoji-btn')?.click(); } });
  draw();
  popup(anchor, h('div', { class: 'emoji-picker' }, search, list));
  search.focus();
}

/** GIF search. pick gets { url, preview, title }; fromPc runs the file chooser. */
function gifPicker(anchor, pick, fromPc) {
  const search = h('input', { type: 'search', placeholder: 'Search GIPHY', 'aria-label': 'Search GIFs' });
  const cols = [h('div'), h('div')];
  const note = h('p', { class: 'muted small' });
  const list = h('div', { class: 'gif-list' }, h('div', { class: 'gif-cols' }, ...cols), note);
  let run = 0; // the newest search; answers to older ones are ignored
  let page = 0;
  let more = false;
  let busy = false;
  let tall = [0, 0];
  const load = async (fresh) => {
    if (fresh) { run++; page = 0; tall = [0, 0]; cols.forEach((c) => c.replaceChildren()); list.scrollTop = 0; } else if (busy || !more) return;
    const mine = run;
    busy = true;
    note.textContent = 'Loading…';
    const r = await hub.gifs.search({ q: search.value.trim(), page: page + 1 });
    if (mine !== run || !list.isConnected) return;
    busy = false;
    if (!r.ok) { more = false; note.textContent = r.error; return; }
    page++;
    more = r.data.more;
    for (const g of r.data.list) {
      const at = tall[0] <= tall[1] ? 0 : 1; // the shorter column
      tall[at] += g.height / g.width;
      cols[at].append(h('button', { class: 'gif-btn', title: g.title, 'aria-label': g.title, onclick: () => { closePopup(); pick(g); } },
        h('img', { src: g.preview, alt: '', loading: 'lazy', style: `aspect-ratio:${g.width}/${g.height}`, referrerpolicy: 'no-referrer' })));
    }
    note.textContent = tall[0] ? '' : 'No GIFs found';
  };
  let timer;
  let asked = ''; // each search counts toward an hourly limit, so wait for a pause in typing and don't repeat one
  const go = () => { clearTimeout(timer); const q = search.value.trim(); if (q !== asked) { asked = q; load(true); } };
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(go, 700); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  list.addEventListener('scroll', () => { if (list.scrollHeight - list.scrollTop - list.clientHeight < 200) load(); });
  popup(anchor, h('div', { class: 'emoji-picker' }, search, list,
    h('div', { class: 'gif-foot' }, h('button', { class: 'link-btn small', onclick: () => { closePopup(); fromPc(); } }, 'Choose from this PC'), h('span', { class: 'muted small' }, 'Powered By GIPHY'))),
  { onClose: () => { run++; clearTimeout(timer); } });
  search.focus();
  load(true);
}

/** A dialog over the window. body is a node; buttons: { label, primary, danger, run } — run may return false to stay open. */
function chatDialog(title, body, buttons) {
  closePopup();
  const back = document.activeElement;
  const close = () => { document.removeEventListener('keydown', key, true); el.remove(); if (back?.isConnected) back.focus(); };
  const error = h('p', { class: 'error' });
  const press = async (b, btn) => {
    btn.disabled = true;
    error.textContent = '';
    try { if (await b.run?.() !== false) close(); } catch (e) { error.textContent = explainError(e, 'Google Chat API'); } finally { btn.disabled = false; }
  };
  const btns = buttons.map((b) => {
    const btn = h('button', { class: `btn${b.primary ? ' primary' : ''}${b.danger ? ' danger-btn' : ''}`, onclick: () => press(b, btn) }, b.label);
    return btn;
  });
  const el = h('div', { class: 'chat-dialog-back' }, h('div', { class: 'chat-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('h2', {}, title), body, error, h('div', { class: 'chat-dialog-actions' }, h('button', { class: 'btn', onclick: close }, 'Cancel'), ...btns)));
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return; // keep the keyboard inside the dialog
    const f = [...el.querySelectorAll('button:not(:disabled), input, textarea')];
    const at = f.indexOf(document.activeElement);
    if (e.shiftKey ? at <= 0 : at === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0]?.focus(); }
  };
  document.addEventListener('keydown', key, true);
  el.addEventListener('pointerdown', (e) => { if (e.target === el) close(); });
  document.body.append(el);
  (el.querySelector('input, textarea') || btns[btns.length - 1])?.focus();
  return { close, primary: btns[btns.length - 1] };
}

// ---------- message text ----------

const CHAT_INLINE = new RegExp([
  '`([^`\\n]+)`',                              // 1 code
  '<((?:https?:|mailto:)[^<>|\\s]+)(?:\\|([^<>]+))?>', // 2, 3 link, maybe with its own text
  '<(users\\/[^<>\\s]+)>',                     // 4 mention
  '(?<![\\w*])\\*(?=\\S)([^*\\n]*[^*\\s])\\*(?![\\w*])', // 5 bold
  '(?<![\\w_/])_(?=\\S)([^_\\n]*[^_\\s])_(?![\\w_])',   // 6 italic
  '(?<![\\w~])~(?=\\S)([^~\\n]*[^~\\s])~(?![\\w~])',    // 7 strikethrough
  ':([a-zA-Z0-9_+-]+):',                       // 8 custom emoji
  '(https?:\\/\\/[^\\s<>"]+[^\\s<>"\'.,;:!?)\\]])', // 9 plain link
].join('|'), 'g');

// Google puts a backslash before a character that isn't formatting: "Hi\!" is just "Hi!". Those characters are
// set aside as private-use ones while the markup is read, then put back.
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const SET_ASIDE = /[\uE021-\uE07E]/g;
const setAside = (s) => s.replace(ESCAPED, (_x, c) => String.fromCharCode(0xE000 + c.charCodeAt(0)));
const putBack = (s, before = '') => s.replace(SET_ASIDE, (c) => before + String.fromCharCode(c.charCodeAt(0) - 0xE000));
const slashes = (s) => String(s || '').split('\\').length;

// The Markdown way of writing a mention or a company emoji, <chat-user data-user="users/123"></chat-user>.
const CHAT_TAG = /\\?<chat\\?-(user|emoji)\s([^<>]*)>(?:\s*\\?<\\?\/chat\\?-\1\\?>)?/g;
const chatTag = (whole, _kind, attrs) => {
  const at = (name) => attrs.replace(/\\/g, '').match(new RegExp(`data-${name}="([^"]*)"`))?.[1];
  if (/^users\/[^<>\s]+$/.test(at('user') || '')) return `<${at('user')}>`;
  return at('email') ? `@${at('email')}` : at('emoji-name') || whole;
};

/** Message text without the stray backslash in "Hi\!", and with mentions the way Google Chat writes them, <users/123>. */
const cleanText = (s) => String(s || '').replace(/\\!/g, '!').replace(CHAT_TAG, chatTag);

// A GIF from the GIF picker is sent as its address. The picture is shown in its place. So are pasted GIPHY and Tenor ones.
const GIF_LINK = /<?https:\/\/(?:media\d*\.giphy|i\.giphy|media\d*\.tenor|c\.tenor)\.com\/[^\s<>|]+?\.gif(?:\?[^\s<>|]*)?(?:\|[^<>]*)?>?/gi;
const gifLinks = (s) => [...new Set([...String(s || '').matchAll(GIF_LINK)].map((m) => m[0].replace(/^<|(\|.*)?>$/g, '')))].slice(0, 5);

/** Message text without links that have no words, like "[](https://…/funny.gif)". Google adds one for each GIF, which
    is shown as a picture anyway. shown: false if there is no picture, to leave the bare address instead. */
const dropEmptyLinks = (s, shown = true) => String(s || '')
  .replace(/\\?\[\\?\]\\?\((https?:[^\s()]+?)\\?\)/g, shown ? '' : '$1').replace(/<(https?:[^\s<>|]+)\|\s*>/g, shown ? '' : '$1').replace(GIF_LINK, shown ? '' : '$&').replace(/^\s*\n|\s+$/g, '');

/** Turns Google Chat's text markup into elements. Everything goes in as text, never as HTML.
    who(userName) → { name, me }; emoji(name) → picture address or null. plain: the message without markup, if
    known. When it has just as many backslashes, they were typed (as in \\server\files) and are kept. */
function chatText(text, { who, emoji, plain: typed }) {
  const prepare = typed && slashes(typed) >= slashes(text) ? cleanText : (s) => setAside(cleanText(s));
  const inline = (s) => {
    const out = [];
    let last = 0;
    for (const m of s.matchAll(CHAT_INLINE)) {
      let node = null;
      if (m[1]) node = h('code', {}, putBack(m[1], '\\'));
      else if (m[2]) node = h('a', { href: putBack(m[2]), 'data-ext': '', title: putBack(m[2]) }, putBack(m[3] || m[2].replace(/^mailto:/, '')));
      else if (m[4]) { const u = who(m[4]); node = h('span', { class: `mention${u.me ? ' me' : ''}`, ...u.attrs }, `@${u.name}`); }
      else if (m[5]) node = h('strong', {}, ...inline(m[5]));
      else if (m[6]) node = h('em', {}, ...inline(m[6]));
      else if (m[7]) node = h('s', {}, ...inline(m[7]));
      else if (m[8]) { const src = emoji(m[8]); if (src) node = h('img', { class: 'custom-emoji', src, alt: `:${m[8]}:`, title: `:${m[8]}:` }); }
      else if (m[9]) node = h('a', { href: putBack(m[9]), 'data-ext': '' }, putBack(m[9]));
      if (!node) continue;
      if (m.index > last) out.push(putBack(s.slice(last, m.index)));
      out.push(node);
      last = m.index + m[0].length;
    }
    if (last < s.length) out.push(putBack(s.slice(last)));
    return out;
  };

  const box = h('div', { class: 'msg-text' });
  String(text || '').split(/```\n?([\s\S]*?)\n?```/g).forEach((part, i) => {
    if (i % 2) { box.append(h('pre', {}, part)); return; }
    if (!part) return;
    let block = null; // the list or quote being filled
    let plain = [];
    const flush = () => { if (plain.length) box.append(h('div', {}, ...inline(plain.join('\n')))); plain = []; };
    for (const line of prepare(part.replace(/^\n|\n$/g, '')).split('\n')) {
      const m = line.match(/^(\s*)([*-]|\d+\.)\s+(.*)$/) || line.match(/^()(>)\s?(.*)$/);
      const kind = !m ? null : m[2] === '>' ? 'blockquote' : /\d/.test(m[2]) ? 'ol' : 'ul';
      if (!kind) { block = null; plain.push(line); continue; }
      flush();
      if (block?.tagName.toLowerCase() !== kind) { block = h(kind, kind === 'ol' ? { start: parseInt(m[2], 10) } : {}); box.append(block); }
      block.append(kind === 'blockquote' ? h('div', {}, ...inline(m[3])) : h('li', { style: m[1].length > 1 ? 'margin-left:20px' : null }, ...inline(m[3])));
    }
    flush();
  });
  const only = String(text || '').trim();
  if (only && /^(?:\p{Extended_Pictographic}[\u{FE0F}\u{1F3FB}-\u{1F3FF}\u200D]*\s*){1,6}$/u.test(only)) box.classList.add('big-emoji');
  return box;
}

/** Cards sent by Chat apps: their text, pictures and links. Buttons that run something in the app open in Google Chat. */
function chatCards(m) {
  const plain = (html) => new DOMParser().parseFromString(String(html || '').replace(/<br\s*\/?>/gi, '\n'), 'text/html').body.textContent;
  const link = (o) => o?.onClick?.openLink?.url;
  const button = (b) => (/^https?:/i.test(link(b) || '') ? h('a', { class: 'btn', href: link(b), 'data-ext': '' }, plain(b.text) || 'Open') : null);
  const image = (src, alt) => (/^https:/i.test(src || '') ? h('img', { class: 'card-img', src, alt: alt || '', referrerpolicy: 'no-referrer' }) : null);
  const widget = (w) => {
    if (w.textParagraph) return h('p', {}, plain(w.textParagraph.text));
    if (w.decoratedText) return h('p', {}, w.decoratedText.topLabel ? h('small', { class: 'muted' }, plain(w.decoratedText.topLabel), '\n') : null, plain(w.decoratedText.text), w.decoratedText.bottomLabel ? h('small', { class: 'muted' }, '\n', plain(w.decoratedText.bottomLabel)) : null, button(w.decoratedText.button || {}));
    if (w.image) return image(w.image.imageUrl, w.image.altText);
    if (w.buttonList) return h('div', { class: 'card-buttons' }, ...(w.buttonList.buttons || []).map(button));
    if (w.divider) return h('hr');
    if (w.columns) return h('div', {}, ...(w.columns.columnItems || []).flatMap((c) => (c.widgets || []).map(widget)));
    return null;
  };
  return (m.cardsV2 || []).map(({ card }) => h('div', { class: 'chat-card' },
    card?.header ? h('div', { class: 'chat-card-head' }, h('strong', {}, plain(card.header.title)), card.header.subtitle ? h('div', { class: 'muted small' }, plain(card.header.subtitle)) : null) : null,
    ...(card?.sections || []).flatMap((s) => [s.header ? h('div', { class: 'muted small' }, plain(s.header)) : null, ...(s.widgets || []).map(widget)])));
}
