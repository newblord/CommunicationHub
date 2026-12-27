'use strict';
/* Chat view, backed by the Google Chat API (Google Workspace accounts only). Laid out and behaving like
   Google Chat on the web: Home, Mentions and sections on the left, the conversation with threads kept out
   of the main flow, and a side panel for threads, pins, files, people and search.
   Not offered by Google's API, so not here: typing dots, read receipts, starred messages, others' status. */

const SPACE_KIND = { SPACE: 'Space', GROUP_CHAT: 'Group chat', DIRECT_MESSAGE: 'Direct message' };
const READ_CHECKS = 20; // unread conversations looked at each time, to see if they were read elsewhere
const ts = (iso) => (iso ? Date.parse(iso) : 0);
const PAGE = 50;
const OUR_SECTIONS = { GROUPS: 'Group Messages', MEETINGS: 'Meetings' }; // sections Google's API doesn't have
const SECTION_MAX = 15; // conversations shown per section until you click Show all
// Panel widths in Chat, in pixels. The conversation takes whatever is left, but never less than CONVO_MIN.
const CHAT_PANELS = {
  spaces: { min: 200, max: 480, normal: 290, label: 'Resize the conversation list' },
  side: { min: 280, max: 720, normal: 360, label: 'Resize the side panel' },
};
const CONVO_MIN = 420;
const NOTIFY_LABEL = { ALL: 'All messages', MAIN_CONVERSATIONS: 'Main conversations', FOR_YOU: 'For you (mentions and followed threads)', OFF: 'Off' };
const STATUS_LABEL = { ACTIVE: 'Active', IDLE: 'Idle', AWAY: 'Away', DO_NOT_DISTURB: 'Do not disturb' };
const chatError = (e) => toast(explainError(e, 'Google Chat API'), { error: true });
const quoteFilter = (s) => `"${String(s).replace(/["\\]/g, ' ').trim()}"`;

