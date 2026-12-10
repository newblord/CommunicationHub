'use strict';
/* Chat view, backed by the Google Chat API (Google Workspace accounts only). */

const SPACE_KIND = { SPACE: 'Space', GROUP_CHAT: 'Group chat', DIRECT_MESSAGE: 'Direct message' };
const ts = (iso) => (iso ? Date.parse(iso) : 0);

class ChatView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.timers = [];
    this.people = new Map();     // users/123 -> { name, photo }
    this.spaceNames = new Map(); // spaces/x -> title for unnamed chats
    this.spacePhotos = new Map();
    this.readState = new Map();  // spaces/x -> lastReadTime (ISO) | null
    this.seenActive = new Map(); // spaces/x -> lastActiveTime we last checked
    this.spaces = [];
    this.filter = '';
    this.open = null;
    this.messages = [];
    this.openSeq = 0;
    this.hadAccess = ctx.state.access.chat;
    this.render();
  }

  get meName() { return `users/${this.ctx.state.profile.id}`; }

  stop() { this.timers.forEach(clearInterval); this.timers = []; }

  update() {
    if (!this.hadAccess && this.ctx.state.access.chat) { this.hadAccess = true; this.render(); }
  }

  activate() {
    if (this.open) this.markRead(this.open);
  }

  render() {
    this.stop();
    if (!this.ctx.state.access.chat) { this.renderConnect(); return; }

    this.filterInput = h('input', { type: 'search', placeholder: 'Find a chat', 'aria-label': 'Find a chat' });
    this.filterInput.addEventListener('input', () => { this.filter = this.filterInput.value.trim().toLowerCase(); this.renderSpaces(); });
    this.spaceList = h('div', { class: 'space-list' }, spinner());
    this.convo = h('section', { class: 'convo' }, emptyState('chat', 'Pick a conversation'));
    this.root.replaceChildren(
      h('aside', { class: 'spaces-pane' },
        h('div', { class: 'list-toolbar' },
          h('div', { class: 'search' }, icon('search'), this.filterInput),
          h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => this.loadSpaces() }, icon('refresh'))),
        this.spaceList),
      this.convo);

    this.loadSpaces(true);
    this.timers.push(setInterval(() => this.loadSpaces(), 20000));
    this.timers.push(setInterval(() => this.pollMessages(), 5000));
  }

  renderConnect() {
    const error = h('p', { class: 'error' });
    const btn = h('button', { class: 'btn primary' }, 'Connect Google Chat');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Waiting for your browser…';
      error.textContent = '';
      const r = await hub.auth.connect('chat');
      if (!r.ok) {
        btn.disabled = false;
        btn.textContent = 'Connect Google Chat';
        if (r.error) error.textContent = r.error;
      }
    });
    this.root.replaceChildren(h('div', { class: 'center-card' },
      icon('chat', 'big-ic'),
      h('h2', {}, 'Connect Google Chat'),
      h('p', { class: 'muted' }, 'Your work account can use Chat here. Approve a few extra permissions in your browser so Communication Hub can read and send your messages.'),
      btn, error));
  }

  // ---------- spaces ----------

  async loadSpaces(first = false) {
    try {
      const all = [];
      let pageToken;
      do {
        const r = await api('GET', `${CHAT}/spaces`, { query: { pageSize: 200, pageToken } });
        all.push(...(r.spaces || []));
        pageToken = r.nextPageToken;
      } while (pageToken && all.length < 600);
      all.sort((a, b) => ts(b.lastActiveTime) - ts(a.lastActiveTime));
      this.spaces = all;
      await this.resolveNames(all.slice(0, 60));
      await this.checkUnread(first);
      this.renderSpaces();
      if (this.open) {
        const fresh = all.find((s) => s.name === this.open.name);
        if (fresh) this.open = fresh;
      }
    } catch (e) {
      if (first) this.spaceList.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.loadSpaces(true)));
    }
  }

  async resolveNames(spaces) {
    const need = spaces.filter((s) => !s.displayName && !this.spaceNames.has(s.name));
    if (!need.length) return;
    const lists = await mapLimit(need, 5, (s) => api('GET', `${CHAT}/${s.name}/members`, { query: { pageSize: 20 } }));
    const ids = new Set();
    const others = need.map((s, i) => {
      const members = ok(lists[i]) ? (lists[i].memberships || []).map((m) => m.member).filter(Boolean) : [];
      members.forEach((u) => { if (u.type === 'HUMAN') ids.add(u.name); });
      return members.filter((u) => u.name !== this.meName);
    });
    await this.loadPeople([...ids]);
    need.forEach((s, i) => {
      const names = others[i].map((u) => this.personName(u));
      this.spaceNames.set(s.name, names.join(', ') || (s.spaceType === 'DIRECT_MESSAGE' ? 'Direct message' : 'Group chat'));
      if (others[i].length === 1) this.spacePhotos.set(s.name, this.people.get(others[i][0].name)?.photo || null);
    });
  }

  async loadPeople(userNames) {
    const missing = [...new Set(userNames)].filter((n) => n && n.startsWith('users/') && !this.people.has(n));
    for (let i = 0; i < missing.length; i += 50) {
      const chunk = missing.slice(i, i + 50);
      try {
        const r = await api('GET', `${PEOPLE}/people:batchGet`, {
          query: { resourceNames: chunk.map((n) => n.replace('users/', 'people/')), personFields: 'names,photos,emailAddresses' },
        });
        for (const resp of r.responses || []) {
          const id = String(resp.requestedResourceName || '').replace('people/', 'users/');
          const p = resp.person;
          this.people.set(id, {
            name: p?.names?.[0]?.displayName || p?.emailAddresses?.[0]?.value || null,
            photo: p?.photos?.find((ph) => !ph.default)?.url || null,
          });
        }
      } catch {
        chunk.forEach((n) => this.people.set(n, { name: null, photo: null }));
      }
    }
  }

  personName(user) {
    if (!user) return 'Someone';
    if (user.name === this.meName) return 'You';
    if (user.type === 'BOT') return user.displayName || 'App';
    return this.people.get(user.name)?.name || user.displayName || 'Unknown person';
  }

  spaceTitle(s) {
    return s.displayName || this.spaceNames.get(s.name) || SPACE_KIND[s.spaceType] || 'Conversation';
  }

  isUnread(s) {
    if (!this.readState.has(s.name)) return false;
    const read = this.readState.get(s.name);
    return !read || ts(s.lastActiveTime) > ts(read);
  }

  async checkUnread(first) {
    const recent = this.spaces.filter((s) => s.lastActiveTime && Date.now() - ts(s.lastActiveTime) < 14 * 864e5);
    const changed = recent.filter((s) => this.seenActive.get(s.name) !== s.lastActiveTime);
    const states = await mapLimit(changed, 5, (s) => api('GET', `${CHAT}/users/me/${s.name}/spaceReadState`));
    changed.forEach((s, i) => { if (ok(states[i])) this.readState.set(s.name, states[i].lastReadTime || null); });

    if (!first) {
      for (const s of changed) {
        const looking = this.open?.name === s.name && this.ctx.isActive('chat');
        if (this.isUnread(s) && !looking) this.notifySpace(s);
      }
    }
    changed.forEach((s) => this.seenActive.set(s.name, s.lastActiveTime));
    this.ctx.setBadge('chat', this.spaces.filter((s) => this.isUnread(s)).length);
  }

  async notifySpace(s) {
    try {
      const r = await api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 1, orderBy: 'createTime desc' } });
      const m = r.messages?.[0];
      if (!m || m.sender?.name === this.meName) return;
      await this.loadPeople([m.sender?.name]);
      const who = this.personName(m.sender);
      const title = this.spaceTitle(s);
      const text = m.text || (m.attachment?.length ? 'Sent an attachment' : 'New message');
      notify('chat', title, title === who ? text : `${who}: ${text}`, () => { this.ctx.show('chat'); this.openSpace(s); });
    } catch { /* skip this notification */ }
  }

  renderSpaces() {
    const list = this.spaces.filter((s) => !this.filter || this.spaceTitle(s).toLowerCase().includes(this.filter));
    if (!list.length) {
      this.spaceList.replaceChildren(emptyState('chat', this.filter ? 'No chats match' : 'No conversations yet'));
      return;
    }
    this.spaceList.replaceChildren(...list.map((s) => {
      const title = this.spaceTitle(s);
      return h('div', {
        class: `space${this.open?.name === s.name ? ' active' : ''}${this.isUnread(s) ? ' unread' : ''}`,
        tabindex: 0,
        onclick: () => this.openSpace(s),
        onkeydown: (e) => { if (e.key === 'Enter') this.openSpace(s); },
      },
      avatar(title, this.spacePhotos.get(s.name), 36),
      h('div', { class: 'space-meta' },
        h('div', { class: 'space-title' }, title),
        h('div', { class: 'space-kind muted' }, SPACE_KIND[s.spaceType] || '')),
      h('div', { class: 'space-side' },
        h('span', { class: 'muted space-time' }, s.lastActiveTime ? fmtShort(s.lastActiveTime) : ''),
        this.isUnread(s) ? h('span', { class: 'dot' }) : null));
    }));
  }

  // ---------- conversation ----------

  async openSpace(s) {
    const seq = ++this.openSeq;
    this.open = s;
    this.messages = [];
    this.olderToken = null;
    this.renderSpaces();
    if (!this.spaceNames.has(s.name) && !s.displayName) this.resolveNames([s]).then(() => this.renderSpaces());

    this.msgList = h('div', { class: 'messages' }, spinner());
    this.input = h('textarea', { rows: 1, placeholder: `Message ${this.spaceTitle(s)}`, 'aria-label': 'Message' });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
    });
    this.input.addEventListener('input', () => {
      this.input.style.height = 'auto';
      this.input.style.height = `${Math.min(160, this.input.scrollHeight)}px`;
    });
    this.sendBtn = h('button', { class: 'icon-btn send-btn', title: 'Send (Enter)', onclick: () => this.send() }, icon('send'));

    this.convo.replaceChildren(
      h('div', { class: 'convo-head' },
        avatar(this.spaceTitle(s), this.spacePhotos.get(s.name), 32),
        h('div', {}, h('div', { class: 'convo-title' }, this.spaceTitle(s)), h('div', { class: 'muted small' }, SPACE_KIND[s.spaceType] || ''))),
      this.msgList,
      h('div', { class: 'composer' }, this.input, this.sendBtn));
    this.input.focus();

    try {
      const r = await api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 50, orderBy: 'createTime desc' } });
      if (seq !== this.openSeq) return;
      this.messages = (r.messages || []).reverse();
      this.olderToken = r.nextPageToken || null;
      await this.loadPeople(this.messages.map((m) => m.sender?.name));
      if (seq !== this.openSeq) return;
      this.renderMessages(true);
      this.markRead(s);
    } catch (e) {
      if (seq === this.openSeq) this.msgList.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.openSpace(s)));
    }
  }

  async loadOlder() {
    const s = this.open;
    if (!s || !this.olderToken) return;
    try {
      const r = await api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 50, orderBy: 'createTime desc', pageToken: this.olderToken } });
      if (this.open !== s) return;
      const older = (r.messages || []).reverse();
      await this.loadPeople(older.map((m) => m.sender?.name));
      const prevHeight = this.msgList.scrollHeight;
      this.messages = [...older, ...this.messages];
      this.olderToken = r.nextPageToken || null;
      this.renderMessages(false);
      this.msgList.scrollTop = this.msgList.scrollHeight - prevHeight;
    } catch (e) {
      toast(explainError(e, 'Google Chat API'), { error: true });
    }
  }

  renderMessages(scrollToEnd) {
    const nearBottom = this.msgList.scrollHeight - this.msgList.scrollTop - this.msgList.clientHeight < 80;
    const nodes = [];
    if (this.olderToken) nodes.push(h('button', { class: 'btn load-older', onclick: () => this.loadOlder() }, 'Load earlier messages'));
    if (!this.messages.length) nodes.push(emptyState('chat', 'No messages yet. Say hello!'));

    let prev = null;
    let lastDay = '';
    for (const m of this.messages) {
      const day = new Date(m.createTime).toDateString();
      if (day !== lastDay) { nodes.push(h('div', { class: 'day-sep' }, h('span', {}, fmtDay(m.createTime)))); lastDay = day; prev = null; }
      const sameSender = prev && prev.sender?.name === m.sender?.name && ts(m.createTime) - ts(prev.createTime) < 5 * 60000;
      const who = this.personName(m.sender);
      const mine = m.sender?.name === this.meName;
      const text = m.text ? h('div', { class: 'msg-text' }, linkify(m.text)) : null;
      const files = (m.attachment || []).map((a) => h('div', { class: 'chat-file' }, icon('clip'), a.contentName || 'Attachment'));
      const extra = !m.text && !files.length ? h('div', { class: 'msg-text muted' }, '(message type not shown here)') : null;
      nodes.push(h('div', { class: `chat-msg${sameSender ? ' cont' : ''}${mine ? ' mine' : ''}` },
        sameSender ? h('span', { class: 'chat-gutter muted' }, fmtTime(m.createTime)) : avatar(who, this.people.get(m.sender?.name)?.photo, 34),
        h('div', { class: 'chat-body' },
          sameSender ? null : h('div', { class: 'chat-head' }, h('strong', {}, who), h('span', { class: 'muted small' }, fmtTime(m.createTime))),
          m.threadReply ? h('div', { class: 'muted small' }, '↳ reply in thread') : null,
          text, ...files, extra)));
      prev = m;
    }
    this.msgList.replaceChildren(...nodes);
    if (scrollToEnd || nearBottom) this.msgList.scrollTop = this.msgList.scrollHeight;
  }

  async pollMessages() {
    const s = this.open;
    if (!s || !this.messages) return;
    const last = this.messages[this.messages.length - 1]?.createTime;
    try {
      const r = await api('GET', `${CHAT}/${s.name}/messages`, {
        query: { pageSize: 50, filter: last ? `createTime > "${last}"` : undefined },
      });
      if (this.open !== s) return;
      const known = new Set(this.messages.map((m) => m.name));
      const fresh = (r.messages || []).filter((m) => !known.has(m.name));
      if (!fresh.length) return;
      await this.loadPeople(fresh.map((m) => m.sender?.name));
      this.messages.push(...fresh);
      this.renderMessages(false);
      if (this.ctx.isActive('chat')) this.markRead(s);
    } catch { /* next poll */ }
  }

  async markRead(s) {
    const last = this.messages[this.messages.length - 1]?.createTime;
    if (!last || !this.ctx.isActive('chat')) return;
    try {
      await api('PATCH', `${CHAT}/users/me/${s.name}/spaceReadState`, {
        query: { updateMask: 'lastReadTime' },
        body: { lastReadTime: last },
      });
      this.readState.set(s.name, last);
      this.renderSpaces();
      this.ctx.setBadge('chat', this.spaces.filter((x) => this.isUnread(x)).length);
    } catch { /* not critical */ }
  }

  async send() {
    const s = this.open;
    const text = this.input.value.trim();
    if (!s || !text) return;
    this.sendBtn.disabled = true;
    try {
      const m = await api('POST', `${CHAT}/${s.name}/messages`, { body: { text } });
      this.input.value = '';
      this.input.style.height = 'auto';
      if (this.open === s && !this.messages.some((x) => x.name === m.name)) {
        this.messages.push(m);
        this.renderMessages(true);
      }
      this.markRead(s);
    } catch (e) {
      toast(`Not sent: ${explainError(e, 'Google Chat API')}`, { error: true });
    } finally {
      this.sendBtn.disabled = false;
      this.input.focus();
    }
  }
}
