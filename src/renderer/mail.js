'use strict';
/* Mail view, backed by the Gmail API. */

const SYSTEM_FOLDERS = [
  { id: 'INBOX', name: 'Inbox', icon: 'inbox' },
  { id: 'STARRED', name: 'Starred', icon: 'star' },
  { id: 'SENT', name: 'Sent', icon: 'send' },
  { id: 'DRAFT', name: 'Drafts', icon: 'draft' },
  { id: 'ALL', name: 'All mail', icon: 'all' },
  { id: 'SPAM', name: 'Spam', icon: 'spam' },
  { id: 'TRASH', name: 'Trash', icon: 'trash' },
];

const EMAIL_CSS = `
  html,body{margin:0;background:#fff}
  body{padding:2px;font:14px/1.55 "Segoe UI",system-ui,sans-serif;color:#1f2328;overflow-wrap:anywhere}
  img{max-width:100%;height:auto}
  pre.plain{white-space:pre-wrap;font:inherit;margin:0}
  a{color:#2f5bd3}
  blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccd3e0;padding-left:1ex;color:#555}
  table{max-width:100%}
  html{overflow-y:hidden;overflow-x:auto}
  #hub-wrap{display:flow-root}`;

const header = (msg, name) =>
  msg?.payload?.headers?.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value || '';