class ChatView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.timers = [];
    this.people = new Map();     // users/123 -> { name, photo, email }
    this.spaceUsers = new Map(); // spaces/x -> the other people in it (or the app, if there are none), who name unnamed chats
    this.appTried = new Map();   // spaces/x -> lastActiveTime when its app's name was last looked for
    this.appNames = this.savedAppNames();
    this.unread = new Map();     // spaces/x -> { count, mention, news: [unread messages, when known] }
    this.readSeq = new Map();    // spaces/x -> goes up each time you mark it read or unread here
    this.readChecked = new Map();// spaces/x -> when we last looked if it was read elsewhere
    this.readAt = new Map();     // spaces/x -> lastReadTime
    this.seenActive = new Map(); // spaces/x -> lastActiveTime we last checked
    this.setting = new Map();    // spaces/x -> { notificationSetting, muteSetting }
    this.lastMessage = new Map();// spaces/x -> { active, message } for Home
    this.members = new Map();    // spaces/x -> [membership]
    this.reactors = new Map();   // message -> { key, list: [reaction] }
    this.pictures = new Map();   // attachment -> data URI (or a promise of one)
    this.drafts = new Map();     // conversation or thread -> { text, mentions }
    this.pins = new Map();       // spaces/x -> Map(message -> pin)
    this.pending = new Map();    // spaces/x -> [messages still being sent, or that failed]
    this.profiles = new Map();   // users/123 -> what the company directory says about them (or a promise of it)
    this.customEmoji = [];
    this.spaces = [];
    this.sections = null;
    this.sectionOf = new Map();
    this.moveSeq = 0;            // goes up with each section you move
    this.moving = 0;             // section moves Google hasn't saved yet
    this.moveQueue = Promise.resolve();
    this.showAll = new Set();    // sections opened up past SECTION_MAX
    this.pinned = this.savedPins(); // spaces/x kept at the top of their section, in the order they were pinned
    this.collapsed = new Set();
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem('chat-collapsed') || '[]')); } catch { /* none */ }
    this.filter = '';
    this.page = 'home';          // 'home' | 'mentions' | 'search' | 'space'
    this.homeUnread = false;
    this.open = null;
    this.messages = [];
    this.openSeq = 0;
    this.hadAccess = ctx.state.access.chat;
    this.hadFull = this.full;
    this.onKey = (e) => { this.hidePerson(); this.shortcut(e); };
    this.onHover = (e) => this.hoverPerson(e);
    this.offHover = () => this.hidePerson();
    this.onFocus = () => this.checkReadElsewhere(); // back from the browser, perhaps
    this.render();
  }

  get meName() { return `users/${this.ctx.state.profile.id}`; }
  get full() { return !!this.ctx.state.access.chatFull; }
  get accountId() { return this.ctx.state.profile.id; }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    document.removeEventListener('keydown', this.onKey);
    window.removeEventListener('focus', this.onFocus);
    this.root.removeEventListener('pointermove', this.onHover);
    for (const e of ['pointerleave', 'wheel', 'pointerdown']) this.root.removeEventListener(e, this.offHover);
    this.hidePerson();
    this.sizeWatch?.disconnect();
    closePopup();
  }

  update() {
    if (this.hadAccess === this.ctx.state.access.chat && this.hadFull === this.full) return;
    this.hadAccess = this.ctx.state.access.chat;
    this.hadFull = this.full;
    this.render();
  }

  activate() {
    // Text or zoom may have been changed in Settings: a conversation at its newest message stays there.
    if (this.atNewest && this.msgList?.isConnected) this.msgList.scrollTop = this.msgList.scrollHeight;
    this.checkReadElsewhere();
    if (this.open && !this.heldUnread) this.markRead(this.open);
  }

  // ---------- frame ----------

  render() {
    this.stop();
    if (!this.ctx.state.access.chat) { this.renderConnect(); return; }
    this.filterInput = h('input', { type: 'search', placeholder: 'Search in chat', 'aria-label': 'Search in chat' });
    this.filterInput.addEventListener('input', () => { this.filter = this.filterInput.value.trim().toLowerCase(); this.renderSpaces(); });
    this.filterInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && this.filter) this.showSearch(this.filterInput.value.trim()); });
    this.statusBtn = h('button', { class: 'chat-status', title: 'Set your status', onclick: () => this.statusMenu() });
    this.spaceList = h('div', { class: 'space-list' }, spinner());
    this.convo = h('section', { class: 'convo' }, spinner());
    this.side = h('aside', { class: 'chat-side hidden' });
    this.root.replaceChildren(
      h('aside', { class: 'spaces-pane' },
        h('div', { class: 'chat-top' },
          h('button', { class: 'btn primary', title: 'New chat (Ctrl+Shift+K)', onclick: () => this.newChat() }, icon('pen'), 'New chat'),
          this.full ? this.statusBtn : null,
          h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => { this.loadSpaces(); this.pollMessages(); } }, icon('refresh'))),
        h('div', { class: 'list-toolbar' }, h('div', { class: 'search' }, icon('search'), this.filterInput)),
        this.full ? null : this.upgradeCard(),
        this.spaceList),
      this.divider('spaces'), this.convo, this.side);
    this.divider('side'); // sits on the side panel's edge, so it comes and goes with it
    this.widths = { spaces: CHAT_PANELS.spaces.normal, side: CHAT_PANELS.side.normal, ...appSettings.chatPanels };
    this.sizeWatch = new ResizeObserver(() => requestAnimationFrame(() => this.applyWidths()));
    this.sizeWatch.observe(this.root);
    this.applyWidths();
    document.addEventListener('keydown', this.onKey);
    window.addEventListener('focus', this.onFocus);
    this.root.addEventListener('pointermove', this.onHover);
    for (const e of ['pointerleave', 'wheel', 'pointerdown']) this.root.addEventListener(e, this.offHover, { passive: true });

    this.loadSpaces(true);
    if (this.full) {
      this.loadSections();
      this.loadStatus();
      this.loadCustomEmoji();
      this.timers.push(setInterval(() => { this.loadSections(); this.loadStatus(); }, 120000));
    }
    this.timers.push(setInterval(() => this.loadSpaces(), 20000));
    this.timers.push(setInterval(() => this.pollMessages(), 5000));
  }

  /** The widths that fit the window right now. over: too narrow for three panels, so the side panel covers the conversation. */
  fittedWidths() {
    const fit = (k, room) => Math.round(Math.max(CHAT_PANELS[k].min, Math.min(this.widths[k], CHAT_PANELS[k].max, room)));
    const total = this.root.clientWidth || Infinity; // 0 while another view is showing
    const spaces = fit('spaces', total - CONVO_MIN);
    const over = total - spaces - CHAT_PANELS.side.min < CONVO_MIN;
    return { spaces, side: fit('side', total - spaces - (over ? 0 : CONVO_MIN)), over };
  }

  applyWidths() {
    const w = this.fittedWidths();
    for (const k of Object.keys(CHAT_PANELS)) {
      this.root.style.setProperty(`--chat-${k}`, `${w[k]}px`);
      this.dividers[k].setAttribute('aria-valuenow', w[k]);
    }
    this.side.classList.toggle('over', w.over);
  }

  /** Sets one panel's width, stopping where the conversation would get too narrow. The other panel stays put. */
  resizePanel(key, width) {
    const now = this.fittedWidths();
    const docked = this.sideTab && !now.over;
    const room = this.root.clientWidth - (key === 'side' && now.over ? now.spaces : CONVO_MIN + (key === 'side' ? now.spaces : docked ? now.side : 0));
    this.widths = { ...this.widths, [key]: Math.round(Math.max(CHAT_PANELS[key].min, Math.min(width, CHAT_PANELS[key].max, room))) };
    this.applyWidths();
  }

  divider(key) {
    return (this.dividers ||= {})[key] = panelDivider(CHAT_PANELS[key], {
      root: this.root,
      width: () => this.fittedWidths()[key],
      resize: (w) => this.resizePanel(key, w),
      save: () => updateSetting({ chatPanels: this.widths }),
      left: key === 'side',
    });
  }

  connectButton(label) {
    const error = h('p', { class: 'error' });
    const btn = h('button', { class: 'btn primary' }, label);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Waiting for your browser…';
      error.textContent = '';
      const r = await hub.auth.connect('chat');
      if (r.ok) return;
      btn.disabled = false;
      btn.textContent = label;
      if (r.error) error.textContent = r.error;
    });
    return [btn, error];
  }

  renderConnect() {
    this.root.replaceChildren(h('div', { class: 'center-card' },
      icon('chat', 'big-ic'),
      h('h2', {}, 'Connect Google Chat'),
      h('p', { class: 'muted' }, 'Your work account can use Chat here. Approve a few extra permissions in your browser so Communication Hub can read and send your messages.'),
      ...this.connectButton('Connect Google Chat')));
  }

  upgradeCard() {
    return h('div', { class: 'chat-upgrade' },
      h('strong', {}, 'Turn on the new Chat features'),
      h('p', { class: 'small' }, 'Starting chats, pins, mute, sections and your status need a few more permissions.'),
      ...this.connectButton('Allow'));
  }

  // ---------- conversations: loading ----------

  async listAll(url, key, query = {}, max = 1000) {
    const all = [];
    let pageToken;
    do {
      const r = await api('GET', url, { query: { pageSize: 100, ...query, pageToken } });
      all.push(...(r[key] || []));
      pageToken = r.nextPageToken;
    } while (pageToken && all.length < max);
    return all;
  }

  async loadSpaces(first = false) {
    try {
      const all = await this.listAll(`${CHAT}/spaces`, 'spaces', { pageSize: 200 });
      all.sort((a, b) => ts(b.lastActiveTime) - ts(a.lastActiveTime));
      this.spaces = all;
      await this.resolveNames(all.filter((s, i) => i < 100 || this.pinned.has(s.name)));
      if (first && this.full) await this.loadSettings(all.slice(0, 60));
      await this.checkUnread(first);
      if (!first) await this.checkReadElsewhere();
      if (this.open) this.open = all.find((s) => s.name === this.open.name) || this.open;
      this.renderSpaces();
      if (first && this.page === 'home') this.showHome();
      else if (this.page === 'home') this.loadHome();
    } catch (e) {
      if (!first) return;
      this.spaceList.replaceChildren();
      this.convo.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => { this.convo.replaceChildren(spinner()); this.loadSpaces(true); }));
    }
  }

  async resolveNames(spaces) {
    const need = spaces.filter((s) => s.spaceType !== 'SPACE' && !this.spaceUsers.has(s.name));
    if (!need.length) { await this.findAppNames(spaces); return; }
    const lists = await mapLimit(need, 5, (s) => api('GET', `${CHAT}/${s.name}/members`, { query: { pageSize: 20 } }));
    const users = lists.map((l) => (ok(l) ? (l.memberships || []).map((m) => m.member).filter(Boolean) : null));
    users.flat().forEach((u) => this.learn(u));
    await this.loadPeople(users.flat().filter((u) => u?.type === 'HUMAN').map((u) => u.name));
    need.forEach((s, i) => {
      if (!users[i]) return; // try again next time
      const others = users[i].filter((u) => u.name !== this.meName);
      const people = others.filter((u) => u.type !== 'BOT');
      this.spaceUsers.set(s.name, people.length ? people : others); // apps added to a chat aren't part of its name
    });
    await this.findAppNames(spaces);
  }

  /** The app or agent this conversation is with, if it's with one. */
  appIn(s) {
    const u = this.spaceUsers.get(s.name);
    return u?.length === 1 && u[0].type === 'BOT' ? u[0] : null;
  }

  /** The member list often leaves out the names of apps and agents. Their own messages have them, so look there. */
  async findAppNames(spaces) {
    const need = spaces.filter((s) => {
      const app = this.appIn(s);
      return app && !s.displayName && !this.people.get(app.name)?.name && this.appTried.get(s.name) !== (s.lastActiveTime || '');
    });
    await mapLimit(need, 5, async (s) => {
      const app = this.appIn(s);
      const r = await api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 25, orderBy: 'create_time DESC' } });
      this.appTried.set(s.name, s.lastActiveTime || '');
      this.learnFrom(r.messages || []);
      if (!this.people.get(app.name)?.name) this.learn((await api('GET', `${CHAT}/${s.name}/members/${app.name.replace('users/', '')}`)).member);
    });
  }

  /** Names you gave to apps that Google sends no name for. */
  savedAppNames() {
    try { return new Map(Object.entries(JSON.parse(localStorage.getItem('chat-app-names') || '{}'))); } catch { return new Map(); }
  }

  nameApp(app) {
    this.nameDialog('Name this app', this.appNames.get(app.name) || '', 'Save', (name) => {
      this.appNames.set(app.name, name);
      localStorage.setItem('chat-app-names', JSON.stringify(Object.fromEntries(this.appNames)));
      this.renderSpaces();
      if (this.page === 'home') this.renderHome();
      if (this.open) { this.renderHead(); this.renderMessages(); }
    });
  }

  /** Chat sends names and photos along with many answers; keep them so they needn't be looked up. */
  learn(u) {
    if (!u?.name || !u.displayName) return;
    const old = this.people.get(u.name);
    this.people.set(u.name, { name: u.displayName, photo: u.avatarUrl || old?.photo || null, email: u.email || old?.email || '' });
  }

  learnFrom(messages) {
    for (const m of messages) {
      this.learn(m.sender);
      for (const a of m.annotations || []) { this.learn(a.userMention?.user); this.learn(a.slashCommand?.bot); }
    }
  }

  async loadPeople(userNames) {
    const missing = [...new Set(userNames)].filter((n) => /^users\/\d+$/.test(n || '') && !this.people.has(n));
    for (let i = 0; i < missing.length; i += 50) {
      const chunk = missing.slice(i, i + 50);
      try {
        const r = await api('GET', `${PEOPLE}/people:batchGet`, {
          query: { resourceNames: chunk.map((n) => n.replace('users/', 'people/')), personFields: 'names,photos,emailAddresses' },
        });
        for (const resp of r.responses || []) {
          const p = this.fromPerson(resp.person);
          this.people.set(String(resp.requestedResourceName || '').replace('people/', 'users/'), p);
        }
      } catch {
        chunk.forEach((n) => this.people.set(n, { name: null, photo: null, email: '' }));
      }
    }
  }

  fromPerson(p) {
    const email = p?.emailAddresses?.[0]?.value || '';
    return { name: p?.names?.[0]?.displayName || email || null, photo: p?.photos?.find((ph) => !ph.default)?.url || null, email };
  }

  personName(user) {
    if (!user) return 'Someone';
    if (user.name === this.meName) return 'You';
    if (user.name === 'users/all') return 'all';
    return this.people.get(user.name)?.name || user.displayName || this.appNames.get(user.name) || (user.type === 'BOT' ? 'App' : 'Unknown person');
  }

  spaceTitle(s) {
    if (s.displayName) return s.displayName;
    // Worked out each time, because names can arrive later.
    return (this.spaceUsers.get(s.name) || []).map((u) => this.personName(u)).join(', ') || SPACE_KIND[s.spaceType] || 'Conversation';
  }

  spaceIcon(s, size) {
    const emoji = s.spaceDetails?.avatar?.emoji?.unicode;
    const others = s.spaceType === 'SPACE' ? null : this.spaceUsers.get(s.name);
    if (emoji) return h('span', { class: 'avatar space-emoji', style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.55)}px` }, emoji);
    const el = avatar(this.spaceTitle(s), others?.length === 1 ? this.people.get(others[0].name)?.photo : null, size);
    if (s.spaceType === 'SPACE') el.classList.add('square');
    return el;
  }

  // ---------- unread, mute and notifications ----------

  isUnread(s) { return (this.unread.get(s.name)?.count || 0) > 0; }
  isMuted(s) { return this.setting.get(s.name)?.muteSetting === 'MUTED'; }

  updateBadge() {
    this.ctx.setBadge('chat', this.spaces.filter((s) => this.isUnread(s) && !this.isMuted(s)).length);
  }

  async loadSettings(spaces) {
    const got = await mapLimit(spaces, 5, (s) => api('GET', `${CHAT}/users/me/${s.name}/spaceNotificationSetting`));
    spaces.forEach((s, i) => { if (ok(got[i])) this.setting.set(s.name, got[i]); });
  }

  /** For conversations with something new: how many messages are unread, and whether any mention me. */
  async checkUnread(first) {
    const changed = this.spaces.filter((s) => s.lastActiveTime && Date.now() - ts(s.lastActiveTime) < 30 * 864e5
      && this.seenActive.get(s.name) !== s.lastActiveTime);
    const seqs = changed.map((s) => this.readSeq.get(s.name));
    const found = await mapLimit(changed, 5, (s) => this.findUnread(s));
    for (let i = 0; i < changed.length; i++) {
      const s = changed[i];
      if (!ok(found[i]) || seqs[i] !== this.readSeq.get(s.name)) continue; // checked again next time
      const { lastReadTime, news } = found[i];
      const before = this.seenActive.get(s.name);
      this.seenActive.set(s.name, s.lastActiveTime);
      this.readAt.set(s.name, lastReadTime || null);
      this.learnFrom(news);
      const looking = this.page === 'space' && this.open?.name === s.name && this.ctx.isActive('chat') && !this.heldUnread;
      this.unread.set(s.name, looking ? { count: 0 } : { count: news.length, mention: news.some((m) => this.mentionsMe(m)), news });
      const latest = news.find((m) => !before || ts(m.createTime) > ts(before));
      if (!first && !looking && latest) this.notifyMessage(s, latest);
    }
    this.updateBadge();
  }

  /** What's unread in a conversation, according to Google. */
  async findUnread(s) {
    const { lastReadTime } = await api('GET', `${CHAT}/users/me/${s.name}/spaceReadState`);
    if (lastReadTime && ts(s.lastActiveTime) <= ts(lastReadTime)) return { lastReadTime, news: [] };
    const r = await api('GET', `${CHAT}/${s.name}/messages`, {
      query: { pageSize: 25, orderBy: 'create_time DESC', filter: lastReadTime ? `create_time > "${lastReadTime}"` : undefined },
    });
    const seen = ts(this.localRead()[s.name]);
    const news = (r.messages || []).filter((m) => m.sender?.name !== this.meName && !(m.threadReply && ts(m.createTime) <= seen));
    return { lastReadTime, news: await this.dropReadReplies(news) };
  }

  /** Threads have their own read markers. Leaves out the replies already read, here or in another Google Chat. */
  async dropReadReplies(news) {
    const threads = [...new Set(news.filter((m) => m.threadReply && m.thread?.name).map((m) => m.thread.name))];
    const got = await mapLimit(threads, 5, (t) => api('GET', `${CHAT}/users/me/${t}/threadReadState`));
    const read = new Map(threads.map((t, i) => [t, ok(got[i]) ? ts(got[i].lastReadTime) : 0]));
    return news.filter((m) => !(m.threadReply && ts(m.createTime) <= (read.get(m.thread?.name) || 0)));
  }

  /** Reading a chat in the browser or on a phone isn't activity, so look again at the ones that show as unread. */
  async checkReadElsewhere() {
    if (this.checkingRead || !this.ctx.state.access.chat) return;
    this.checkingRead = true;
    try {
      const list = this.spaces.filter((s) => this.isUnread(s))
        .sort((a, b) => (this.readChecked.get(a.name) || 0) - (this.readChecked.get(b.name) || 0)).slice(0, READ_CHECKS);
      let changed = false;
      await mapLimit(list, 5, async (s) => {
        const seq = this.readSeq.get(s.name);
        const had = this.unread.get(s.name);
        this.readChecked.set(s.name, Date.now());
        const { lastReadTime } = await api('GET', `${CHAT}/users/me/${s.name}/spaceReadState`);
        const moved = ts(lastReadTime) - ts(this.readAt.get(s.name));
        let news;
        if (moved < 0 || (moved && !had.news)) news = (await this.findUnread(s)).news;
        else if (had.news) news = await this.dropReadReplies(had.news.filter((m) => ts(m.createTime) > ts(lastReadTime)));
        else return; // marked unread here, and nothing has changed since
        // Something newer happened while we were asking: that answer wins.
        if (seq !== this.readSeq.get(s.name) || this.unread.get(s.name) !== had) return;
        this.readAt.set(s.name, lastReadTime || null);
        if (news.length === had.count) return;
        this.unread.set(s.name, { count: news.length, mention: news.some((m) => this.mentionsMe(m)), news });
        changed = true;
      });
      if (!changed) return;
      this.renderSpaces();
      if (this.page === 'home') this.renderHome();
      this.updateBadge();
    } finally { this.checkingRead = false; }
  }

  mentionsMe(m) {
    return (m.annotations || []).some((a) => a.type === 'USER_MENTION' && [this.meName, 'users/all'].includes(a.userMention?.user?.name));
  }

  async notifyMessage(s, m) {
    if (this.full) await this.loadSettings([s]);
    const set = this.setting.get(s.name);
    if (this.isMuted(s) || this.status?.state === 'DO_NOT_DISTURB' || set?.notificationSetting === 'OFF' || m.silent) return;
    if (s.spaceType === 'SPACE' && set?.notificationSetting === 'FOR_YOU' && !this.mentionsMe(m)) return;
    if (set?.notificationSetting === 'MAIN_CONVERSATIONS' && m.threadReply && !this.mentionsMe(m)) return;
    await this.loadPeople(this.peopleIn([m]));
    const who = this.personName(m.sender);
    const title = this.spaceTitle(s);
    const text = this.snippet(m);
    notify('chat', title, title === who ? text : `${who}: ${text}`, () => { this.ctx.show('chat'); this.goToMessage(m); });
  }

  /** Message text for places that show plain words: <users/123> becomes @Name. */
  words(s, m) {
    return cleanText(s).replace(/<(users\/[^<>\s]+)>/g, (_x, id) => `@${this.mentionName(id, m)}`);
  }

  mentionName(id, m) {
    if (id === this.meName) return this.ctx.state.profile.name;
    const name = this.personName({ name: id });
    if (name !== 'Unknown person') return name;
    // Not looked up yet, or outside the company: the message itself has the name as it was typed.
    const a = (m?.annotations || []).find((x) => x.userMention?.user?.name === id);
    return a?.length > 1 ? String(m.text || '').slice(a.startIndex || 0, (a.startIndex || 0) + a.length).replace(/^@/, '') || name : name;
  }

  /** Everyone who wrote or is mentioned in these messages. */
  peopleIn(messages) {
    return messages.flatMap((m) => [m.sender?.name, ...(m.annotations || []).map((a) => a.userMention?.user?.name),
      ...[m.formattedText, m.quotedMessageMetadata?.quotedMessageSnapshot?.text].flatMap((t) => [...cleanText(t).matchAll(/<(users\/\d+)>/g)].map((x) => x[1]))]);
  }

  /** One line of a message, for lists and notifications. */
  snippet(m) {
    if (!m) return '';
    if (m.deleteTime) return 'Message deleted';
    const raw = m.text || m.quotedMessageMetadata?.quotedMessageSnapshot?.text;
    const text = this.words(dropEmptyLinks(raw), m).replace(/\s+/g, ' ').trim();
    return text || (m.attachment?.length ? `Sent ${m.attachment[0].contentName || 'an attachment'}` : m.attachedGifs?.length || raw?.trim() ? 'Sent a GIF' : m.fallbackText || 'Sent a card');
  }

  async markRead(s) {
    if (!this.ctx.isActive('chat') || this.page !== 'space' || this.open?.name !== s.name) return;
    const last = this.messages[this.messages.length - 1]?.createTime;
    if (!last || (ts(last) <= ts(this.readAt.get(s.name)) && !this.isUnread(s))) return;
    await this.setRead(s, last);
  }

  /** Google's read marker skips replies in threads, so remember here how far those were read. */
  localRead(space, time) {
    const key = `chat-read-${this.accountId}`;
    let all = {};
    try { all = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { /* start fresh */ }
    if (space) {
      delete all[space];
      if (time) all[space] = time;
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-300))));
    }
    return all;
  }

  /** Read-state answers asked for before this moment are out of date. */
  markedHere(s) { this.readSeq.set(s.name, (this.readSeq.get(s.name) || 0) + 1); }

  async setRead(s, time) {
    this.markedHere(s);
    try {
      const r = await api('PATCH', `${CHAT}/users/me/${s.name}/spaceReadState`, { query: { updateMask: 'last_read_time' }, body: { lastReadTime: time } });
      this.markedHere(s);
      this.localRead(s.name, time);
      this.readAt.set(s.name, r?.lastReadTime || time);
      this.unread.set(s.name, { count: 0 });
      this.renderSpaces();
      this.updateBadge();
    } catch { /* tried again with the next message */ }
  }

  async markSpaceRead(s) { await this.setRead(s, new Date(Math.max(Date.now(), ts(s.lastActiveTime))).toISOString()); }

  /** Everything from this message on becomes unread, and stays so until the conversation is opened again. */
  async markUnread(s, m) {
    try {
      const target = m || (await api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 1, orderBy: 'create_time DESC' } })).messages?.[0];
      if (!target) return;
      const time = new Date(ts(target.createTime) - 1).toISOString();
      if (this.open?.name === s.name) { this.heldUnread = true; this.unreadFrom = time; }
      this.markedHere(s);
      const r = await api('PATCH', `${CHAT}/users/me/${s.name}/spaceReadState`, { query: { updateMask: 'last_read_time' }, body: { lastReadTime: time } });
      this.markedHere(s);
      this.localRead(s.name, null);
      this.readAt.set(s.name, r?.lastReadTime || time);
      this.unread.set(s.name, { count: Math.max(1, this.open?.name === s.name ? this.messages.filter((x) => ts(x.createTime) > ts(time) && x.sender?.name !== this.meName).length : 1) });
      this.renderSpaces();
      this.updateBadge();
      if (this.open?.name === s.name) this.renderMessages();
    } catch (e) { chatError(e); }
  }

  // ---------- the list on the left ----------

  async loadSections() {
    if (this.moving) return; // read again once the move is saved
    const seq = this.moveSeq;
    try {
      const sections = await this.listAll(`${CHAT}/users/me/sections`, 'sections');
      const items = await mapLimit(sections, 4, (x) => this.listAll(`${CHAT}/${x.name}/items`, 'sectionItems'));
      if (items.some((x) => !ok(x)) || seq !== this.moveSeq) return; // keep what we had
      this.sectionOf = new Map(sections.flatMap((x, i) => items[i].map((it) => [it.space, x.name])));
      this.sections = sections.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
      this.renderSpaces();
    } catch { /* the usual three sections are shown instead */ }
  }

  get shownSections() {
    const list = [...(this.sections || [{ name: 'dm', type: 'DEFAULT_DIRECT_MESSAGES' }, { name: 'spaces', type: 'DEFAULT_SPACES' }, { name: 'apps', type: 'DEFAULT_APPS' }])];
    // Two sections of our own: Group Messages below Direct messages, and Meetings below that and Spaces, as in
    // Google Chat. If there already is a section by that name, it is used instead.
    // Google keeps the order of its sections. Ours follow the section they were last put below on this PC.
    const order = this.savedOrder();
    const put = (own, usual) => {
      const at = order.indexOf(own.name);
      const above = order.slice(0, Math.max(0, at)).reverse().find((name) => list.some((x) => x.name === name));
      list.splice(at < 0 ? usual : above ? list.findIndex((x) => x.name === above) + 1 : 0, 0, own);
    };
    const after = (...types) => Math.max(...types.map((t) => list.findIndex((x) => x.type === t))) + 1;
    if (!list.some((x) => this.isOurs('GROUPS', x))) put({ name: 'groups', type: 'GROUPS' }, after('DEFAULT_DIRECT_MESSAGES'));
    if (!list.some((x) => this.isOurs('MEETINGS', x))) put({ name: 'meetings', type: 'MEETINGS' }, after('DEFAULT_DIRECT_MESSAGES', 'GROUPS', 'DEFAULT_SPACES'));
    return list;
  }

  savedOrder() {
    try { const o = JSON.parse(localStorage.getItem(`chat-section-order-${this.accountId}`)); return Array.isArray(o) ? o : []; } catch { return []; }
  }

  /** Puts a section above another one, or last when before is null. */
  moveSection(name, before) {
    const all = this.shownSections.map((x) => x.name);
    const order = all.filter((x) => x !== name);
    if (!this.sections || before === name || order.length === all.length) return;
    order.splice(before ? order.indexOf(before) : order.length, 0, name);
    if (order.join() === all.join()) return;
    localStorage.setItem(`chat-section-order-${this.accountId}`, JSON.stringify(order));
    // Then the same order in Google Chat, for the sections it knows. Only moves up are used: a section moved
    // down is the ones it passes moved up, so the place asked for never depends on what is being moved.
    const now = [...this.sections];
    const places = now.map((x, i) => (now.every((y, j) => y.sortOrder > (j ? now[j - 1].sortOrder : 0)) ? x.sortOrder : i + 1));
    const steps = [];
    order.filter((x) => now.some((y) => y.name === x)).forEach((x, i) => {
      const at = now.findIndex((y) => y.name === x);
      if (at === i) return;
      now.splice(i, 0, ...now.splice(at, 1));
      steps.push({ name: x, sortOrder: places[i] });
    });
    this.sections = now.map((x, i) => ({ ...x, sortOrder: places[i] }));
    this.moveSeq++;
    this.renderSpaces();
    if (steps.length) this.saveMoves(steps);
  }

  saveMoves(steps) {
    const { accountId } = this;
    this.moving++;
    this.moveQueue = this.moveQueue.then(async () => {
      try {
        for (const { name, sortOrder } of steps) await api('POST', `${CHAT}/${name}:position`, { accountId, body: { sortOrder } });
      } catch (e) { chatError(e); }
      this.moving--;
      if (accountId === this.accountId) await this.loadSections();
    });
  }

  /** Drag a section's name up or down to move the section. */
  dragSection(e, x) {
    if (e.button || !this.sections || this.filter) return;
    const list = this.spaceList;
    const from = e.clientY;
    let y = from;
    let on = false;
    let before;
    let scroller;
    const heads = () => [...list.querySelectorAll('.chat-section')];
    const clear = () => { list.classList.remove('drop-end'); heads().forEach((el) => el.classList.remove('drop-here', 'moving')); };
    const show = () => {
      clear();
      const all = heads();
      const tops = all.map((el) => el.getBoundingClientRect().top);
      const end = list.lastElementChild.getBoundingClientRect().bottom;
      const at = all.findIndex((_el, i) => y < (tops[i] + (tops[i + 1] ?? end)) / 2);
      before = at < 0 ? null : all[at].dataset.section;
      if (at < 0) list.classList.add('drop-end'); else all[at].classList.add('drop-here');
      all.find((el) => el.dataset.section === x.name)?.classList.add('moving');
    };
    const move = (ev) => {
      y = ev.clientY;
      if (!on) {
        if (Math.abs(y - from) < 6) return;
        on = true;
        list.setPointerCapture(e.pointerId);
        list.classList.add('sorting');
        scroller = setInterval(() => { // near the top or bottom edge, the list scrolls
          const r = list.getBoundingClientRect();
          const by = y < r.top + 30 ? -12 : y > r.bottom - 30 ? 12 : 0;
          if (by) { list.scrollTop += by; show(); }
        }, 30);
      }
      show();
    };
    const stop = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      document.removeEventListener('keydown', key, true);
      clearInterval(scroller);
      if (!on) return;
      on = false;
      clear();
      list.classList.remove('sorting');
      // Letting go must not also click what is under the pointer.
      const swallow = (c) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener('click', swallow, true);
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (ev.type === 'pointerup') this.moveSection(x.name, before);
    };
    const key = (ev) => { if (ev.key === 'Escape' && on) { ev.preventDefault(); ev.stopPropagation(); stop(ev); } };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    document.addEventListener('keydown', key, true);
  }

  /** Whether x is the section for type, by name, so one made in Google Chat counts too. */
  isOurs(type, x) { return this.sectionTitle(x).toLowerCase() === OUR_SECTIONS[type]?.toLowerCase(); }

  /** The kind of section a conversation belongs in when you haven't moved it. */
  homeType(s) {
    if (s.singleUserBotDm || this.appIn(s)) return 'DEFAULT_APPS';
    if (this.isMeetingChat(s)) return 'MEETINGS';
    return s.spaceType === 'GROUP_CHAT' ? 'GROUPS' : this.defaultType(s);
  }

  /** Chats that belong to a meeting. Google turns threads off only for these and for some group chats from before 2022. */
  isMeetingChat(s) {
    if (s.spaceThreadingState !== 'UNTHREADED_MESSAGES' || s.singleUserBotDm) return false;
    return s.spaceType === 'SPACE' || (s.spaceType === 'GROUP_CHAT' && ts(s.createTime) >= Date.UTC(2022, 0, 1));
  }

  defaultType(s) { return s.spaceType === 'SPACE' ? 'DEFAULT_SPACES' : 'DEFAULT_DIRECT_MESSAGES'; }

  sectionTitle(x) {
    return { DEFAULT_DIRECT_MESSAGES: 'Direct messages', DEFAULT_SPACES: 'Spaces', DEFAULT_APPS: 'Apps', ...OUR_SECTIONS }[x.type] || x.displayName
      // Google's own sections have fixed ids, such as default-agents.
      || (x.name.match(/default-(.+)$/)?.[1] || 'section').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
  }

  sectionFor(s) {
    const all = this.shownSections;
    const own = all.find((x) => x.name === this.sectionOf.get(s.name));
    const home = this.homeType(s);
    // Google files these under Direct messages or Spaces. Ones you moved to a section of your own stay there.
    if (OUR_SECTIONS[home] && own?.type !== 'CUSTOM_SECTION') return all.find((x) => this.isOurs(home, x)).name;
    return (own || all.find((x) => x.type === home))?.name;
  }

  renderSpaces() {
    const focused = this.spaceList.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const scroll = this.spaceList.scrollTop;
    const nav = (id, name, ic, run) => h('button', { class: `space chat-nav${this.page === id ? ' active' : ''}`, 'data-key': id, onclick: run }, icon(ic), h('span', { class: 'space-title' }, name));
    const nodes = this.filter ? [
      h('button', { class: 'space chat-nav', 'data-key': 'find', onclick: () => this.showSearch(this.filterInput.value.trim()) }, icon('search'),
        h('span', { class: 'space-title' }, `Search messages for “${this.filterInput.value.trim()}”`)),
    ] : [
      nav('home', 'Home', 'home', () => this.showHome()),
      nav('mentions', 'Mentions', 'at', () => this.showMentions()),
    ];
    const match = this.spaces.filter((s) => !this.filter || this.spaceTitle(s).toLowerCase().includes(this.filter));
    for (const x of this.shownSections) {
      const mine = match.filter((s) => this.sectionFor(s) === x.name);
      const top = [...this.pinned].map((name) => mine.find((s) => s.name === name)).filter(Boolean);
      const list = [...top, ...mine.filter((s) => !this.pinned.has(s.name))];
      const max = Math.max(SECTION_MAX, top.length); // pinned ones are never hidden
      if (!list.length && (this.filter || x.type === 'DEFAULT_APPS' || OUR_SECTIONS[x.type])) continue;
      const shut = this.collapsed.has(x.name) && !this.filter;
      nodes.push(h('div', { class: 'chat-section', 'data-section': x.name },
        h('button', { class: 'chat-section-name', 'data-key': x.name, 'aria-expanded': String(!shut), onpointerdown: (e) => this.dragSection(e, x), onclick: () => this.toggleSection(x) }, icon(shut ? 'right' : 'down'), this.sectionTitle(x)),
        this.sections ? h('button', { class: 'icon-btn mini', title: 'Section options', onclick: (e) => this.sectionMenu(e.currentTarget, x) }, icon('more')) : null));
      // A closed section still shows what's unread, as in Google Chat.
      const news = (y) => this.isUnread(y) && !this.isMuted(y);
      const all = this.showAll.has(x.name);
      const cut = !shut && !this.filter && !all && list.length > max;
      for (const s of shut ? list.filter(news) : cut ? list.slice(0, max) : list) nodes.push(this.spaceRow(s));
      if (shut || this.filter || list.length <= max) continue;
      const hidden = cut ? list.slice(max).filter(news).length : 0;
      nodes.push(h('button', { class: `show-all${hidden ? ' unread' : ''}`, 'data-key': `all:${x.name}`, onclick: () => this.toggleAll(x, list) },
        all ? 'Show less' : `Show all (${list.length})${hidden ? ` · ${hidden} unread` : ''}`));
    }
    if (this.filter && !match.length) nodes.push(h('p', { class: 'muted small chat-none' }, 'No conversations match'));
    this.spaceList.replaceChildren(...nodes);
    this.spaceList.scrollTop = scroll;
    if (focused) this.spaceList.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  spaceRow(s) {
    const muted = this.isMuted(s);
    const un = this.isUnread(s);
    const { count, mention } = this.unread.get(s.name) || {};
    return h('div', {
      class: `space${this.page === 'space' && this.open?.name === s.name ? ' active' : ''}${un && !muted ? ' unread' : ''}${muted ? ' muted-space' : ''}`,
      tabindex: 0, role: 'button', 'data-key': s.name, title: this.spaceTitle(s),
      onclick: () => this.openSpace(s),
      onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) this.openSpace(s); },
      oncontextmenu: (e) => { e.preventDefault(); this.spaceMenu(e.currentTarget, s); },
    },
    this.spaceIcon(s, 28),
    h('div', { class: 'space-title' }, this.spaceTitle(s)),
    this.pinned.has(s.name) ? icon('tack', 'mute-ic') : null,
    muted ? icon('mute', 'mute-ic') : null,
    un && !muted ? h('span', { class: 'space-count' }, mention ? '@' : '', count > 24 ? '25+' : String(count)) : null,
    h('button', { class: 'icon-btn mini space-more', title: 'Conversation options', onclick: (e) => { e.stopPropagation(); this.spaceMenu(e.currentTarget, s); } }, icon('more')));
  }

  toggleSection(x) {
    if (!this.collapsed.delete(x.name)) this.collapsed.add(x.name);
    localStorage.setItem('chat-collapsed', JSON.stringify([...this.collapsed]));
    this.renderSpaces();
  }

  // Google doesn't let other apps pin conversations, so these are kept on this PC, per account.
  savedPins() {
    try { return new Set(JSON.parse(localStorage.getItem(`chat-pinned-${this.accountId}`) || '[]')); } catch { return new Set(); }
  }

  togglePinned(s) {
    if (!this.pinned.delete(s.name)) this.pinned.add(s.name);
    localStorage.setItem(`chat-pinned-${this.accountId}`, JSON.stringify([...this.pinned]));
    this.renderSpaces();
  }

  async toggleAll(x, list) {
    if (!this.showAll.delete(x.name)) this.showAll.add(x.name);
    this.renderSpaces();
    if (!this.showAll.has(x.name)) { // back to the top of the section, which may have scrolled away
      this.spaceList.querySelector(`[data-key="${CSS.escape(x.name)}"]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    try { await this.resolveNames(list); this.renderSpaces(); } catch { /* names are tried again with the next refresh */ }
  }

  sectionMenu(anchor, x) {
    const custom = x.type === 'CUSTOM_SECTION';
    const shown = [...this.spaceList.querySelectorAll('.chat-section')].map((el) => el.dataset.section);
    const at = shown.indexOf(x.name);
    popupMenu(anchor, [
      { label: 'New section', icon: 'plus', run: () => this.nameDialog('New section', '', 'Create', async (displayName) => { await api('POST', `${CHAT}/users/me/sections`, { body: { type: 'CUSTOM_SECTION', displayName } }); await this.loadSections(); }) },
      at > 0 && !this.filter ? { label: 'Move section up', icon: 'up', run: () => this.moveSection(x.name, shown[at - 1]) } : null,
      at < shown.length - 1 && !this.filter ? { label: 'Move section down', icon: 'down', run: () => this.moveSection(x.name, shown[at + 2] || null) } : null,
      custom ? { label: 'Rename section', icon: 'pen', run: () => this.nameDialog('Rename section', x.displayName, 'Save', async (displayName) => { await api('PATCH', `${CHAT}/${x.name}`, { query: { updateMask: 'display_name' }, body: { displayName } }); await this.loadSections(); }) } : null,
      custom ? { label: 'Delete section', icon: 'trash', danger: true, run: () => chatDialog(`Delete “${x.displayName}”?`, h('p', {}, 'Its conversations are kept, and go back to the sections they came from.'), [{ label: 'Delete', danger: true, run: async () => { await api('DELETE', `${CHAT}/${x.name}`); await this.loadSections(); } }]) } : null,
    ]);
  }

  nameDialog(title, value, label, save, max = 80) {
    const input = h('input', { type: 'text', class: 'chat-input', maxlength: max, value: value || '', 'aria-label': title });
    const d = chatDialog(title, input, [{ label, primary: true, run: async () => { const v = input.value.trim(); if (!v) { input.focus(); return false; } await save(v); return true; } }]);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); d.primary.click(); } });
    input.select();
  }

  async spaceMenu(anchor, s) {
    if (this.full && !this.setting.has(s.name)) await this.loadSettings([s]);
    if (!anchor.isConnected) anchor = this.spaceList.querySelector(`[data-key="${CSS.escape(s.name)}"]`) || this.spaceList;
    const set = this.setting.get(s.name);
    const muted = this.isMuted(s);
    const change = async (body, updateMask) => {
      try {
        this.setting.set(s.name, await api('PATCH', `${CHAT}/users/me/${s.name}/spaceNotificationSetting`, { query: { updateMask }, body }));
        this.renderSpaces();
        this.updateBadge();
      } catch (e) { chatError(e); }
    };
    popupMenu(anchor, [
      this.pinned.has(s.name) ? { label: 'Unpin from top', icon: 'tack', run: () => this.togglePinned(s) } : { label: 'Pin to top of section', icon: 'tack', run: () => this.togglePinned(s) },
      this.isUnread(s) ? { label: 'Mark as read', icon: 'check', run: () => this.markSpaceRead(s) } : { label: 'Mark as unread', icon: 'unread', run: () => this.markUnread(s) },
      this.full && set ? { label: muted ? 'Unmute' : 'Mute', icon: muted ? 'bell' : 'mute', run: () => change({ muteSetting: muted ? 'UNMUTED' : 'MUTED' }, 'mute_setting') } : null,
      this.full && set && s.spaceType === 'SPACE' ? { label: 'Notifications', icon: 'bell', note: NOTIFY_LABEL[set.notificationSetting], run: () => popupMenu(this.spaceList.querySelector(`[data-key="${CSS.escape(s.name)}"]`) || this.spaceList, Object.entries(NOTIFY_LABEL).map(([k, label]) => ({ label, checked: set.notificationSetting === k, run: () => change({ notificationSetting: k }, 'notification_setting') }))) } : null,
      this.sections ? { label: 'Move to section', icon: 'label', run: () => this.moveMenu(s) } : null,
      '-',
      ...this.manageItems(s),
    ]);
  }

  /** Items shared by the list's menu and the menu on the conversation's name. */
  manageItems(s) {
    const history = s.spaceHistoryState;
    return [
      this.full && s.spaceType === 'SPACE' ? { label: 'Rename space', icon: 'pen', run: () => this.nameDialog('Rename space', this.spaceTitle(s), 'Save', async (displayName) => { await api('PATCH', `${CHAT}/${s.name}`, { query: { updateMask: 'display_name' }, body: { displayName } }); await this.loadSpaces(); if (this.open?.name === s.name) this.renderHead(); }, 128) } : null,
      this.appIn(s) && !s.displayName && !this.people.get(this.appIn(s).name)?.name ? { label: 'Name this app', icon: 'pen', note: 'Google didn’t send a name for it', run: () => this.nameApp(this.appIn(s)) } : null,
      this.full && history ? { label: history === 'HISTORY_OFF' ? 'Turn on history' : 'Turn off history', icon: 'clock', run: () => this.setHistory(s, history === 'HISTORY_OFF' ? 'HISTORY_ON' : 'HISTORY_OFF') } : null,
      s.spaceUri ? { label: 'Copy link', icon: 'link', run: () => { navigator.clipboard.writeText(s.spaceUri); toast('Link copied'); } } : null,
      s.spaceUri ? { label: 'Open in Google Chat', icon: 'external', run: () => hub.openExternal(s.spaceUri) } : null,
      this.full && s.spaceType !== 'DIRECT_MESSAGE' ? { label: s.spaceType === 'SPACE' ? 'Leave space' : 'Leave conversation', icon: 'logout', danger: true, run: () => this.leave(s) } : null,
    ];
  }

  moveMenu(s) {
    const row = this.spaceList.querySelector(`[data-key="${CSS.escape(s.name)}"]`) || this.spaceList;
    const home = this.homeType(s);
    popupMenu(row, this.shownSections.filter((x) => x.type === 'CUSTOM_SECTION' || x.name === this.sectionFor(s) || x.type === home || this.isOurs(home, x)).map((x) => ({
      label: this.sectionTitle(x), checked: x.name === this.sectionFor(s),
      run: async () => {
        try {
          const r = await api('GET', `${CHAT}/users/me/sections/-/items`, { query: { filter: `space = ${s.name}` } });
          const item = r.sectionItems?.[0];
          if (!item) throw new Error('Google Chat hasn\'t listed this conversation yet. Try again in a minute.');
          await api('POST', `${CHAT}/${item.name}:move`, { body: { targetSection: OUR_SECTIONS[x.type] ? this.sections.find((y) => y.type === this.defaultType(s)).name : x.name } });
          await this.loadSections();
        } catch (e) { chatError(e); }
      },
    })));
  }

  setHistory(s, state) {
    const off = state === 'HISTORY_OFF';
    chatDialog(off ? 'Turn off history?' : 'Turn on history?', h('p', {}, off ? 'New messages will be deleted after 24 hours, for everyone in this conversation.' : 'New messages will be saved, for everyone in this conversation.'), [{
      label: off ? 'Turn off' : 'Turn on', primary: true,
      run: async () => {
        await api('PATCH', `${CHAT}/${s.name}`, { query: { updateMask: 'space_history_state' }, body: { spaceHistoryState: state } });
        const list = this.spaces.find((x) => x.name === s.name);
        for (const x of [s, list, this.open?.name === s.name ? this.open : null]) if (x) x.spaceHistoryState = state;
        if (this.open?.name === s.name) this.composer?.placeholder();
      },
    }]);
  }

  leave(s) {
    chatDialog(`Leave “${this.spaceTitle(s)}”?`, h('p', {}, 'You won\'t see its messages any more. To come back, someone may have to add you again.'), [{
      label: 'Leave', danger: true,
      run: async () => {
        await api('DELETE', `${CHAT}/${s.name}/members/${this.accountId}`);
        this.spaces = this.spaces.filter((x) => x.name !== s.name);
        if (this.open?.name === s.name) this.showHome(); else this.renderSpaces();
      },
    }]);
  }

  // ---------- your status ----------

  async loadStatus() {
    try { this.status = await api('GET', `${CHAT}/users/me/availability`); } catch { return; }
    const c = this.status.customStatus;
    const label = c?.text || STATUS_LABEL[this.status.state] || 'Status';
    this.statusBtn.replaceChildren(h('span', { class: `status-dot ${this.status.state || ''}` }), h('span', {}, c?.emoji?.unicode ? `${c.emoji.unicode} ` : '', label));
  }

  statusMenu() {
    const act = async (method, path, body, query) => {
      try { await api(method, `${CHAT}/users/me/availability${path}`, { body, query }); await this.loadStatus(); } catch (e) { chatError(e); }
    };
    const dnd = (label, seconds) => ({ label: `Do not disturb ${label}`, icon: 'mute', run: () => act('POST', ':markAsDoNotDisturb', { ttl: `${seconds}s` }) });
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(8, 0, 0, 0);
    popupMenu(this.statusBtn, [
      { label: 'Active', note: 'Based on your activity in Google Chat', checked: ['ACTIVE', 'IDLE'].includes(this.status?.state), run: () => act('POST', ':markAsActive', { ttl: '60s' }) },
      { label: 'Away', checked: this.status?.state === 'AWAY', run: () => act('POST', ':markAsAway', {}) },
      '-',
      dnd('for 30 minutes', 1800), dnd('for 1 hour', 3600), dnd('for 4 hours', 14400), dnd('until tomorrow, 8 AM', Math.round((tomorrow - Date.now()) / 1000)),
      '-',
      { label: 'Add a status…', icon: 'smile', run: () => this.customStatus(act) },
      this.status?.customStatus ? { label: 'Clear status', icon: 'close', run: () => act('PATCH', '', {}, { updateMask: 'custom_status' }) } : null,
    ]);
  }

  customStatus(act) {
    let emoji = this.status?.customStatus?.emoji?.unicode || '💬';
    const btn = h('button', { class: 'btn', title: 'Choose an emoji', onclick: () => emojiPicker(btn, (e) => { emoji = e.unicode; btn.textContent = emoji; }) }, emoji);
    const text = h('input', { type: 'text', class: 'chat-input', maxlength: 64, placeholder: 'What\'s your status?', value: this.status?.customStatus?.text || '', 'aria-label': 'Status' });
    const until = h('select', { class: 'chat-input', 'aria-label': 'Clear after' }, ...[['For 30 minutes', 1800], ['For 1 hour', 3600], ['For 4 hours', 14400], ['For 1 day', 86400], ['For 1 week', 604800]].map(([l, v]) => h('option', { value: v }, l)));
    chatDialog('Add a status', h('div', { class: 'status-form' }, btn, text, until), [{
      label: 'Save', primary: true,
      run: async () => {
        if (!text.value.trim()) { text.focus(); return false; }
        await act('PATCH', '', { customStatus: { text: text.value.trim(), emoji: { unicode: emoji }, ttl: `${until.value}s` } }, { updateMask: 'custom_status' });
        return true;
      },
    }]);
  }

  async loadCustomEmoji() {
    try {
      const list = await this.listAll(`${CHAT}/customEmojis`, 'customEmojis', { pageSize: 200 });
      this.customEmoji = list.map((e) => ({ name: String(e.emojiName || '').replace(/:/g, ''), url: e.temporaryImageUri, uid: e.uid })).filter((e) => e.name && e.url);
    } catch { /* turned off for this company */ }
  }

  emojiUrl(name) { return this.customEmoji.find((e) => e.name === name)?.url || null; }

  // ---------- Home, Mentions and search ----------

  leaveSpace(page) {
    this.composer?.keep();
    this.openSeq++;
    this.page = page;
    this.open = null;
    this.messages = [];
    this.heldUnread = false;
    this.closeSide();
    this.renderSpaces();
  }

  showHome() {
    this.leaveSpace('home');
    this.homeList = h('div', { class: 'home-list' });
    const toggle = h('input', { type: 'checkbox', role: 'switch' });
    toggle.checked = this.homeUnread;
    toggle.addEventListener('change', () => { this.homeUnread = toggle.checked; this.renderHome(); });
    this.convo.replaceChildren(
      h('div', { class: 'convo-head' }, h('div', { class: 'convo-title grow' }, 'Home'), h('label', { class: 'home-toggle' }, 'Unread', toggle)),
      this.homeList);
    this.renderHome();
    this.loadHome();
  }

  async loadHome() {
    const need = this.spaces.slice(0, 40).filter((s) => s.lastActiveTime && this.lastMessage.get(s.name)?.active !== s.lastActiveTime);
    if (need.length) {
      const got = await mapLimit(need, 6, (s) => api('GET', `${CHAT}/${s.name}/messages`, { query: { pageSize: 1, orderBy: 'create_time DESC' } }));
      need.forEach((s, i) => { if (ok(got[i])) this.lastMessage.set(s.name, { active: s.lastActiveTime, message: got[i].messages?.[0] }); });
      const msgs = need.map((s) => this.lastMessage.get(s.name)?.message).filter(Boolean);
      this.learnFrom(msgs);
      await this.loadPeople(this.peopleIn(msgs));
    }
    if (this.page === 'home') this.renderHome();
  }

  renderHome() {
    const list = this.spaces.filter((s) => s.lastActiveTime && (!this.homeUnread || this.isUnread(s))).slice(0, 40);
    if (!list.length) { this.homeList.replaceChildren(emptyState('chat', this.homeUnread ? 'You\'re all caught up' : 'No conversations yet. Click New chat to start one.')); return; }
    const focused = this.homeList.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    this.homeList.replaceChildren(...list.map((s) => {
      const m = this.lastMessage.get(s.name)?.message;
      const who = m ? this.personName(m.sender) : '';
      const un = this.isUnread(s) && !this.isMuted(s);
      return h('button', { class: `home-row${un ? ' unread' : ''}`, 'data-key': s.name, onclick: () => this.openSpace(s) },
        this.spaceIcon(s, 36),
        h('span', { class: 'home-main' },
          h('span', { class: 'home-title' }, this.spaceTitle(s)),
          h('span', { class: 'home-snippet' }, m ? `${who === this.spaceTitle(s) ? '' : `${who}: `}${this.snippet(m)}` : '')),
        h('span', { class: 'home-time' }, fmtShort(s.lastActiveTime)),
        un ? h('span', { class: 'dot' }) : null);
    }));
    if (focused) this.homeList.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
  }

  showMentions() {
    this.leaveSpace('mentions');
    const list = h('div', { class: 'home-list' });
    this.convo.replaceChildren(h('div', { class: 'convo-head' }, h('div', { class: 'convo-title grow' }, 'Mentions')), list);
    this.fillSearch(list, 'annotations.user_mentions.user.name:users/me', 'Messages that mention you will show here');
  }

  showSearch(q) {
    if (!q) return;
    this.leaveSpace('search');
    const list = h('div', { class: 'home-list' });
    const chips = { me: ['Mentions me', 'annotations.user_mentions.user.name:users/me'], unread: ['Unread', 'is_unread()'], file: ['Has file', 'attachment:*'], link: ['Has link', 'has_link()'], dm: ['Direct messages', 'space.space_type = "DIRECT_MESSAGE"'] };
    const on = new Set();
    const run = () => this.fillSearch(list, [quoteFilter(q), ...[...on].map((k) => chips[k][1])].join(' AND '), 'No messages match');
    this.convo.replaceChildren(
      h('div', { class: 'convo-head' }, h('div', { class: 'convo-title grow' }, `Results for “${q}”`)),
      h('div', { class: 'search-chips' }, ...Object.entries(chips).map(([k, [label]]) => h('button', {
        class: 'chip', 'aria-pressed': 'false',
        onclick: (e) => { if (!on.delete(k)) on.add(k); e.currentTarget.setAttribute('aria-pressed', String(on.has(k))); run(); },
      }, label))), list);
    run();
  }

  /** Lists search results in box, newest first. */
  async fillSearch(box, filter, none, pageToken) {
    const seq = box.seq = (box.seq || 0) + 1;
    if (!pageToken) box.replaceChildren(spinner());
    try {
      const r = await api('POST', `${CHAT}/spaces/-/messages:search`, { body: { filter, pageSize: 25, pageToken } });
      const found = (r.results || []).map((x) => x.message).filter(Boolean);
      this.learnFrom(found);
      await this.loadPeople(this.peopleIn(found));
      if (seq !== box.seq) return;
      const rows = found.map((m) => this.resultRow(m, true));
      if (r.nextPageToken) rows.push(h('button', { class: 'btn load-older', onclick: (e) => { e.currentTarget.remove(); this.fillSearch(box, filter, none, r.nextPageToken); } }, 'More results'));
      if (pageToken) box.append(...rows);
      else box.replaceChildren(...(rows.length ? rows : [emptyState('search', none)]));
    } catch (e) {
      if (seq !== box.seq) return;
      if (pageToken) chatError(e); else box.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.fillSearch(box, filter, none)));
    }
  }

  spaceOf(m) { return this.spaces.find((s) => s.name === m.name.split('/messages/')[0]); }

  resultRow(m, withSpace) {
    const s = this.spaceOf(m);
    const who = this.personName(m.sender);
    return h('button', { class: 'home-row', onclick: () => this.goToMessage(m) },
      avatar(who, this.people.get(m.sender?.name)?.photo, 32),
      h('span', { class: 'home-main' },
        h('span', { class: 'home-title' }, who, withSpace && s ? h('span', { class: 'muted' }, ` in ${this.spaceTitle(s)}`) : null),
        h('span', { class: 'home-snippet two' }, this.snippet(m))),
      h('span', { class: 'home-time' }, fmtShort(m.createTime)));
  }

  // ---------- conversation ----------

  async openSpace(s, { quiet = false } = {}) {
    if (this.open?.name === s.name && this.page === 'space' && this.msgList?.isConnected) {
      this.heldUnread = false;
      this.markRead(s);
      if (!quiet) this.composer.input.focus();
      return true;
    }
    this.leaveSpace('space');
    const seq = this.openSeq;
    this.open = s;
    this.olderToken = null;
    this.unreadFrom = this.isUnread(s) ? this.readAt.get(s.name) || '1970-01-01T00:00:00Z' : null;
    this.renderSpaces();

    this.head = h('div', { class: 'convo-head' });
    this.msgList = h('div', { class: 'messages' }, spinner());
    this.jumpBtn = h('button', { class: 'jump-btn hidden', onclick: () => { this.msgList.scrollTop = this.msgList.scrollHeight; } }, icon('down'), 'Jump to latest');
    this.msgList.addEventListener('scroll', () => {
      if (!this.msgList.clientHeight) return; // another view is showing
      const away = this.msgList.scrollHeight - this.msgList.scrollTop - this.msgList.clientHeight;
      this.atNewest = away < 60;
      this.jumpBtn.classList.toggle('hidden', away < 400);
      if (this.msgList.scrollTop < 120 && this.olderToken && !this.loadingOlder) this.loadOlder();
    });
    this.composer = new ChatComposer(this, s, null);
    this.renderHead();
    this.convo.replaceChildren(this.head, h('div', { class: 'messages-wrap' }, this.msgList, this.jumpBtn), this.composer.el);
    this.composer.input.focus();
    this.loadPins(s);
    this.loadMembers(s).catch(() => {});

    try {
      const r = await this.fetchPage(s);
      if (seq !== this.openSeq) return false;
      this.messages = r.messages;
      this.olderToken = r.nextPageToken || null;
      this.renderMessages({ toEnd: true });
      // Start at the first unread message when there are more than fit on screen.
      const line = this.msgList.querySelector('.unread-line');
      if (line && line.offsetTop < this.msgList.scrollTop) this.msgList.scrollTop = Math.max(0, line.offsetTop - 60);
      this.markRead(s);
      return true;
    } catch (e) {
      if (seq === this.openSeq) this.msgList.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => { this.open = null; this.openSpace(s); }));
      return false;
    }
  }

  renderHead() {
    const s = this.open;
    const n = s.membershipCount?.joinedDirectHumanUserCount || this.members.get(s.name)?.length;
    const tab = (id, ic, title) => h('button', { class: `icon-btn${this.sideTab === id ? ' on' : ''}`, title, 'aria-label': title, onclick: () => (this.sideTab === id ? this.closeSide() : this.showSide(id)) }, icon(ic));
    this.head.replaceChildren(...[
      this.spaceIcon(s, 32),
      h('button', { class: 'convo-name', title: 'Conversation options', onclick: (e) => popupMenu(e.currentTarget, this.headMenu(s)) }, h('span', { class: 'convo-title' }, this.spaceTitle(s)), icon('down')),
      s.spaceType === 'DIRECT_MESSAGE' ? null : h('button', { class: 'member-count', onclick: () => this.showSide('members') }, n ? `${n} ${n === 1 ? 'member' : 'members'}` : 'Members'),
      h('span', { class: 'grow' }),
      tab('search', 'search', 'Search in this conversation'),
      tab('threads', 'thread', 'Threads'),
      this.full ? tab('pins', 'tack', 'Pinned messages') : null,
      tab('files', 'clip', 'Files'),
    ].filter(Boolean));
  }

  headMenu(s) {
    return [
      { label: 'View members', icon: 'people', run: () => this.showSide('members') },
      this.full && s.spaceType !== 'DIRECT_MESSAGE' ? { label: 'Add people', icon: 'plus', run: () => this.addPeople(s) } : null,
      { label: 'Conversation options', icon: 'settings', note: 'Pin, mark unread, mute, notifications', run: () => this.spaceMenu(this.head.querySelector('.convo-name'), s) },
    ];
  }

  async fetchPage(s, pageToken, pageSize = PAGE, thread) {
    const r = await api('GET', `${CHAT}/${s.name}/messages`, {
      query: { pageSize, orderBy: 'create_time DESC', showDeleted: true, pageToken, filter: thread ? `thread.name = ${thread}` : undefined },
    });
    const messages = (r.messages || []).reverse();
    this.learnFrom(messages);
    await this.loadPeople(this.peopleIn(messages));
    return { messages, nextPageToken: r.nextPageToken };
  }

  async loadOlder(pageSize) {
    const s = this.open;
    if (!s || !this.olderToken || this.loadingOlder) return false;
    this.loadingOlder = true;
    const seq = this.openSeq;
    try {
      const r = await this.fetchPage(s, this.olderToken, pageSize);
      if (seq !== this.openSeq) return false;
      const known = new Set(this.messages.map((m) => m.name));
      const height = this.msgList.scrollHeight;
      const top = this.msgList.scrollTop;
      this.messages = [...r.messages.filter((m) => !known.has(m.name)), ...this.messages];
      this.olderToken = r.nextPageToken || null;
      this.renderMessages();
      this.msgList.scrollTop = top + this.msgList.scrollHeight - height;
      return true;
    } catch (e) {
      chatError(e);
      return false;
    } finally { this.loadingOlder = false; }
  }

  /** Opens the conversation at one message, going back through older ones if needed. */
  async goToMessage(m) {
    const s = this.spaceOf(m);
    if (!s) { toast('That conversation is no longer in your list', { error: true }); return; }
    if (!await this.openSpace(s, { quiet: true })) return;
    const seq = this.openSeq;
    for (let i = 0; i < 12 && this.olderToken && !this.messages.some((x) => x.name === m.name); i++) {
      while (this.loadingOlder) await new Promise((r) => setTimeout(r, 50));
      if (seq !== this.openSeq || !await this.loadOlder(200)) break;
    }
    if (seq !== this.openSeq) return;
    const inThread = m.threadReply && s.spaceThreadingState !== 'UNTHREADED_MESSAGES';
    if (inThread) await this.openThread(m.thread.name);
    const el = this.root.querySelector(`${inThread ? '.chat-side' : '.messages'} [data-msg="${CSS.escape(m.name)}"]`);
    if (!el) { toast('That message is too far back to show here', { action: s.spaceUri ? { label: 'Open in Google Chat', run: () => hub.openExternal(this.messageLink(m)) } : undefined }); return; }
    el.scrollIntoView({ block: 'center' });
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 2000);
  }

  messageLink(m) {
    const s = this.spaceOf(m);
    const [thread, id] = m.name.split('/messages/')[1].split('.');
    return `https://chat.google.com/${s?.spaceType === 'SPACE' ? 'room' : 'dm'}/${m.name.split('/')[1]}/${m.thread?.name?.split('/threads/')[1] || thread}/${id || thread}`;
  }

  /** Every few seconds: re-reads the newest messages, so edits, reactions and deletions show too. */
  async pollMessages() {
    const s = this.open;
    if (!s || this.page !== 'space' || !this.messages.length && !this.msgList?.querySelector('.empty') || this.polling) return;
    this.polling = true;
    const seq = this.openSeq;
    try {
      const r = await this.fetchPage(s);
      if (seq !== this.openSeq) return;
      const next = this.merge(this.messages, r);
      const changed = this.signature(next) !== this.signature(this.messages);
      this.messages = next;
      if (changed) this.renderMessages();
      if (!this.heldUnread) this.markRead(s);
      if (this.thread) await this.loadThread(true);
    } catch { /* next time */ } finally { this.polling = false; }
  }

  merge(old, r) {
    const fresh = r.messages;
    if (!fresh.length) return [];
    this.settle(this.open.name, fresh);
    const first = ts(fresh[0].createTime);
    const names = new Set(fresh.map((m) => m.name));
    const joined = old.some((m) => names.has(m.name));
    if (!joined && r.nextPageToken) { this.olderToken = r.nextPageToken; return fresh; } // away so long that there's a gap
    return [...old.filter((m) => !names.has(m.name) && ts(m.createTime) <= first && r.nextPageToken), ...fresh];
  }

  /** A sent message that has arrived in the list no longer needs its "Sending" copy. */
  settle(space, messages) {
    const waiting = this.pending.get(space);
    if (!waiting?.length) return;
    const ids = new Set(messages.map((m) => m.clientAssignedMessageId).filter(Boolean));
    this.pending.set(space, waiting.filter((p) => !ids.has(p.clientId)));
  }

  signature(list) {
    return JSON.stringify(list.map((m) => [m.name, m.lastUpdateTime, m.deleteTime, m.emojiReactionSummaries]));
  }

  get threaded() { return this.open?.spaceThreadingState !== 'UNTHREADED_MESSAGES'; }

  renderMessages({ toEnd = false } = {}) {
    const box = this.msgList;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const top = box.scrollTop;
    const waiting = (this.pending.get(this.open.name) || []).filter((m) => !m.threadReply);
    const roots = this.threaded ? this.messages.filter((m) => !m.threadReply) : this.messages;
    const replies = new Map();
    if (this.threaded) for (const m of this.messages) if (m.threadReply && !m.deleteTime) replies.set(m.thread.name, [...(replies.get(m.thread.name) || []), m]);
    // A deleted message is only worth a line if people replied to it or it was the author's own doing.
    const nodes = this.messageNodes([...roots, ...waiting], { replies });
    if (this.olderToken) nodes.unshift(h('div', { class: 'loading-older' }, h('div', { class: 'spinner' })));
    if (!roots.length && !waiting.length) nodes.push(emptyState('chat', replies.size ? 'Recent messages are in threads. Scroll up for older ones.' : 'No messages yet. Say hello!'));
    this.swap(box, nodes);
    if (toEnd || near) box.scrollTop = box.scrollHeight; else box.scrollTop = top;
    if (this.sideTab === 'threads' && !this.thread) this.renderThreads();
  }

  /** Replaces a list's contents without losing the message being edited or the keyboard position. */
  swap(box, nodes) {
    const el = document.activeElement;
    const had = box.contains(el) ? { key: el.closest('[data-msg]')?.dataset.msg, field: el.tagName === 'TEXTAREA' ? el : null, a: el.selectionStart, b: el.selectionEnd } : null;
    box.replaceChildren(...nodes);
    if (had?.field?.isConnected) { had.field.focus({ preventScroll: true }); had.field.setSelectionRange(had.a, had.b); }
    else if (had?.key) box.querySelector(`[data-msg="${CSS.escape(had.key)}"]`)?.focus({ preventScroll: true });
  }

  messageNodes(list, { replies = new Map(), inThread = false } = {}) {
    const nodes = [];
    let prev = null;
    let lastDay = '';
    let lined = inThread || !this.unreadFrom;
    for (const m of list) {
      const day = new Date(m.createTime).toDateString();
      if (day !== lastDay) { if (!inThread || lastDay) nodes.push(h('div', { class: 'day-sep' }, h('span', {}, this.dayName(m.createTime)))); lastDay = day; prev = null; }
      if (!lined && ts(m.createTime) > ts(this.unreadFrom) && m.sender?.name !== this.meName) { nodes.push(h('div', { class: 'unread-line' }, h('span', {}, 'Unread'))); lined = true; prev = null; }
      const cont = prev && !prev.deleteTime && !m.deleteTime && prev.sender?.name === m.sender?.name && ts(m.createTime) - ts(prev.createTime) < 5 * 60000 && !replies.get(prev.thread?.name)?.length;
      nodes.push(this.messageNode(m, { cont, inThread, replies: m.threadReply ? [] : replies.get(m.thread?.name) || [] }));
      prev = m;
    }
    return nodes;
  }

  dayName(t) {
    const d = new Date(t);
    const y = new Date();
    y.setDate(y.getDate() - 1);
    if (sameDay(d, y)) return 'Yesterday';
    if (sameDay(d, new Date())) return 'Today';
    return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  }

  textOptions(m) {
    const extra = new Map((m.annotations || []).filter((a) => a.customEmojiMetadata?.customEmoji).map((a) => [String(a.customEmojiMetadata.customEmoji.emojiName).replace(/:/g, ''), a.customEmojiMetadata.customEmoji.temporaryImageUri]));
    return {
      who: (name) => ({ me: name === this.meName || name === 'users/all', name: this.mentionName(name, m), attrs: this.mentionAttrs(name, m) }),
      emoji: (name) => { const u = extra.get(name) || this.emojiUrl(name); return /^https:/i.test(u || '') ? u : null; },
    };
  }

  // ---------- a person's card, when you point at their @name ----------

  /** Makes an @name something you can point at and click. Not @all; apps and you have a card but no chat to open. */
  mentionAttrs(id, m) {
    if (!/^users\/\d+$/.test(id)) return {};
    const app = (m.annotations || []).some((a) => a.userMention?.user?.name === id && a.userMention.user.type === 'BOT');
    const attrs = { 'data-user': id, 'data-name': this.mentionName(id, m), 'data-app': app, title: '' }; // no title: the message's own would show over the card
    if (app || id === this.meName) return attrs;
    const open = () => { this.hidePerson(); this.messagePerson(id, attrs['data-name']); };
    return {
      ...attrs, class: 'mention person', role: 'link', tabindex: 0,
      onclick: (e) => { e.stopPropagation(); if (!getSelection().toString()) open(); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); open(); } },
    };
  }

  /** Opens the direct message with someone, starting one if there isn't any yet. */
  async messagePerson(user, name) {
    if (this.openingPerson) return;
    this.openingPerson = true;
    try { await this.startChat([{ user, name }]); } catch (e) { chatError(e); } finally { this.openingPerson = false; }
  }

  hoverPerson(e) {
    const at = e.target.closest?.('.mention[data-user]');
    const id = at?.dataset.user || null;
    this.mouse = [e.clientX, e.clientY];
    if (id === this.hovered) return; // same person, or still nobody
    this.hidePerson();
    if (!id) return;
    this.hovered = id;
    this.hoverTimer = setTimeout(() => this.showPerson(id, at.dataset.name, at.dataset.app !== undefined), 300);
  }

  hidePerson() {
    clearTimeout(this.hoverTimer);
    this.hovered = null;
    this.personCard?.remove();
    this.personCard = null;
  }

  async showPerson(id, name, app) {
    const draw = (p) => {
      this.personCard?.remove();
      this.personCard = this.personCardFor(id, name, app, p);
      hoverCard(...this.cardAt, this.personCard);
    };
    this.cardAt = this.mouse;
    const known = this.profiles.get(id);
    draw(known instanceof Promise ? null : known);
    if (app || (known && !(known instanceof Promise))) return;
    const p = await this.loadProfile(id);
    if (p && this.hovered === id) draw(p);
  }

  /** Job title, phone and so on from the company directory. Asked for once, the first time you point at someone. */
  loadProfile(id) {
    if (!this.profiles.has(id)) {
      this.profiles.set(id, api('GET', `${PEOPLE}/people:batchGet`, {
        query: { resourceNames: [id.replace('users/', 'people/')], personFields: 'names,photos,emailAddresses,organizations,phoneNumbers,locations' },
      }).then((r) => {
        const person = r.responses?.[0]?.person || {};
        const now = (list) => (list || []).find((x) => x.current) || list?.[0] || {};
        const job = now(person.organizations);
        const place = now(person.locations);
        const p = {
          ...this.fromPerson(person),
          job: [job.title, job.department].filter(Boolean).join(' · '),
          phone: person.phoneNumbers?.[0]?.value || '',
          place: [place.buildingId || place.value, place.deskCode].filter(Boolean).join(', '),
        };
        this.profiles.set(id, p);
        return p;
      }).catch(() => { this.profiles.delete(id); return null; })); // tried again next time
    }
    return this.profiles.get(id);
  }

  personCardFor(id, name, app, p) {
    const known = this.people.get(id);
    const me = id === this.meName;
    const email = p?.email || known?.email || (me ? this.ctx.state.profile.email : '');
    const row = (ic, text) => (text ? h('div', { class: 'person-row' }, icon(ic), h('span', {}, text)) : null);
    return h('div', { class: 'person-card', role: 'tooltip' },
      h('div', { class: 'person-top' }, avatar(name, p?.photo || known?.photo || (me ? this.ctx.state.profile.picture : null), 48),
        h('div', {}, h('strong', {}, name), app ? h('div', { class: 'muted small' }, 'App') : p?.job ? h('div', { class: 'muted small' }, p.job) : null)),
      row('mail', email), row('phone', p?.phone), row('pin', p?.place),
      app || me ? null : h('div', { class: 'muted small person-hint' }, 'Click to send a direct message'));
  }

  messageNode(m, { cont, inThread, replies }) {
    const mine = m.sender?.name === this.meName;
    const who = this.personName(m.sender);
    const time = fmtTime(m.createTime);
    const cls = `chat-msg${cont ? ' cont' : ''}${mine ? ' mine' : ''}`;
    const side = mine ? null : cont ? h('span', { class: 'chat-gutter' }) : avatar(who, this.people.get(m.sender?.name)?.photo, 32);
    const head = cont ? null : h('div', { class: 'chat-head' }, mine ? null : h('strong', {}, who), h('span', { class: 'muted small', title: fmtLong(m.createTime) }, time));
    const thread = replies.length ? this.repliesButton(m, replies) : null;

    if (m.deleteTime) {
      const by = m.deletionMetadata?.deletionType === 'CREATOR' ? 'Message deleted by its author' : m.deletionMetadata?.deletionType === 'ADMIN' ? 'Message deleted by an admin' : 'Message deleted';
      return h('div', { class: cls, 'data-msg': m.name }, side, h('div', { class: 'chat-body' }, head, h('div', { class: 'bubble deleted' }, icon('trash'), by), thread));
    }
    if (this.editing?.name === m.name) {
      return h('div', { class: `${cls} editing`, 'data-msg': m.name }, side, h('div', { class: 'chat-body' }, head, this.editing.el));
    }

    const quoted = m.quotedMessageMetadata;
    const snap = quoted?.quotedMessageSnapshot;
    const forward = quoted?.quoteType === 'FORWARD';
    const gifs = [...new Set(m.attachedGifs?.length ? m.attachedGifs.map((g) => g.uri) : gifLinks(m.text))].filter((u) => /^https:/i.test(u || ''));
    const hasPicture = !!(gifs.length || m.attachment?.length || m.cardsV2?.length);
    const text = dropEmptyLinks(m.formattedText || m.text, hasPicture);
    const parts = [
      forward ? h('div', { class: 'forwarded small muted' }, icon('forward'), `Forwarded${quoted.forwardedMetadata?.spaceDisplayName ? ` from ${quoted.forwardedMetadata.spaceDisplayName}` : ''}`) : null,
      quoted ? h('button', { class: 'quote', title: 'Go to the original message', onclick: () => this.goToQuoted(quoted.name) },
        h('strong', {}, /^users\//.test(snap?.sender || '') ? this.personName({ name: snap.sender }) : snap?.sender || 'Message'),
        h('span', {}, this.words(dropEmptyLinks(snap?.text)) || (snap?.attachments?.length ? 'Attachment' : snap?.text ? 'GIF' : ''))) : null,
      text ? chatText(text, { ...this.textOptions(m), plain: dropEmptyLinks(m.text, hasPicture) }) : null,
      ...(m.attachment || []).concat(forward ? snap?.attachments || [] : []).map((a) => this.attachmentNode(a)),
      ...(m.localFiles || []).map((f) => h('div', { class: 'chat-file' }, icon('clip'), f)),
      ...gifs.map((src) => h('img', { class: 'chat-pic', src, alt: 'GIF', referrerpolicy: 'no-referrer' })),
      ...chatCards(m),
    ].filter(Boolean);
    if (!parts.length) parts.push(h('div', { class: 'muted' }, m.fallbackText || 'This message can only be shown in Google Chat.'));
    if (m.lastUpdateTime && ts(m.lastUpdateTime) > ts(m.createTime) && !m.state) parts.push(h('span', { class: 'edited muted', title: fmtLong(m.lastUpdateTime) }, 'Edited'));

    const pinned = this.pins.get(this.open?.name)?.has(m.name);
    const state = m.state === 'sending' ? h('div', { class: 'muted small' }, 'Sending…')
      : m.state === 'failed' ? h('div', { class: 'send-failed small' }, `Not sent. ${m.error || ''} `, h('button', { class: 'link-btn', onclick: () => this.deliver(m) }, 'Try again'), h('button', { class: 'link-btn', onclick: () => this.dropPending(m) }, 'Remove')) : null;
    return h('div', {
      class: `${cls}${this.mentionsMe(m) && !mine ? ' mentions-me' : ''}`, 'data-msg': m.name, tabindex: -1,
      'aria-label': `${who}, ${time}. ${this.snippet(m)}`,
      onkeydown: (e) => this.messageKey(e, m, inThread),
      oncontextmenu: (e) => { if (m.state || getSelection().toString() || e.target.closest('a, textarea')) return; e.preventDefault(); this.messageMenu(e.currentTarget.querySelector('.bubble'), m, inThread); },
    }, side,
    h('div', { class: 'chat-body' }, head,
      pinned ? h('div', { class: 'pinned-mark small muted' }, icon('tack'), 'Pinned') : null,
      h('div', { class: 'bubble', title: cont ? time : null }, ...parts),
      state, m.state ? null : this.reactionRow(m), thread),
    m.state ? null : this.toolbar(m, inThread, mine));
  }

  repliesButton(m, replies) {
    const last = replies[replies.length - 1];
    const people = [...new Map(replies.map((r) => [r.sender?.name, r.sender])).values()].slice(-3);
    const fresh = this.unreadFrom ? replies.filter((r) => ts(r.createTime) > ts(this.unreadFrom) && r.sender?.name !== this.meName).length : 0;
    return h('button', { class: `replies${this.thread === m.thread.name ? ' on' : ''}`, onclick: () => this.openThread(m.thread.name, true) },
      ...people.map((u) => avatar(this.personName(u), this.people.get(u?.name)?.photo, 20)),
      h('strong', {}, fresh ? `${fresh} unread · ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}` : `${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`),
      h('span', { class: 'muted small' }, `Last reply ${fmtShort(last.createTime)}`));
  }

  // ---------- attachments ----------

  attachmentNode(a) {
    const name = a.contentName || 'Attachment';
    const res = a.attachmentDataRef?.resourceName;
    const drive = a.driveDataRef?.driveFileId;
    if (res && /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.contentType || '')) {
      const img = h('img', { class: 'chat-pic', alt: name });
      const btn = h('button', { class: 'pic-btn', title: name, onclick: () => this.lightbox(a) }, img);
      this.picture(a).then((src) => { img.src = src; }).catch(() => btn.replaceWith(this.fileButton(a)));
      img.addEventListener('load', () => { const b = this.msgList; if (b && b.scrollHeight - b.scrollTop - b.clientHeight < 80 + img.offsetHeight) b.scrollTop = b.scrollHeight; }, { once: true });
      return btn;
    }
    if (drive) return h('button', { class: 'chat-file', title: 'Open in Google Drive', onclick: () => hub.openExternal(`https://drive.google.com/open?id=${encodeURIComponent(drive)}`) }, icon('external'), name);
    return this.fileButton(a);
  }

  fileButton(a) {
    const res = a.attachmentDataRef?.resourceName;
    return h('button', { class: 'chat-file', title: res ? 'Download' : null, disabled: !res, onclick: () => this.download(a) }, icon(res ? 'download' : 'clip'), a.contentName || 'Attachment');
  }

  picture(a) {
    const key = a.attachmentDataRef.resourceName;
    if (!this.pictures.has(key)) {
      const p = hub.chat.preview({ accountId: this.accountId, resourceName: key, contentType: a.contentType }).then((r) => { if (!r.ok) throw new Error(r.error); return r.data; });
      p.catch(() => this.pictures.delete(key));
      this.pictures.set(key, p);
      if (this.pictures.size > 80) this.pictures.delete(this.pictures.keys().next().value);
    }
    return this.pictures.get(key);
  }

  async lightbox(a) {
    const src = await this.picture(a).catch(() => null);
    if (!src) return;
    const close = () => { el.remove(); document.removeEventListener('keydown', key, true); };
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const el = h('div', { class: 'lightbox', onclick: (e) => { if (e.target.tagName !== 'BUTTON') close(); } },
      h('img', { src, alt: a.contentName || '' }),
      h('div', { class: 'lightbox-bar' }, h('button', { class: 'btn', onclick: () => this.download(a) }, 'Download'), h('button', { class: 'btn', onclick: close }, 'Close')));
    document.addEventListener('keydown', key, true);
    document.body.append(el);
  }

  async download(a) {
    const r = await hub.chat.save({ accountId: this.accountId, resourceName: a.attachmentDataRef.resourceName, filename: a.contentName });
    if (!r.ok) { if (r.error) toast(`Download failed: ${r.error}`, { error: true }); } else if (r.data.saved) toast('Saved', { action: { label: 'Show in folder', run: () => hub.showItem(r.data.path) } });
  }

  // ---------- reactions ----------

  emojiKey(e) { return e?.unicode || e?.customEmoji?.uid || ''; }

  reactionRow(m) {
    const all = m.emojiReactionSummaries || [];
    if (!all.length) return null;
    const known = this.reactors.get(m.name);
    const key = JSON.stringify(all);
    if (known?.key !== key) this.loadReactors(m, key);
    return h('div', { class: 'reactions' }, ...all.map((r) => {
      const k = this.emojiKey(r.emoji);
      const users = (known?.list || []).filter((x) => this.emojiKey(x.emoji) === k).map((x) => x.user);
      const names = users.map((u) => this.personName(u)).join(', ');
      const url = r.emoji.customEmoji?.temporaryImageUri || this.customEmoji.find((e) => e.uid === k)?.url;
      return h('button', { class: `reaction${users.some((u) => u?.name === this.meName) ? ' mine' : ''}`, title: names, 'aria-label': `${r.emoji.unicode || 'Custom emoji'}, ${r.reactionCount}. ${names}`, onclick: () => this.react(m, r.emoji) },
        r.emoji.unicode || (url ? h('img', { class: 'custom-emoji', src: url, alt: '' }) : '▫️'), h('span', {}, String(r.reactionCount || 1)));
    }), h('button', { class: 'reaction add', title: 'Add reaction', onclick: (e) => this.pickReaction(e.currentTarget, m) }, icon('smile')));
  }

  async loadReactors(m, key) {
    if (this.reactors.get(m.name)?.loading === key) return;
    this.reactors.set(m.name, { ...this.reactors.get(m.name), loading: key });
    try {
      const list = await this.listAll(`${CHAT}/${m.name}/reactions`, 'reactions', {}, 200);
      list.forEach((r) => this.learn(r.user));
      await this.loadPeople(list.map((r) => r.user?.name));
      this.reactors.set(m.name, { key, list });
      this.redraw(m);
    } catch { /* counts still show */ }
  }

  redraw(m) {
    if (!this.open || !m.name.startsWith(`${this.open.name}/`)) return;
    clearTimeout(this.redrawTimer); // several answers often arrive together
    this.redrawTimer = setTimeout(() => { if (this.open) { this.renderMessages(); if (this.thread) this.renderThread(); } }, 60);
  }

  pickReaction(anchor, m) {
    emojiPicker(anchor, (e) => this.react(m, e.unicode ? { unicode: e.unicode } : { customEmoji: { uid: e.custom.uid } }), this.customEmoji);
  }

  /** Adds my reaction, or takes it back if it's already there. */
  async react(m, emoji) {
    const k = this.emojiKey(emoji);
    const filter = `${emoji.unicode ? `emoji.unicode = "${emoji.unicode}"` : `emoji.custom_emoji.uid = "${k}"`} AND user.name = "${this.meName}"`;
    try {
      const mine = (await api('GET', `${CHAT}/${m.name}/reactions`, { query: { filter, pageSize: 1 } })).reactions?.[0];
      if (mine) await api('DELETE', `${CHAT}/${mine.name}`);
      else await api('POST', `${CHAT}/${m.name}/reactions`, { body: { emoji: emoji.unicode ? { unicode: emoji.unicode } : { customEmoji: { uid: k } } } });
      if (emoji.unicode && !mine) RecentEmoji.add(emoji.unicode);
      this.replaceMessage(await api('GET', `${CHAT}/${m.name}`));
    } catch (e) { chatError(e); }
  }

  replaceMessage(m) {
    const put = (list) => list.map((x) => (x.name === m.name ? m : x));
    this.messages = put(this.messages);
    if (this.threadMessages) this.threadMessages = put(this.threadMessages);
    this.redraw(m);
  }

  // ---------- message actions ----------

  toolbar(m, inThread, mine) {
    const btn = (ic, title, run) => h('button', { class: 'icon-btn mini', title, 'aria-label': title, tabindex: -1, onclick: (e) => run(e.currentTarget) }, icon(ic));
    return h('div', { class: 'msg-tools' },
      ...RecentEmoji.get().slice(0, 3).map((c) => h('button', { class: 'icon-btn mini', title: `React with ${c}`, tabindex: -1, onclick: () => this.react(m, { unicode: c }) }, c)),
      btn('smile', 'Add reaction', (el) => this.pickReaction(el, m)),
      mine ? btn('pen', 'Edit', () => this.edit(m)) : null,
      !inThread && this.threaded ? btn('thread', 'Reply in thread', () => this.openThread(m.thread.name, true)) : null,
      btn('quote', 'Quote in reply', () => this.quote(m, inThread)),
      btn('more', 'More actions', (el) => this.messageMenu(el, m, inThread)));
  }

  messageMenu(anchor, m, inThread) {
    const mine = m.sender?.name === this.meName;
    const pin = this.pins.get(this.open.name)?.get(m.name);
    popupMenu(anchor, [
      !inThread && this.threaded ? { label: 'Reply in thread', icon: 'thread', run: () => this.openThread(m.thread.name, true) } : null,
      { label: 'Quote in reply', icon: 'quote', run: () => this.quote(m, inThread) },
      { label: 'Forward', icon: 'forward', run: () => this.forward(m) },
      '-',
      { label: 'Mark as unread', icon: 'unread', run: () => this.markUnread(this.open, m) },
      this.full ? { label: pin ? 'Unpin' : 'Pin', icon: 'tack', run: () => this.togglePin(m, pin) } : null,
      m.text ? { label: 'Copy text', icon: 'copy', run: () => { navigator.clipboard.writeText(this.words(dropEmptyLinks(m.text, false), m)); toast('Text copied'); } } : null,
      { label: 'Copy link to this message', icon: 'link', run: () => { navigator.clipboard.writeText(this.messageLink(m)); toast('Link copied'); } },
      mine ? '-' : null,
      mine ? { label: 'Edit', icon: 'pen', run: () => this.edit(m) } : null,
      mine ? { label: 'Delete', icon: 'trash', danger: true, run: () => this.remove(m) } : null,
    ]);
  }

  messageKey(e, m, inThread) {
    if (e.target !== e.currentTarget || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = [...e.currentTarget.parentElement.querySelectorAll('[data-msg]')];
    const at = all.indexOf(e.currentTarget);
    const run = {
      ArrowUp: () => all[at - 1]?.focus(),
      ArrowDown: () => (all[at + 1] || (inThread ? this.threadComposer : this.composer).input).focus(),
      ArrowRight: () => { if (!inThread && this.threaded) this.openThread(m.thread.name); },
      r: () => (inThread || !this.threaded ? this.quote(m, inThread) : this.openThread(m.thread.name, true)),
      Enter: () => (inThread || !this.threaded ? this.quote(m, inThread) : this.openThread(m.thread.name, true)),
    }[e.key];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  }

  quote(m, inThread) { (inThread ? this.threadComposer : this.composer).setQuote(m); }

  goToQuoted(name) {
    const el = this.root.querySelector(`[data-msg="${CSS.escape(name)}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2000); return; }
    api('GET', `${CHAT}/${name}`).then((m) => this.goToMessage(m)).catch(() => toast('The original message isn\'t available', { error: true }));
  }

  edit(m) {
    const { text, mentions } = this.toEditable(m);
    const input = h('textarea', { class: 'edit-box', rows: Math.min(8, text.split('\n').length), value: text, 'aria-label': 'Edit message' });
    const done = () => { this.editing = null; this.renderMessages(); if (this.thread) this.renderThread(); (m.threadReply && this.thread ? this.threadComposer : this.composer)?.input.focus(); };
    const save = async () => {
      const value = ChatComposer.encode(input.value.trim(), mentions);
      if (!value && !m.attachment?.length) { this.editing = null; this.renderMessages(); this.remove(m); return; }
      btn.disabled = true;
      try {
        const saved = value === ChatComposer.encode(text, mentions) ? m : await api('PATCH', `${CHAT}/${m.name}`, { query: { updateMask: 'text' }, body: { text: value } });
        done();
        this.replaceMessage(saved);
      } catch (e) { btn.disabled = false; chatError(e); }
    };
    const btn = h('button', { class: 'btn primary', onclick: save }, 'Save');
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); }
      if (e.key === 'Escape') { e.preventDefault(); done(); }
    });
    this.editing = { name: m.name, el: h('div', { class: 'edit-wrap' }, input, h('div', { class: 'edit-actions' }, h('button', { class: 'btn', onclick: done }, 'Cancel'), btn)) };
    this.renderMessages();
    if (this.thread) this.renderThread();
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }

  /** A sent message as it was typed: <users/123> becomes @Name again. */
  toEditable(m) {
    const mentions = new Map();
    const text = cleanText(m.formattedText || m.text).replace(/<(users\/[^<>\s]+)>/g, (_x, id) => {
      const name = this.mentionName(id, m);
      mentions.set(name, id);
      return `@${name}`;
    }).replace(/<(https?:[^<>|\s]+)>/g, '$1'); // plain links come back in brackets
    return { text, mentions };
  }

  remove(m) {
    const has = !m.threadReply && this.messages.some((x) => x.threadReply && x.thread?.name === m.thread?.name);
    chatDialog('Delete message?', h('p', {}, `This deletes it for everyone in the conversation${has ? ', along with its replies' : ''}. It can't be undone.`), [{
      label: 'Delete', danger: true,
      run: async () => {
        await api('DELETE', `${CHAT}/${m.name}`, { query: { force: has } });
        this.pollMessages();
      },
    }]);
  }

  async loadPins(s) {
    if (!this.full) return;
    try {
      const list = await this.listAll(`${CHAT}/${s.name}/messagePins`, 'messagePins');
      this.pins.set(s.name, new Map(list.map((p) => [p.message, p])));
      if (this.open?.name === s.name && list.length && this.messages.length) this.renderMessages();
      if (this.sideTab === 'pins') this.renderPins();
    } catch { /* not offered in this conversation */ }
  }

  async togglePin(m, pin) {
    const s = this.open;
    try {
      if (pin) await api('DELETE', `${CHAT}/${pin.name}`);
      else await api('POST', `${CHAT}/${s.name}/messagePins`, { body: { message: m.name } });
      await this.loadPins(s);
      if (this.open === s) { this.renderMessages(); if (this.thread) this.renderThread(); }
      toast(pin ? 'Message unpinned' : 'Message pinned');
    } catch (e) { chatError(e); }
  }

  forward(m) {
    const note = h('input', { type: 'text', class: 'chat-input', placeholder: 'Add a message (optional)', 'aria-label': 'Add a message' });
    let to = null;
    const find = h('input', { type: 'search', class: 'chat-input', placeholder: 'Find a conversation', 'aria-label': 'Find a conversation' });
    const list = h('div', { class: 'pick-list' });
    const draw = () => {
      const q = find.value.trim().toLowerCase();
      list.replaceChildren(...this.spaces.filter((s) => this.spaceTitle(s).toLowerCase().includes(q)).slice(0, 30).map((s) => h('button', { class: `pick${to === s ? ' on' : ''}`, 'aria-pressed': String(to === s), onclick: () => { to = s; draw(); } }, this.spaceIcon(s, 26), h('span', { class: 'grow' }, this.spaceTitle(s)), to === s ? icon('check') : null)));
    };
    find.addEventListener('input', draw);
    draw();
    chatDialog('Forward message', h('div', { class: 'dialog-stack' }, h('div', { class: 'quote' }, h('strong', {}, this.personName(m.sender)), h('span', {}, this.snippet(m))), find, list, note), [{
      label: 'Forward', primary: true,
      run: async () => {
        if (!to) throw new Error('Choose a conversation first.');
        await api('POST', `${CHAT}/${to.name}/messages`, {
          query: { requestId: crypto.randomUUID() },
          body: { text: note.value.trim() || undefined, quotedMessageMetadata: { name: m.name, lastUpdateTime: m.lastUpdateTime || m.createTime, quoteType: 'FORWARD' } },
        });
        toast(`Forwarded to ${this.spaceTitle(to)}`);
        if (this.open === to) this.pollMessages();
      },
    }]);
  }

  // ---------- side panel ----------

  closeSide() {
    this.threadComposer?.keep();
    this.sideTab = null;
    this.thread = null;
    this.threadMessages = null;
    this.threadComposer = null;
    this.side?.classList.add('hidden');
    this.side?.replaceChildren();
    if (this.open && this.head) this.renderHead();
  }

  sideFrame(title, ...body) {
    this.side.classList.remove('hidden');
    this.side.replaceChildren(this.dividers.side, h('div', { class: 'convo-head' }, this.thread ? h('button', { class: 'icon-btn', title: 'All threads', onclick: () => this.showSide('threads') }, icon('left')) : null,
      h('div', { class: 'convo-title grow' }, title), h('button', { class: 'icon-btn', title: 'Close', onclick: () => { this.closeSide(); this.composer?.input.focus(); } }, icon('close'))), ...body);
    this.renderHead();
  }

  showSide(tab) {
    this.threadComposer?.keep();
    this.thread = null;
    this.threadMessages = null;
    this.sideTab = tab;
    this.sideBox = h('div', { class: 'side-body' });
    if (tab === 'search') {
      const input = h('input', { type: 'search', class: 'chat-input', placeholder: 'Search this conversation', 'aria-label': 'Search this conversation' });
      const s = this.open;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) this.fillSearch(this.sideBox, `${quoteFilter(input.value)} AND space.name = "${s.name}"`, 'No messages match'); });
      this.sideFrame('Search', h('div', { class: 'side-search' }, input), this.sideBox);
      input.focus();
      return;
    }
    this.sideFrame({ threads: 'Threads', pins: 'Pinned messages', files: 'Files', members: 'Members' }[tab], this.sideBox);
    if (tab === 'threads') this.renderThreads();
    if (tab === 'pins') { this.renderPins(); this.loadPins(this.open); }
    if (tab === 'files') this.loadFiles();
    if (tab === 'members') this.renderMembers();
  }

  renderThreads() {
    const by = new Map();
    for (const m of this.messages) if (m.threadReply && !m.deleteTime) by.set(m.thread.name, [...(by.get(m.thread.name) || []), m]);
    const rows = [...by].sort((a, b) => ts(b[1][b[1].length - 1].createTime) - ts(a[1][a[1].length - 1].createTime)).map(([name, list]) => {
      const root = this.messages.find((m) => m.thread?.name === name && !m.threadReply);
      const m = root || list[0];
      return h('button', { class: 'home-row', onclick: () => this.openThread(name, true) }, avatar(this.personName(m.sender), this.people.get(m.sender?.name)?.photo, 32),
        h('span', { class: 'home-main' }, h('span', { class: 'home-title' }, this.personName(m.sender)), h('span', { class: 'home-snippet two' }, this.snippet(m)), h('span', { class: 'replies-count' }, `${list.length} ${list.length === 1 ? 'reply' : 'replies'}`)),
        h('span', { class: 'home-time' }, fmtShort(list[list.length - 1].createTime)));
    });
    this.sideBox.replaceChildren(...(rows.length ? rows : [emptyState('thread', 'No threads in recent messages')]));
  }

  async renderPins() {
    const s = this.open;
    const box = this.sideBox;
    const pins = [...(this.pins.get(s.name)?.values() || [])];
    if (!pins.length) { box.replaceChildren(emptyState('tack', 'No pinned messages')); return; }
    const got = await mapLimit(pins, 5, (p) => this.messages.find((m) => m.name === p.message) || api('GET', `${CHAT}/${p.message}`));
    const list = got.filter((m) => ok(m) && !m.deleteTime);
    this.learnFrom(list);
    if (this.open === s && this.sideTab === 'pins') box.replaceChildren(...list.map((m) => this.resultRow(m)));
  }

  async loadFiles(pageToken) {
    const s = this.open;
    const box = this.sideBox;
    if (!pageToken) box.replaceChildren(spinner());
    try {
      const r = await api('POST', `${CHAT}/spaces/-/messages:search`, { body: { filter: `attachment:* AND space.name = "${s.name}"`, pageSize: 50, pageToken } });
      const found = (r.results || []).map((x) => x.message).filter(Boolean);
      this.learnFrom(found);
      if (!box.isConnected) return;
      const rows = found.flatMap((m) => (m.attachment || []).map((a) => h('div', { class: 'file-row' }, this.attachmentNode(a), h('button', { class: 'link-btn small', title: 'Go to message', onclick: () => this.goToMessage(m) }, `${a.contentName || 'Attachment'} · ${this.personName(m.sender)}, ${fmtShort(m.createTime)}`))));
      if (r.nextPageToken) rows.push(h('button', { class: 'btn load-older', onclick: (e) => { e.currentTarget.remove(); this.loadFiles(r.nextPageToken); } }, 'More files'));
      if (pageToken) box.append(...rows); else box.replaceChildren(...(rows.length ? rows : [emptyState('clip', 'No files shared here yet')]));
    } catch (e) { if (box.isConnected) box.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.loadFiles())); }
  }

  async loadMembers(s, fresh = false) {
    if (!fresh && this.members.has(s.name)) return this.members.get(s.name);
    const list = (await this.listAll(`${CHAT}/${s.name}/members`, 'memberships', {}, 500)).filter((m) => m.member);
    list.forEach((m) => this.learn(m.member));
    await this.loadPeople(list.map((m) => m.member.name));
    list.sort((a, b) => this.personName(a.member).localeCompare(this.personName(b.member)));
    this.members.set(s.name, list);
    return list;
  }

  async renderMembers() {
    const s = this.open;
    const box = this.sideBox;
    box.replaceChildren(spinner());
    try {
      const list = await this.loadMembers(s, true);
      if (!box.isConnected) return;
      const manage = this.full && s.spaceType === 'SPACE' && ['ROLE_MANAGER', 'ROLE_ASSISTANT_MANAGER'].includes(list.find((m) => m.member.name === this.meName)?.role);
      const role = { ROLE_MANAGER: 'Owner', ROLE_ASSISTANT_MANAGER: 'Manager' };
      box.replaceChildren(...[
        this.full && s.spaceType !== 'DIRECT_MESSAGE' ? h('button', { class: 'btn side-add', onclick: () => this.addPeople(s) }, icon('plus'), 'Add people') : null,
        ...list.map((m) => {
          const p = this.people.get(m.member.name);
          const me = m.member.name === this.meName;
          return h('div', { class: 'member' }, avatar(p?.name || this.personName(m.member), p?.photo, 32),
            h('div', { class: 'home-main' }, h('span', {}, me ? `${this.ctx.state.profile.name} (you)` : this.personName(m.member), role[m.role] ? h('span', { class: 'muted small' }, ` · ${role[m.role]}`) : null), h('span', { class: 'muted small' }, p?.email || '')),
            me || m.member.type === 'BOT' ? null : h('button', { class: 'icon-btn mini', title: 'Message', onclick: () => this.startChat([{ user: m.member.name, name: this.personName(m.member) }]).catch(chatError) }, icon('chat')),
            manage && !me ? h('button', { class: 'icon-btn mini', title: 'Remove from space', onclick: () => chatDialog(`Remove ${this.personName(m.member)}?`, h('p', {}, 'They won\'t be able to see this space any more.'), [{ label: 'Remove', danger: true, run: async () => { await api('DELETE', `${CHAT}/${m.name}`); this.renderMembers(); } }]) }, icon('close')) : null);
        }),
      ].filter(Boolean));
    } catch (e) { if (box.isConnected) box.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.renderMembers())); }
  }

  // ---------- threads ----------

  async openThread(name, focus = false) {
    if (this.thread !== name) {
      this.threadComposer?.keep();
      this.sideTab = 'threads';
      this.thread = name;
      this.threadMessages = null;
      this.threadBox = h('div', { class: 'messages' }, spinner());
      this.threadComposer = new ChatComposer(this, this.open, name);
      this.sideFrame('Thread', this.threadBox, this.threadComposer.el);
      this.renderMessages(); // marks the open thread
      await this.loadThread();
    }
    if (focus) this.threadComposer?.input.focus();
  }

  async loadThread(quiet = false) {
    const name = this.thread;
    try {
      const r = await this.fetchPage(this.open, undefined, 200, name);
      if (this.thread !== name) return;
      this.settle(this.open.name, r.messages);
      const changed = this.signature(r.messages) !== this.signature(this.threadMessages || []);
      this.threadMessages = r.messages;
      if (changed || !quiet) this.renderThread(!quiet);
    } catch (e) {
      if (this.thread === name && !quiet) this.threadBox.replaceChildren(errorState(explainError(e, 'Google Chat API'), () => this.loadThread()));
    }
  }

  renderThread(toEnd = false) {
    if (!this.threadMessages) return;
    const box = this.threadBox;
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const top = box.scrollTop;
    const waiting = (this.pending.get(this.open.name) || []).filter((m) => m.threadReply && m.thread.name === this.thread);
    const list = this.threadMessages.filter((m) => !m.deleteTime || !m.threadReply);
    const nodes = this.messageNodes([...list, ...waiting], { inThread: true });
    const n = list.filter((m) => m.threadReply).length + waiting.length;
    if (n) nodes.splice(1, 0, h('div', { class: 'reply-line' }, h('span', { class: 'muted small' }, `${n} ${n === 1 ? 'reply' : 'replies'}`)));
    this.swap(box, nodes);
    box.scrollTop = toEnd || near ? box.scrollHeight : top;
  }

  // ---------- sending ----------

  /** Shows the message at once, then sends it. files: [{ path, name } | { name, data }] */
  send(s, { text, plain, files = [], quote, thread }) {
    const clientId = `client-${crypto.randomUUID()}`;
    const m = {
      name: `${s.name}/messages/${clientId}`, clientId, createTime: new Date().toISOString(), sender: { name: this.meName, type: 'HUMAN' },
      text: plain, formattedText: text, thread: { name: thread || clientId }, threadReply: !!thread, localFiles: files.map((f) => f.name),
      quotedMessageMetadata: quote ? { name: quote.name, quotedMessageSnapshot: { sender: quote.sender?.name, text: quote.text } } : undefined,
      state: 'sending', job: { s, text, files, quote, thread, accountId: this.accountId },
    };
    this.pending.set(s.name, [...(this.pending.get(s.name) || []), m]);
    this.unreadFrom = null;
    this.deliver(m);
  }

  async deliver(m) {
    const { s, text, files, quote, thread, accountId } = m.job; // the account it was written in, even after a switch
    m.state = 'sending';
    this.drawPending(m, true);
    try {
      m.uploaded ||= [];
      for (let i = m.uploaded.length; i < files.length; i++) {
        const f = files[i];
        const r = await hub.chat.upload({ accountId, space: s.name, file: f.path ? { path: f.path } : { name: f.name, data: f.data } });
        if (!r.ok) throw new Error(r.error);
        m.uploaded.push(r.data);
      }
      const sent = await api('POST', `${CHAT}/${s.name}/messages`, {
        accountId,
        // The same id on every try, so a retry can never post the message twice.
        query: { messageId: m.clientId, requestId: m.clientId.slice(7), messageReplyOption: thread ? 'REPLY_MESSAGE_OR_FAIL' : undefined },
        body: {
          text: text || undefined,
          attachment: m.uploaded.length ? m.uploaded : undefined,
          thread: thread ? { name: thread } : undefined,
          quotedMessageMetadata: quote ? { name: quote.name, lastUpdateTime: quote.lastUpdateTime || quote.createTime } : undefined,
        },
      });
      this.pending.set(s.name, (this.pending.get(s.name) || []).filter((x) => x !== m));
      if (this.open?.name === s.name) {
        if (!this.messages.some((x) => x.name === sent.name)) this.messages.push(sent);
        if (thread && this.thread === thread && this.threadMessages && !this.threadMessages.some((x) => x.name === sent.name)) this.threadMessages.push(sent);
        if (!this.heldUnread) this.markRead(s);
      }
      this.drawPending(m);
    } catch (e) {
      m.state = 'failed';
      m.error = explainError(e, 'Google Chat API');
      this.drawPending(m);
      if (this.open?.name !== s.name) toast(`A message to ${this.spaceTitle(s)} wasn't sent`, { error: true });
    }
  }

  dropPending(m) {
    this.pending.set(m.job.s.name, (this.pending.get(m.job.s.name) || []).filter((x) => x !== m));
    this.drawPending(m);
  }

  drawPending(m, toEnd = false) {
    if (this.open?.name !== m.job.s.name) return;
    this.renderMessages({ toEnd: toEnd && !m.threadReply });
    if (this.thread) this.renderThread(toEnd && m.threadReply);
  }

  // ---------- new chats and people ----------

  async findPeople(q) {
    const r = await api('GET', `${PEOPLE}/people:searchDirectoryPeople`, { query: { query: q, readMask: 'names,emailAddresses,photos', sources: 'DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE', pageSize: 10 } });
    return (r.people || []).map((p) => { const x = this.fromPerson(p); return { user: String(p.resourceName).replace('people/', 'users/'), ...x }; }).filter((p) => p.name && p.user !== this.meName);
  }

  /** A field for choosing coworkers, with the chosen ones as chips. Any email address can be typed too. */
  peopleField(onChange = () => {}) {
    const chosen = [];
    const input = h('input', { type: 'text', placeholder: 'Name or email', 'aria-label': 'Add people by name or email' });
    const chips = h('div', { class: 'people-field' });
    const list = h('div', { class: 'pick-list' });
    let seq = 0;
    let timer;
    const add = (p) => { if (!chosen.some((x) => x.user === p.user)) chosen.push(p); input.value = ''; list.replaceChildren(); draw(); input.focus(); };
    const draw = () => {
      chips.replaceChildren(...chosen.map((p) => h('span', { class: 'person-chip' }, p.name, h('button', { title: `Remove ${p.name}`, onclick: () => { chosen.splice(chosen.indexOf(p), 1); draw(); } }, icon('close')))), input);
      onChange(chosen);
    };
    const row = (p) => h('button', { class: 'pick', onclick: () => add(p) }, avatar(p.name, p.photo, 26), h('span', { class: 'grow' }, p.name, p.email && p.email !== p.name ? h('small', { class: 'muted' }, ` ${p.email}`) : null));
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      const n = ++seq;
      if (!q) { list.replaceChildren(); return; }
      timer = setTimeout(async () => {
        let found = [];
        try { found = await this.findPeople(q); } catch { /* directory search may be off; an email still works */ }
        if (n !== seq) return;
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q) && !found.some((p) => p.email.toLowerCase() === q.toLowerCase())) found.push({ user: `users/${q.toLowerCase()}`, name: q, email: q });
        list.replaceChildren(...(found.length ? found.map(row) : [h('p', { class: 'muted small' }, 'No one found. You can type a full email address.')]));
      }, 250);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); list.querySelector('.pick')?.click(); }
      if (e.key === 'Backspace' && !input.value && chosen.length) { chosen.pop(); draw(); input.focus(); }
    });
    draw();
    return { el: h('div', { class: 'dialog-stack' }, chips, list), chosen };
  }

  newChat() {
    if (!this.full) { toast('Click Allow above the conversation list first', { error: true }); return; }
    const people = this.peopleField();
    const name = h('input', { type: 'text', class: 'chat-input hidden', placeholder: 'Space name', maxlength: 128, 'aria-label': 'Space name' });
    const space = h('input', { type: 'checkbox' });
    space.addEventListener('change', () => { name.classList.toggle('hidden', !space.checked); if (space.checked) name.focus(); });
    chatDialog('New chat', h('div', { class: 'dialog-stack' }, people.el, h('label', { class: 'check-row' }, space, 'Create a named space'), name), [{
      label: 'Start chat', primary: true,
      run: async () => {
        if (space.checked && !name.value.trim()) throw new Error('Give the space a name.');
        if (!space.checked && !people.chosen.length) throw new Error('Choose at least one person.');
        await this.startChat(people.chosen, space.checked ? name.value.trim() : null);
      },
    }]);
  }

  /** One person: the direct message with them. Several: a group chat. With a name: a space. */
  async startChat(people, spaceName = null) {
    let s = null;
    if (!spaceName && people.length === 1) {
      try { s = await api('GET', `${CHAT}/spaces:findDirectMessage`, { query: { name: people[0].user } }); } catch (e) { if (e.status !== 404) throw e; }
    }
    s ||= await api('POST', `${CHAT}/spaces:setup`, {
      body: {
        space: spaceName ? { spaceType: 'SPACE', displayName: spaceName } : { spaceType: people.length === 1 ? 'DIRECT_MESSAGE' : 'GROUP_CHAT' },
        memberships: people.map((p) => ({ member: { name: p.user, type: 'HUMAN' } })),
        requestId: crypto.randomUUID(),
      },
    });
    const known = this.spaces.find((x) => x.name === s.name);
    if (!known) this.spaces.unshift(s);
    await this.resolveNames([s]);
    this.openSpace(known || s);
  }

  addPeople(s) {
    const people = this.peopleField();
    chatDialog(`Add people to ${this.spaceTitle(s)}`, people.el, [{
      label: 'Add', primary: true,
      run: async () => {
        if (!people.chosen.length) throw new Error('Choose at least one person.');
        const r = await mapLimit(people.chosen, 3, (p) => api('POST', `${CHAT}/${s.name}/members`, { body: { member: { name: p.user, type: 'HUMAN' } } }));
        const bad = r.filter((x) => !ok(x)).length;
        this.members.delete(s.name);
        if (this.open === s && this.sideTab === 'members') this.renderMembers(); else this.loadMembers(s).catch(() => {});
        if (bad) throw new Error(`${bad} of ${r.length} couldn't be added. The space's settings may not allow it.`);
        toast(r.length === 1 ? 'Person added' : `${r.length} people added`);
      },
    }]);
  }

  // ---------- keyboard ----------

  shortcut(e) {
    if (App.active !== 'chat' || document.querySelector('.chat-dialog-back, .lightbox')) return;
    const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
    const ctrl = e.ctrlKey && !e.altKey;
    if (ctrl && e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); this.newChat(); return; }
    if (ctrl && !e.shiftKey && this.open && e.key.toLowerCase() === 'j') { e.preventDefault(); [...this.msgList.querySelectorAll('[data-msg]')].pop()?.focus(); return; }
    if (ctrl && !e.shiftKey && this.open && e.key.toLowerCase() === 's') { e.preventDefault(); this.composer.input.focus(); return; }
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (this.goKey) { // h then another letter, as in Google Chat
      this.goKey = false;
      const go = { h: () => this.showHome(), m: () => this.showMentions(), t: () => this.open && this.showSide('threads'), c: () => this.focusSection('DEFAULT_DIRECT_MESSAGES'), r: () => this.focusSection('DEFAULT_SPACES') }[e.key];
      if (go) { e.preventDefault(); go(); }
      return;
    }
    if (e.key === 'h') { this.goKey = true; setTimeout(() => { this.goKey = false; }, 1500); return; }
    if (e.key === 'q') { e.preventDefault(); this.newChat(); }
    if (e.key === '/') { e.preventDefault(); this.filterInput.focus(); }
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && this.spaceList.contains(e.target)) {
      e.preventDefault();
      const all = [...this.spaceList.querySelectorAll(e.shiftKey ? '.space.unread' : '.space, .chat-section-name, .show-all')];
      const at = all.indexOf(e.target);
      (all[at + (e.key === 'ArrowDown' ? 1 : -1)] || all[at])?.focus();
    }
  }

  focusSection(type) {
    const x = this.shownSections.find((y) => y.type === type);
    this.spaceList.querySelector(`[data-key="${CSS.escape(x?.name || '')}"]`)?.focus();
  }
}

/** The box messages are written in: one for the conversation, one for an open thread. */
class ChatComposer {
  constructor(view, space, thread) {
    this.view = view;
    this.space = space;
    this.thread = thread;
    this.files = [];
    this.gif = null; // one from the GIF search, sent as a link after the text
    this.quoted = null;
    const draft = view.drafts.get(this.key);
    this.mentions = draft?.mentions || new Map(); // name as typed -> users/123
    this.input = h('textarea', { rows: 1, value: draft?.text || '', 'aria-label': thread ? 'Reply' : 'Message' });
    this.extras = h('div', { class: 'composer-extras' });
    this.suggest = h('div', { class: 'suggest hidden', role: 'listbox' });
    this.sendBtn = h('button', { class: 'icon-btn send-btn', title: 'Send (Enter)', onclick: () => this.send() }, icon('send'));
    const btn = (ic, title, run) => h('button', { class: 'icon-btn mini', title, 'aria-label': title, onclick: (e) => run(e.currentTarget) }, icon(ic));
    this.formats = h('div', { class: `format-bar${localStorage.getItem('chat-format') === '1' ? '' : ' hidden'}` },
      btn('bold', 'Bold (Ctrl+B)', () => this.wrap('*')), btn('italic', 'Italic (Ctrl+I)', () => this.wrap('_')), btn('strike', 'Strikethrough (Alt+Shift+5)', () => this.wrap('~')),
      btn('code', 'Code (Ctrl+Shift+E)', () => this.wrap('`')), btn('text', 'Code block', () => this.wrap('```\n', '\n```')), btn('list', 'Bulleted list (Ctrl+Shift+8)', () => this.bullets()), btn('link', 'Insert link (Ctrl+K)', () => this.link()));
    this.el = h('div', { class: 'composer' }, this.suggest, this.extras, this.formats, this.input,
      h('div', { class: 'composer-bar' },
        btn('format', 'Formatting', () => { const off = this.formats.classList.toggle('hidden'); localStorage.setItem('chat-format', off ? '0' : '1'); this.input.focus(); }),
        btn('smile', 'Emoji', (el) => emojiPicker(el, (e) => this.insert(e.unicode || `:${e.custom.name}:`), view.customEmoji)),
        btn('gif', 'GIF', (el) => this.pickGif(el)),
        btn('at', 'Mention someone', () => { this.insert('@'); this.complete(); }),
        btn('clip', 'Attach files', () => this.pick()),
        btn('video', 'Add a Meet link', (el) => this.meet(el)),
        h('span', { class: 'grow' }), this.sendBtn));
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.input.addEventListener('input', () => { this.changed(); this.complete(); });
    this.input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== this.input) this.hideSuggest(); }, 150));
    this.input.addEventListener('paste', (e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); this.addFiles(f); } });
    this.el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); this.el.classList.add('dropping'); } });
    this.el.addEventListener('dragleave', () => this.el.classList.remove('dropping'));
    this.el.addEventListener('drop', (e) => { e.preventDefault(); this.el.classList.remove('dropping'); this.addFiles([...e.dataTransfer.files]); });
    this.placeholder();
    this.changed();
  }

  get key() { return this.thread || this.space.name; }

  placeholder() {
    this.input.placeholder = this.thread ? 'Reply' : this.space.spaceHistoryState ? `History is ${this.space.spaceHistoryState === 'HISTORY_OFF' ? 'off' : 'on'}` : `Message ${this.view.spaceTitle(this.space)}`;
  }

  keep() {
    if (this.input.value.trim()) this.view.drafts.set(this.key, { text: this.input.value, mentions: this.mentions });
    else this.view.drafts.delete(this.key);
  }

  changed() {
    this.input.style.height = 'auto';
    if (this.input.scrollHeight) this.input.style.height = `${Math.min(180, this.input.scrollHeight)}px`;
    this.sendBtn.disabled = !this.input.value.trim() && !this.files.length && !this.gif;
  }

  /** @Name becomes <users/123>, which is how Google Chat writes a mention. Longest names first. */
  static encode(text, mentions) {
    let out = text;
    for (const [name, id] of [...mentions].sort((a, b) => b[0].length - a[0].length)) {
      out = out.replace(new RegExp(`(^|[^\\w@])@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'g'), (_m, before) => `${before}<${id}>`);
    }
    return out;
  }

  onKey(e) {
    if (e.isComposing) return;
    if (!this.suggest.classList.contains('hidden')) {
      const all = [...this.suggest.children];
      const at = all.findIndex((x) => x.classList.contains('on'));
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        all[at]?.classList.remove('on');
        const next = all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length];
        next.classList.add('on');
        next.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); all[Math.max(0, at)].click(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.hideSuggest(); return; }
    }
    const k = e.key.toLowerCase();
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey) { e.preventDefault(); this.send(); return; }
    if (e.key === 'ArrowUp' && !this.input.value) {
      const list = this.thread ? this.view.threadMessages || [] : this.view.messages.filter((m) => !m.threadReply || !this.view.threaded);
      const last = [...list].reverse().find((m) => m.sender?.name === this.view.meName && !m.deleteTime);
      if (last) { e.preventDefault(); this.view.edit(last); }
      return;
    }
    if (e.key === 'Escape') {
      if (this.quoted) { this.setQuote(null); return; }
      const box = this.thread ? this.view.threadBox : this.view.msgList;
      [...box.querySelectorAll('[data-msg]')].pop()?.focus();
      return;
    }
    const run = e.ctrlKey && !e.shiftKey ? { b: () => this.wrap('*'), i: () => this.wrap('_'), k: () => this.link() }[k]
      : e.ctrlKey && e.shiftKey ? { e: () => this.wrap('`'), 8: () => this.bullets(), '*': () => this.bullets() }[k]
        : e.altKey && e.shiftKey && e.code === 'Digit5' ? () => this.wrap('~') : null;
    if (run) { e.preventDefault(); e.stopPropagation(); run(); }
  }

  /** Types text at the cursor in a way Ctrl+Z can undo. */
  insert(text) {
    this.input.focus();
    if (!document.execCommand('insertText', false, text)) { this.input.setRangeText(text, this.input.selectionStart, this.input.selectionEnd, 'end'); this.changed(); }
  }

  wrap(a, b = a) {
    const { selectionStart: i, selectionEnd: j, value } = this.input;
    this.insert(a + value.slice(i, j) + b);
    this.input.setSelectionRange(i + a.length, j + a.length);
  }

  bullets() {
    const { value } = this.input;
    const i = value.lastIndexOf('\n', this.input.selectionStart - 1) + 1;
    const j = Math.max(this.input.selectionEnd, i);
    const lines = value.slice(i, j).split('\n');
    const on = lines.every((l) => l.startsWith('* '));
    this.input.setSelectionRange(i, j);
    this.insert(lines.map((l) => (on ? l.slice(2) : `* ${l}`)).join('\n'));
  }

  link() {
    const { selectionStart: i, selectionEnd: j, value } = this.input;
    const text = h('input', { type: 'text', class: 'chat-input', placeholder: 'Text', value: value.slice(i, j), 'aria-label': 'Text' });
    const url = h('input', { type: 'text', class: 'chat-input', placeholder: 'https://', 'aria-label': 'Link' });
    chatDialog('Insert link', h('div', { class: 'dialog-stack' }, text, url), [{
      label: 'Insert', primary: true,
      run: () => {
        const u = url.value.trim();
        const full = /^(https?:|mailto:)/i.test(u) ? u : `https://${u}`;
        if (!URL.canParse(full) || !u) throw new Error('Enter a link.');
        this.input.setSelectionRange(i, j);
        this.insert(`<${full.replace(/[<>|\s]/g, encodeURIComponent)}|${text.value.trim().replace(/[<>|]/g, ' ') || u}>`);
      },
    }]);
  }

  // ---------- @ and : suggestions ----------

  hideSuggest() { this.suggest.classList.add('hidden'); }

  complete() {
    const before = this.input.value.slice(0, this.input.selectionStart);
    const at = before.match(/(?:^|[\s(])@([^@\n]{0,40})$/);
    const colon = before.match(/(?:^|\s):([a-z0-9_+-]{2,})$/i);
    let rows = [];
    if (at) {
      const q = at[1].toLowerCase();
      const members = (this.view.members.get(this.space.name) || []).filter((m) => m.member.name !== this.view.meName)
        .map((m) => ({ id: m.member.name, name: this.view.personName(m.member), photo: this.view.people.get(m.member.name)?.photo, email: this.view.people.get(m.member.name)?.email || '' }));
      if (this.space.spaceType !== 'DIRECT_MESSAGE') members.unshift({ id: 'users/all', name: 'all', email: 'Notify everyone in this conversation' });
      rows = members.filter((p) => p.name.toLowerCase().startsWith(q) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || p.email.toLowerCase().startsWith(q)).slice(0, 8)
        .map((p) => ({ show: [avatar(p.name, p.photo, 24), h('span', {}, p.name), h('small', { class: 'muted' }, p.email)], put: () => { this.mentions.set(p.name, p.id); this.replace(at[1].length + 1, `@${p.name} `); } }));
    }
    if (!rows.length && colon) {
      const q = colon[1].toLowerCase();
      rows = [...ALL_EMOJI, ...this.view.customEmoji].filter((x) => x.name.toLowerCase().includes(q)).sort((a, b) => a.name.indexOf(q) - b.name.indexOf(q)).slice(0, 8)
        .map((x) => ({ show: [x.char || h('img', { class: 'custom-emoji', src: x.url, alt: '' }), h('span', {}, `:${x.name}:`)], put: () => this.replace(colon[1].length + 1, `${x.char || `:${x.name}:`} `) }));
    }
    this.suggest.replaceChildren(...rows.map((r, i) => h('button', { class: i ? '' : 'on', role: 'option', tabindex: -1, onpointerdown: (e) => e.preventDefault(), onclick: r.put }, ...r.show)));
    this.suggest.classList.toggle('hidden', !rows.length);
  }

  replace(back, text) {
    const end = this.input.selectionStart;
    this.input.setSelectionRange(end - back, end);
    this.insert(text);
    this.hideSuggest();
  }

  // ---------- extras ----------

  setQuote(m) {
    this.quoted = m;
    this.drawExtras();
    this.input.focus();
  }

  drawExtras() {
    this.extras.replaceChildren(...[
      this.quoted ? h('div', { class: 'quote' }, h('strong', {}, this.view.personName(this.quoted.sender)), h('span', {}, this.view.snippet(this.quoted)), h('button', { class: 'icon-btn mini', title: 'Remove quote', onclick: () => this.setQuote(null) }, icon('close'))) : null,
      this.gif ? h('span', { class: 'gif-chosen' }, h('img', { src: this.gif.preview, alt: this.gif.title, referrerpolicy: 'no-referrer' }), h('button', { class: 'icon-btn mini', title: 'Remove GIF', onclick: () => { this.gif = null; this.drawExtras(); this.input.focus(); } }, icon('close'))) : null,
      ...this.files.map((f) => h('span', { class: 'chat-file' }, icon('clip'), f.name, h('span', { class: 'muted small' }, fmtSize(f.size)), h('button', { class: 'icon-btn mini', title: `Remove ${f.name}`, onclick: () => { this.files.splice(this.files.indexOf(f), 1); this.drawExtras(); } }, icon('close')))),
    ].filter(Boolean));
    this.changed();
  }

  pickGif(btn) {
    gifPicker(btn, (g) => { this.gif = g; this.drawExtras(); this.input.focus(); }, () => this.pick('gif'));
  }

  async pick(kind) {
    this.files.push(...await hub.mail.pickAttachments(kind));
    this.drawExtras();
    this.input.focus();
  }

  async addFiles(list) {
    for (const f of list) {
      if (f.size > 200 * 1024 * 1024) { toast(`${f.name} is over Google Chat's 200 MB limit`, { error: true }); continue; }
      try { this.files.push({ name: f.name || 'image.png', size: f.size, data: new Uint8Array(await f.arrayBuffer()) }); } catch { toast(`${f.name} can't be attached. Folders aren't supported.`, { error: true }); }
    }
    this.drawExtras();
    this.input.focus();
  }

  async meet(btn) {
    btn.disabled = true;
    try { this.insert(`${/\S$/.test(this.input.value) ? ' ' : ''}${(await api('POST', `${MEET}/spaces`, { body: {} })).meetingUri}`); } catch (e) { toast(explainError(e, 'Google Meet API'), { error: true }); } finally { btn.disabled = false; }
  }

  send() {
    const plain = [this.input.value.trim(), this.gif?.url].filter(Boolean).join('\n');
    if (!plain && !this.files.length) return;
    this.view.send(this.space, { text: ChatComposer.encode(plain, this.mentions), plain, files: this.files, quote: this.quoted, thread: this.thread });
    this.input.value = '';
    this.files = [];
    this.gif = null;
    this.quoted = null;
    this.mentions = new Map();
    this.hideSuggest();
    this.drawExtras();
    this.view.drafts.delete(this.key);
    this.input.focus();
  }
}