/** Pulls the readable body, attachments and inline (cid:) images out of a Gmail message payload. */
function extractParts(payload) {
  const out = { html: '', text: '', attachments: [], inline: {} };
  const walk = (p) => {
    if (!p) return;
    const mt = (p.mimeType || '').toLowerCase();
    const hdrs = p.headers || [];
    const get = (n) => hdrs.find((x) => x.name.toLowerCase() === n)?.value || '';
    const cid = get('content-id').replace(/[<>]/g, '').trim();
    const disposition = get('content-disposition').toLowerCase();

    if (cid && mt.startsWith('image/') && (p.body?.attachmentId || p.body?.data)) {
      out.inline[cid] = { attachmentId: p.body.attachmentId, data: p.body.data, mimeType: mt };
    }
    if (p.body?.attachmentId || (p.filename && p.body?.data && !mt.startsWith('text/'))) {
      if (p.filename && p.body?.attachmentId && !(cid && disposition.startsWith('inline'))) {
        out.attachments.push({ name: p.filename, size: p.body.size, attachmentId: p.body.attachmentId });
      }
      return;
    }
    const charset = (get('content-type').match(/charset="?([^";]+)/i) || [])[1];
    if (mt === 'text/html' && p.body?.data && !out.html) out.html = decodeText(p.body.data, charset);
    else if (mt === 'text/plain' && p.body?.data && !out.text) out.text = decodeText(p.body.data, charset);
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  doc.querySelectorAll('style,script,head,title').forEach((n) => n.remove());
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
  doc.querySelectorAll('p,div,tr,li,h1,h2,h3,h4,h5,h6,blockquote').forEach((n) => n.append('\n'));
  return (doc.body?.textContent || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Renders untrusted email HTML in a sandboxed iframe: no scripts, no forms, remote content blocked unless allowed. */
function emailFrame(html, allowRemote, onLink) {
  const remote = allowRemote ? ' https: http:' : '';
  const csp = `default-src 'none'; img-src data:${remote}; style-src 'unsafe-inline'${remote}; font-src data:${remote}`;
  const frame = h('iframe', { class: 'email-frame', sandbox: 'allow-same-origin', referrerpolicy: 'no-referrer', title: 'Message' });
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<style>${EMAIL_CSS}</style></head><body><div id="hub-wrap">${html}</div></body></html>`;
  frame.addEventListener('load', () => {
    const doc = frame.contentDocument;
    if (!doc) return;
    // Measure a wrapper around the email, not the page: many emails set html/body to 100% height,
    // which would tie the measurement to the frame's own size and leave a small scrolling box.
    const wrap = doc.getElementById('hub-wrap');
    let fitting = false;
    const fit = () => {
      if (!wrap || fitting) return;
      fitting = true;
      const root = doc.documentElement;
      // Emails built for a wider screen are shrunk to fit (not below 55%); past that they scroll sideways.
      wrap.style.zoom = '';
      const natural = root.scrollWidth; // includes content that overflows to the right
      const avail = root.clientWidth;
      if (natural > avail + 2) {
        let zoom = avail / natural;
        wrap.style.zoom = String(Math.max(0.55, zoom));
        // The page margins don't shrink with the email, so a few pixels can still stick out: take them off too.
        if (zoom > 0.55 && root.scrollWidth > avail) {
          zoom *= avail / root.scrollWidth;
          wrap.style.zoom = String(Math.max(0.55, Math.floor(zoom * 1000) / 1000));
        }
      }
      const scrollbar = root.scrollWidth > root.clientWidth ? 18 : 0; // wide emails scroll sideways
      const bottom = wrap.getBoundingClientRect().bottom + (doc.defaultView?.scrollY || 0);
      frame.style.height = `${Math.max(30, Math.ceil(bottom) + 8 + scrollbar)}px`;
      fitting = false;
    };
    fit();
    doc.addEventListener('load', fit, true); // images finishing
    try { new doc.defaultView.ResizeObserver(() => requestAnimationFrame(fit)).observe(wrap); } catch { /* older engines: timers below */ }
    setTimeout(fit, 250);
    setTimeout(fit, 1500);
    doc.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href]');
      if (!a) return;
      e.preventDefault();
      onLink(a.getAttribute('href'));
    });
  });
  return frame;
}

// Panel widths in Mail, in pixels. The reader takes whatever is left, but never less than READER_MIN.
const PANELS = {
  folders: { min: 150, max: 360, normal: 210, label: 'Resize the folder list' },
  list: { min: 260, max: 800, normal: 380, label: 'Resize the email list' },
};
const READER_MIN = 320;

class MailView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.folder = 'INBOX';
    this.query = '';
    this.threads = [];
    this.nextPage = null;
    this.openId = null;
    this.current = null;
    this.labels = [];
    this.inboxUnread = 0;
    this.listSeq = 0;
    this.readSeq = 0;
    this.seenUnread = null;

    this.build();
    if (!ctx.state.access.mail) { this.showNoAccess(); return; }
    this.loadLabels();
    this.loadList();
    this.poll();
    this.timer = setInterval(() => this.poll(), 15000);
  }

  stop() { clearInterval(this.timer); this.sizeWatch?.disconnect(); }

  get me() { return this.ctx.state.profile.email.toLowerCase(); }

  // ---------- layout ----------

  build() {
    this.searchInput = h('input', { type: 'search', placeholder: 'Search mail', 'aria-label': 'Search mail' });
    this.searchInput.addEventListener('search', () => { if (!this.searchInput.value) this.search(''); });

    this.folderList = h('div', { class: 'folder-list' });
    this.listTitle = h('div', { class: 'list-title' });
    this.listEl = h('div', { class: 'thread-list' });
    this.reader = h('section', { class: 'reader' }, emptyState('mail', 'Select a conversation to read it'));

    this.root.append(
      h('aside', { class: 'mail-folders' },
        h('button', { class: 'btn primary compose-btn', onclick: () => this.compose() }, icon('pen'), 'Compose'),
        this.folderList),
      this.divider('folders'),
      h('section', { class: 'mail-list-pane' },
        h('div', { class: 'list-toolbar' },
          h('form', { class: 'search', onsubmit: (e) => { e.preventDefault(); this.search(this.searchInput.value.trim()); } },
            icon('search'), this.searchInput),
          h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => { this.loadList(); this.refreshCounts(); } }, icon('refresh'))),
        this.listTitle,
        this.listEl),
      this.divider('list'),
      this.reader,
    );
    this.renderFolders();

    this.widths = { folders: PANELS.folders.normal, list: PANELS.list.normal, ...appSettings.mailPanels };
    this.sizeWatch = new ResizeObserver(() => requestAnimationFrame(() => this.applyWidths()));
    this.sizeWatch.observe(this.root);
    this.applyWidths();
  }

  /** The widths that fit the window right now. The chosen widths are kept, so they return when it grows. */
  fittedWidths() {
    const clamp = (k, v) => Math.min(PANELS[k].max, Math.max(PANELS[k].min, v));
    let folders = clamp('folders', this.widths.folders);
    let list = clamp('list', this.widths.list);
    const total = this.root.clientWidth;
    if (total) { // 0 while another view is showing
      list = Math.max(PANELS.list.min, Math.min(list, total - READER_MIN - folders));
      folders = Math.max(PANELS.folders.min, Math.min(folders, total - READER_MIN - list));
    }
    return { folders, list };
  }

  applyWidths() {
    const w = this.fittedWidths();
    for (const k of Object.keys(PANELS)) {
      this.root.style.setProperty(`--mail-${k}`, `${w[k]}px`);
      this.dividers[k].setAttribute('aria-valuenow', w[k]);
    }
  }

  /** Sets one panel's width, stopping where the reader would get too narrow. The other panel stays put. */
  resizePanel(key, width) {
    const now = this.fittedWidths();
    const other = key === 'folders' ? now.list : now.folders;
    const room = this.root.clientWidth - READER_MIN - other;
    this.widths = { ...now, [key]: Math.round(Math.max(PANELS[key].min, Math.min(width, PANELS[key].max, room))) };
    this.applyWidths();
  }

  saveWidths() { updateSetting({ mailPanels: this.widths }); }

  /** The line between two panels: drag it, use the arrow keys, or double-click for the normal width. */
  divider(key) {
    const p = PANELS[key];
    const el = h('div', {
      class: 'divider', role: 'separator', tabindex: '0', title: 'Drag to resize. Double-click to reset.',
      'aria-orientation': 'vertical', 'aria-label': p.label, 'aria-valuemin': p.min, 'aria-valuemax': p.max,
    });
    let drag = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, width: this.fittedWidths()[key], moved: false };
      el.setPointerCapture(e.pointerId);
      this.root.classList.add('resizing');
    });
    const follow = (e) => {
      if (!drag || (!drag.moved && e.clientX === drag.x)) return;
      drag.moved = true;
      this.resizePanel(key, drag.width + e.clientX - drag.x);
    };
    el.addEventListener('pointermove', follow);
    el.addEventListener('pointerup', follow); // end exactly where the button was released
    el.addEventListener('lostpointercapture', () => {
      if (drag?.moved) this.saveWidths();
      drag = null;
      this.root.classList.remove('resizing');
    });
    el.addEventListener('dblclick', () => { this.resizePanel(key, p.normal); this.saveWidths(); });
    el.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      this.resizePanel(key, this.fittedWidths()[key] + step);
      this.saveWidths();
    });
    (this.dividers ||= {})[key] = el;
    return el;
  }

  showNoAccess() {
    this.root.replaceChildren(h('div', { class: 'center-card' },
      icon('mail', 'big-ic'),
      h('h2', {}, 'Gmail access was not granted'),
      h('p', { class: 'muted' }, 'Sign out and sign in again, and leave the Gmail permission ticked on Google\'s consent screen.'),
      h('button', { class: 'btn primary', onclick: () => hub.auth.signOut() }, 'Sign out')));
  }

  renderFolders() {
    const user = this.labels.map((l) => ({ id: l.id, name: l.name, icon: 'label' }));
    this.folderList.replaceChildren(...[
      ...SYSTEM_FOLDERS.map((f) => this.folderButton(f)),
      user.length ? h('div', { class: 'folder-heading' }, 'Labels') : null,
      ...user.map((f) => this.folderButton(f)),
    ].filter(Boolean));
  }

  folderButton(f) {
    const count = f.id === 'INBOX' && this.inboxUnread ? this.inboxUnread : null;
    return h('button', {
      class: `folder${this.folder === f.id && !this.query ? ' active' : ''}`,
      onclick: () => this.selectFolder(f.id),
      title: f.name,
    }, icon(f.icon), h('span', { class: 'folder-name' }, f.name), count ? h('span', { class: 'folder-count' }, count) : null);
  }

  selectFolder(id) {
    this.folder = id;
    this.query = '';
    this.searchInput.value = '';
    this.renderFolders();
    this.loadList();
  }

  search(q) {
    this.query = q;
    this.renderFolders();
    this.loadList();
  }

  folderName() {
    return SYSTEM_FOLDERS.find((f) => f.id === this.folder)?.name
      || this.labels.find((l) => l.id === this.folder)?.name || 'Mail';
  }

  // ---------- data ----------

  async loadLabels() {
    try {
      const r = await api('GET', `${GMAIL}/labels`);
      this.labels = (r.labels || []).filter((l) => l.type === 'user').sort((a, b) => a.name.localeCompare(b.name));
      this.renderFolders();
    } catch { /* labels are optional */ }
  }

  async refreshCounts() {
    const inbox = await api('GET', `${GMAIL}/labels/INBOX`);
    this.inboxUnread = inbox.threadsUnread || 0;
    this.ctx.setBadge('mail', this.inboxUnread);
    this.renderFolders();
  }

  async loadList(append = false, quiet = false, size = 25) {
    const seq = ++this.listSeq;
    this.listTitle.textContent = this.query ? `Results for “${this.query}”` : this.folderName();
    if (!append && !quiet) this.listEl.replaceChildren(spinner());

    const query = { maxResults: size, pageToken: append ? this.nextPage : undefined };
    if (this.query) query.q = this.query;
    else if (this.folder !== 'ALL') query.labelIds = this.folder;
    if (!this.query && (this.folder === 'SPAM' || this.folder === 'TRASH')) query.includeSpamTrash = true;

    try {
      const res = await api('GET', `${GMAIL}/threads`, { query });
      const ids = (res.threads || []).map((t) => t.id);
      const details = await mapLimit(ids, 6, (id) => api('GET', `${GMAIL}/threads/${id}`, {
        query: { format: 'metadata', metadataHeaders: ['From', 'To', 'Subject', 'Date'] },
      }));
      if (seq !== this.listSeq) return;
      const items = details.filter(ok).map((t) => this.summarize(t));
      this.threads = append ? [...this.threads, ...items] : items;
      this.nextPage = res.nextPageToken || null;
      this.renderList();
    } catch (e) {
      if (seq !== this.listSeq || quiet) return;
      this.listEl.replaceChildren(errorState(explainError(e, 'Gmail API'), () => this.loadList()));
    }
  }

  summarize(t) {
    const msgs = t.messages || [];
    const first = msgs[0];
    const last = msgs[msgs.length - 1];
    let people;
    if (this.folder === 'SENT' || this.folder === 'DRAFT') {
      people = splitAddresses(header(last, 'To')).map(parseAddress).map((a) => a.name || a.email);
    } else {
      people = [];
      for (const m of msgs) {
        const a = parseAddress(header(m, 'From'));
        const name = a.email.toLowerCase() === this.me ? 'me' : (a.name || a.email);
        if (name && !people.includes(name)) people.push(name);
      }
    }
    const labels = new Set(msgs.flatMap((m) => m.labelIds || []));
    return {
      id: t.id,
      subject: header(first, 'Subject') || '(no subject)',
      people: people.slice(0, 3).join(', ') || '(no recipient)',
      count: msgs.length,
      snippet: decodeEntities(last?.snippet || ''),
      date: Number(last?.internalDate || 0),
      unread: msgs.some((m) => m.labelIds?.includes('UNREAD')),
      starred: labels.has('STARRED'),
    };
  }

  renderList() {
    if (!this.threads.length) {
      this.listEl.replaceChildren(emptyState('inbox', this.query ? 'No messages match your search' : 'Nothing here'));
      return;
    }
    const rows = this.threads.map((t) => {
      const star = h('button', {
        class: `star-btn${t.starred ? ' on' : ''}`,
        title: t.starred ? 'Unstar' : 'Star',
        onclick: (e) => { e.stopPropagation(); this.toggleStar(t.id, !t.starred); },
      }, icon('star'));
      return h('div', {
        class: `thread${t.unread ? ' unread' : ''}${t.id === this.openId ? ' active' : ''}`,
        tabindex: 0,
        onclick: () => this.openThread(t.id),
        onkeydown: (e) => { if (e.key === 'Enter') this.openThread(t.id); },
      },
      h('div', { class: 'thread-top' },
        h('span', { class: 'thread-from' }, t.people, t.count > 1 ? h('span', { class: 'thread-count' }, ` ${t.count}`) : null),
        h('span', { class: 'thread-date' }, fmtShort(t.date))),
      h('div', { class: 'thread-subject' }, t.subject),
      h('div', { class: 'thread-bottom' }, h('span', { class: 'thread-snippet' }, t.snippet), star));
    });
    if (this.nextPage) {
      rows.push(h('button', { class: 'btn load-more', onclick: (e) => { e.target.disabled = true; this.loadList(true); } }, 'Load more'));
    }
    this.listEl.replaceChildren(...rows);
  }

  // ---------- reading ----------

  async openThread(id) {
    this.openId = id;
    this.renderList();
    const seq = ++this.readSeq;
    this.reader.replaceChildren(spinner());
    try {
      const t = await api('GET', `${GMAIL}/threads/${id}`, { query: { format: 'full' } });
      if (seq !== this.readSeq) return;
      this.current = t;
      this.renderThread(t);
      if (t.messages.some((m) => m.labelIds?.includes('UNREAD'))) {
        api('POST', `${GMAIL}/threads/${id}/modify`, { body: { removeLabelIds: ['UNREAD'] } })
          .then(() => {
            const s = this.threads.find((x) => x.id === id);
            if (s) { s.unread = false; this.renderList(); }
            this.refreshCounts();
          })
          .catch(() => {});
      }
    } catch (e) {
      if (seq === this.readSeq) this.reader.replaceChildren(errorState(explainError(e, 'Gmail API'), () => this.openThread(id)));
    }
  }

  closeReader() {
    this.openId = null;
    this.current = null;
    this.reader.replaceChildren(emptyState('mail', 'Select a conversation to read it'));
    this.renderList();
  }

  renderThread(t) {
    const msgs = t.messages || [];
    const labels = new Set(msgs.flatMap((m) => m.labelIds || []));
    const subject = header(msgs[0], 'Subject') || '(no subject)';
    const inTrash = msgs.every((m) => m.labelIds?.includes('TRASH'));
    const tool = (name, title, fn, cls = '') => h('button', { class: `icon-btn ${cls}`, title, onclick: fn }, icon(name));

    const toolbar = h('div', { class: 'reader-toolbar' },
      labels.has('INBOX') ? tool('archive', 'Archive', () => this.archive(t.id)) : null,
      inTrash ? tool('restore', 'Move back to Inbox', () => this.untrash(t.id)) : tool('trash', 'Delete', () => this.trash(t.id)),
      tool('unread', 'Mark as unread', () => this.markUnread(t.id)),
      tool('star', labels.has('STARRED') ? 'Unstar' : 'Star', () => this.toggleStar(t.id, !labels.has('STARRED')), labels.has('STARRED') ? 'starred' : ''),
      h('div', { class: 'grow' }),
      tool('close', 'Close', () => this.closeReader()));

    const body = h('div', { class: 'reader-body' }, h('h2', { class: 'reader-subject' }, subject));
    msgs.forEach((m, i) => {
      const expand = i === msgs.length - 1 || m.labelIds?.includes('UNREAD') || msgs.length <= 2;
      body.append(this.renderMessage(m, expand));
    });
    body.append(h('div', { class: 'reply-bar' },
      h('button', { class: 'btn', onclick: () => this.reply('one') }, icon('reply'), 'Reply'),
      h('button', { class: 'btn', onclick: () => this.reply('all') }, icon('replyAll'), 'Reply all'),
      h('button', { class: 'btn', onclick: () => this.reply('forward') }, icon('forward'), 'Forward')));

    this.reader.replaceChildren(toolbar, body);
    this.reader.scrollTop = 0;
  }

  renderMessage(m, expanded) {
    const from = parseAddress(header(m, 'From'));
    const recipients = [...splitAddresses(header(m, 'To')), ...splitAddresses(header(m, 'Cc'))]
      .map(parseAddress).map((a) => (a.email.toLowerCase() === this.me ? 'me' : (a.name || a.email)));
    const content = h('div', { class: 'msg-content' });
    const card = h('article', { class: `msg${expanded ? ' expanded' : ''}` });
    let rendered = false;
    const renderContent = () => { if (!rendered) { rendered = true; this.renderBody(content, m); } };

    card.append(
      h('div', { class: 'msg-head', onclick: () => { if (!card.classList.contains('expanded')) { card.classList.add('expanded'); renderContent(); } } },
        avatar(from.name || from.email, null, 36),
        h('div', { class: 'msg-meta' },
          h('div', { class: 'msg-from' }, h('strong', {}, from.name || from.email), from.name ? h('span', { class: 'muted' }, ` <${from.email}>`) : null),
          h('div', { class: 'msg-to muted' }, recipients.length ? `to ${recipients.join(', ')}` : ''),
          h('div', { class: 'msg-snippet muted' }, decodeEntities(m.snippet || ''))),
        h('span', { class: 'msg-date muted' }, fmtLong(Number(m.internalDate)))),
      content);
    if (expanded) renderContent();
    return card;
  }

  async renderBody(content, m) {
    const parts = extractParts(m.payload);
    let html = parts.html || `<pre class="plain">${linkifyHtml(parts.text || decodeEntities(m.snippet || ''))}</pre>`;

    // Inline images (cid:) are fetched and embedded as data: URLs.
    const cids = Object.keys(parts.inline).filter((cid) => html.includes(`cid:${cid}`));
    if (cids.length) {
      const loaded = await mapLimit(cids, 4, async (cid) => {
        const a = parts.inline[cid];
        const data = a.data || (await api('GET', `${GMAIL}/messages/${m.id}/attachments/${a.attachmentId}`)).data;
        return [cid, b64urlToDataUri(data, a.mimeType)];
      });
      for (const r of loaded) if (Array.isArray(r)) html = html.split(`cid:${r[0]}`).join(r[1]);
    }

    const frameWrap = h('div', { class: 'frame-wrap' });
    const draw = (allowRemote) => frameWrap.replaceChildren(emailFrame(html, allowRemote, (href) => this.handleLink(href)));
    const hasRemote = /<img[^>]+src\s*=\s*["']?\s*https?:|url\(\s*["']?\s*https?:/i.test(html);
    // Settings → Mail → Always show images (on by default). Spam always asks, as in Gmail.
    const isSpam = (m.labelIds || []).includes('SPAM');
    const auto = appSettings.showImages !== false && !isSpam;
    if (hasRemote && !auto) {
      const banner = h('div', { class: 'images-banner' },
        icon('spam'), isSpam ? 'Images are hidden because this email is in Spam.' : 'Images from the web are hidden to protect your privacy.',
        h('button', { class: 'link-btn', onclick: () => { banner.remove(); draw(true); } }, 'Show images'),
        isSpam ? null : h('button', {
          class: 'link-btn',
          onclick: async () => { banner.remove(); draw(true); await updateSetting({ showImages: true }); toast('Images will now show automatically. Change this in Settings → Mail.'); },
        }, 'Always show images'));
      content.append(banner);
    }
    content.append(frameWrap);
    draw(hasRemote && auto);

    if (parts.attachments.length) {
      content.append(h('div', { class: 'attachments' }, ...parts.attachments.map((a) =>
        h('button', { class: 'attachment', title: `Download ${a.name}`, onclick: () => this.download(m.id, a) },
          icon('clip'), h('span', { class: 'att-name' }, a.name), h('span', { class: 'muted' }, fmtSize(a.size)), icon('download')))));
    }
  }

  handleLink(href) {
    if (!href || href.startsWith('#')) return;
    if (/^mailto:/i.test(href)) {
      const u = new URL(href);
      this.compose({ to: decodeURIComponent(u.pathname), subject: u.searchParams.get('subject') || '', body: u.searchParams.get('body') || '' });
    } else if (/^https?:/i.test(href)) {
      hub.openExternal(href);
    }
  }

  async download(messageId, a) {
    const r = await hub.mail.saveAttachment({ messageId, attachmentId: a.attachmentId, filename: a.name });
    if (!r.ok) toast(`Couldn't download: ${r.error}`, { error: true });
    else if (r.data.saved) toast(`Saved ${a.name}`, { action: { label: 'Show in folder', run: () => hub.showItem(r.data.path) } });
  }

  // ---------- actions ----------

  async act(fn, done) {
    try { await fn(); if (done) toast(done); } catch (e) { toast(explainError(e, 'Gmail API'), { error: true }); }
  }

  modify(id, add = [], remove = []) {
    return api('POST', `${GMAIL}/threads/${id}/modify`, { body: { addLabelIds: add, removeLabelIds: remove } });
  }

  dropFromList(id) {
    if (this.folder !== 'ALL' || this.query) this.threads = this.threads.filter((t) => t.id !== id);
    if (this.openId === id) this.closeReader(); else this.renderList();
  }

  archive(id) { return this.act(async () => { await this.modify(id, [], ['INBOX']); this.dropFromList(id); this.refreshCounts(); }, 'Archived'); }

  trash(id) { return this.act(async () => { await api('POST', `${GMAIL}/threads/${id}/trash`); this.dropFromList(id); this.refreshCounts(); }, 'Moved to Trash'); }

  untrash(id) {
    return this.act(async () => {
      await api('POST', `${GMAIL}/threads/${id}/untrash`);
      await this.modify(id, ['INBOX'], []);
      this.dropFromList(id);
    }, 'Moved to Inbox');
  }

  markUnread(id) {
    return this.act(async () => {
      await this.modify(id, ['UNREAD'], []);
      const s = this.threads.find((t) => t.id === id);
      if (s) s.unread = true;
      this.closeReader();
      this.refreshCounts();
    });
  }

  toggleStar(id, on) {
    return this.act(async () => {
      await this.modify(id, on ? ['STARRED'] : [], on ? [] : ['STARRED']);
      const s = this.threads.find((t) => t.id === id);
      if (s) s.starred = on;
      if (this.folder === 'STARRED' && !on && !this.query) this.threads = this.threads.filter((t) => t.id !== id);
      this.renderList();
      if (this.openId === id) this.openThread(id);
    });
  }

  // ---------- new mail ----------

  // Gmail bumps the mailbox's historyId on every change (new mail, read, archive, delete, from any device).
  // Checking it is cheap, so we only do the heavier work when something actually changed.
  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const prof = await api('GET', `${GMAIL}/profile`);
      const changed = this.lastHistoryId !== undefined && prof.historyId !== this.lastHistoryId;
      const first = this.lastHistoryId === undefined;
      this.lastHistoryId = prof.historyId;
      if (!first && !changed) return;
      if (changed) this.loadList(false, true, Math.min(Math.max(this.threads.length, 25), 100));
      await this.checkNewMail();
    } catch { /* try again next poll */ } finally {
      this.polling = false;
    }
  }

  activate() { this.poll(); }

  async checkNewMail() {
    try {
      await this.refreshCounts();
      const res = await api('GET', `${GMAIL}/messages`, { query: { q: 'is:unread in:inbox newer_than:2d', maxResults: 10 } });
      const msgs = res.messages || [];
      if (this.seenUnread) {
        const fresh = msgs.filter((m) => !this.seenUnread.has(m.id));
        for (const m of fresh.slice(0, 3)) {
          const d = await api('GET', `${GMAIL}/messages/${m.id}`, { query: { format: 'metadata', metadataHeaders: ['From', 'Subject'] } });
          const from = parseAddress(header(d, 'From'));
          notify('mail', from.name || from.email, header(d, 'Subject') || '(no subject)', () => {
            this.ctx.show('mail');
            this.openThread(d.threadId);
          });
        }
      } else {
        this.seenUnread = new Set();
      }
      msgs.forEach((m) => this.seenUnread.add(m.id));
    } catch { /* try again next poll */ }
  }

  // ---------- compose ----------

  reply(mode) {
    const t = this.current;
    if (!t) return;
    const msgs = t.messages.filter((m) => !m.labelIds?.includes('DRAFT'));
    const m = msgs[msgs.length - 1] || t.messages[t.messages.length - 1];
    const H = (n) => header(m, n);
    const subject = H('Subject');
    const parts = extractParts(m.payload);
    const text = parts.text || htmlToText(parts.html);
    const when = fmtLong(Number(m.internalDate));

    if (mode === 'forward') {
      this.compose({
        title: 'Forward',
        subject: /^fwd?:/i.test(subject) ? subject : `Fwd: ${subject}`,
        body: `\n\n---------- Forwarded message ---------\nFrom: ${H('From')}\nDate: ${when}\nSubject: ${subject}\nTo: ${H('To')}\n${H('Cc') ? `Cc: ${H('Cc')}\n` : ''}\n${text}`,
      });
      return;
    }

    const sentByMe = parseAddress(H('From')).email.toLowerCase() === this.me;
    let to = sentByMe ? splitAddresses(H('To')) : splitAddresses(H('Reply-To') || H('From'));
    let cc = mode === 'all' ? [...(sentByMe ? [] : splitAddresses(H('To'))), ...splitAddresses(H('Cc'))] : [];
    const seen = new Set([this.me]);
    const uniq = (list) => list.filter((a) => {
      const e = parseAddress(a).email.toLowerCase();
      if (!e || seen.has(e)) return false;
      seen.add(e);
      return true;
    });
    to = uniq(to);
    cc = uniq(cc);
    const msgId = H('Message-ID') || H('Message-Id');
    this.compose({
      title: mode === 'all' ? 'Reply all' : 'Reply',
      to: to.join(', '),
      cc: cc.join(', '),
      subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
      body: `\n\nOn ${when}, ${H('From')} wrote:\n${text.split('\n').map((l) => `> ${l}`).join('\n')}`,
      threadId: t.id,
      inReplyTo: msgId,
      references: [H('References'), msgId].filter(Boolean).join(' '),
      focusBody: true,
    });
  }

  closeCompose(force = false) {
    if (!this.composeEl) return true;
    if (!force && this.composeDirty?.() && !confirm('Discard this message?')) return false;
    this.composeEl.remove();
    this.composeEl = null;
    return true;
  }

  compose(init = {}) {
    if (!this.closeCompose()) return;
    const files = [];
    const field = (label, input) => h('label', { class: 'compose-field' }, h('span', {}, label), input);
    const to = h('input', { value: init.to || '', placeholder: 'name@example.com' });
    const cc = h('input', { value: init.cc || '' });
    const bcc = h('input', { value: init.bcc || '' });
    const subject = h('input', { value: init.subject || '' });
    const body = h('textarea', { value: init.body || '', spellcheck: 'true' });
    const attachList = h('div', { class: 'compose-files' });
    const status = h('span', { class: 'compose-status' });
    const startBody = init.body || '';
    this.composeDirty = () => body.value !== startBody || (!init.to && to.value) || files.length;

    const renderFiles = () => attachList.replaceChildren(...files.map((f, i) =>
      h('span', { class: 'chip' }, icon('clip'), `${f.name} (${fmtSize(f.size)})`,
        h('button', { class: 'chip-x', title: 'Remove', onclick: () => { files.splice(i, 1); renderFiles(); } }, icon('close')))));

    const sendBtn = h('button', { class: 'btn primary' }, icon('send'), 'Send');
    sendBtn.addEventListener('click', async () => {
      sendBtn.disabled = true;
      status.textContent = 'Sending…';
      const r = await hub.mail.send({
        accountId: App.userId,
        to: to.value, cc: cc.value, bcc: bcc.value, subject: subject.value, body: body.value,
        threadId: init.threadId, inReplyTo: init.inReplyTo, references: init.references,
        attachments: files.map((f) => f.path),
      });
      if (!r.ok) {
        sendBtn.disabled = false;
        status.textContent = '';
        toast(`Not sent: ${r.error}`, { error: true });
        return;
      }
      this.closeCompose(true);
      toast('Message sent');
      if (init.threadId && this.openId === init.threadId) this.openThread(init.threadId);
      if (this.folder === 'SENT') this.loadList(false, true);
    });

    this.composeEl = h('div', { class: 'compose', role: 'dialog', 'aria-label': init.title || 'New message' },
      h('div', { class: 'compose-head' },
        h('span', {}, init.title || 'New message'),
        h('button', { class: 'icon-btn', title: 'Discard', onclick: () => this.closeCompose() }, icon('close'))),
      field('To', to), field('Cc', cc), field('Bcc', bcc), field('Subject', subject),
      body,
      attachList,
      h('div', { class: 'compose-foot' },
        sendBtn,
        h('button', {
          class: 'icon-btn', title: 'Attach files',
          onclick: async () => { files.push(...(await hub.mail.pickAttachments())); renderFiles(); },
        }, icon('clip')),
        status));
    this.composeEl.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'Enter') sendBtn.click();
      if (e.key === 'Escape') this.closeCompose();
    });
    this.root.append(this.composeEl);
    if (init.focusBody) { body.focus(); body.setSelectionRange(0, 0); body.scrollTop = 0; } else (init.to ? subject : to).focus();
  }
}
