'use strict';
/* Calendar view (Google Calendar API): week grid and agenda, event details, RSVP,
   create/edit/delete events, and reminder notifications for upcoming events. */

const HOUR_PX = 48;
const DAY_MS = 864e5;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfWeek = (d) => addDays(startOfDay(d), -new Date(d).getDay());
const pad2 = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const hhmm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtHour = (h) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });
const fmtMins = (m) => (m >= 60 && m % 60 === 0 ? `${m / 60} hr` : `${m} min`);
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

function eventTimes(e) {
  if (e.start?.date) {
    return { _allDay: true, _start: parseYmd(e.start.date), _end: parseYmd(e.end?.date || e.start.date) };
  }
  return { _allDay: false, _start: new Date(e.start.dateTime), _end: new Date(e.end?.dateTime || e.start.dateTime) };
}
const selfAttendee = (e) => e.attendees?.find((a) => a.self);
const isDeclined = (e) => selfAttendee(e)?.responseStatus === 'declined';
const RSVP_LABEL = { accepted: 'Going', declined: 'Declined', tentative: 'Maybe', needsAction: 'Awaiting reply' };

/** Places overlapping events side by side: sets lane and lanes on each item ({ s, en } in minutes). */
function layoutLanes(items) {
  items.sort((a, b) => a.s - b.s || b.en - a.en);
  let cluster = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = [];
    for (const it of cluster) {
      let i = lanes.findIndex((end) => end <= it.s);
      if (i < 0) { i = lanes.length; lanes.push(0); }
      lanes[i] = it.en;
      it.lane = i;
    }
    cluster.forEach((it) => { it.lanes = lanes.length; });
  };
  for (const it of items) {
    if (cluster.length && it.s >= clusterEnd) { flush(); cluster = []; clusterEnd = -1; }
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, it.en);
  }
  if (cluster.length) flush();
}

class CalendarView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.mode = localStorage.getItem('cal-mode') === 'agenda' ? 'agenda' : 'week';
    this.anchor = startOfDay(new Date());
    this.hidden = new Set(JSON.parse(localStorage.getItem('cal-hidden') || '[]'));
    this.calendars = [];
    this.events = [];
    this.upcoming = [];
    this.reminded = new Set();
    this.reminderEvents = new Map(); // reminder key -> event, for the pop-up's "Open" button
    activeCalendar = this;
    this.loadSeq = 0;
    this.timers = [];
    this.hadFull = ctx.state.access.calendarFull;
    this.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.editorEl) this.closeEditor(); else this.closeDetails();
    });
    this.init();
  }

  get access() { return this.ctx.state.access; }

  stop() { this.timers.forEach(clearInterval); this.timers = []; }

  update() {
    if (!this.hadFull && this.access.calendarFull) { this.hadFull = true; this.init(); }
  }

  activate() {
    this.applyInitialScroll();
    if (this.calendars.length) this.load(true);
  }

  async init() {
    this.stop();
    this.root.replaceChildren();
    if (!this.access.calendar) { this.renderNoAccess(); return; }
    this.build();
    await this.loadCalendars();
    this.load();
    this.refreshUpcoming();
    this.timers.push(setInterval(() => { this.load(true); this.refreshUpcoming(); }, 5 * 60000));
    this.timers.push(setInterval(() => this.checkReminders(), 30000));
  }

  connectButton(label) {
    const btn = h('button', { class: 'btn primary' }, label);
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await hub.auth.connect('calendar');
      if (!r.ok) { btn.disabled = false; if (r.error) toast(r.error, { error: true }); }
    });
    return btn;
  }

  renderNoAccess() {
    this.root.replaceChildren(h('div', { class: 'center-card' },
      icon('calendar', 'big-ic'),
      h('h2', {}, 'Connect Google Calendar'),
      h('p', { class: 'muted' }, 'Approve calendar access in your browser to see and manage your events here.'),
      this.connectButton('Connect Calendar')));
  }

  // ---------- layout ----------

  build() {
    this.banner = h('div');
    this.rangeLabel = h('div', { class: 'cal-range' });
    this.modeBtns = {
      week: h('button', { class: 'seg-btn', onclick: () => this.setMode('week') }, 'Week'),
      agenda: h('button', { class: 'seg-btn', onclick: () => this.setMode('agenda') }, 'Agenda'),
    };
    this.calList = h('div', { class: 'cal-list' });
    this.mini = h('div', { class: 'mini-cal' });
    this.miniMonth = null; // first day of the month the date picker shows
    this.main = h('div', { class: 'cal-main' });
    this.drawer = h('aside', { class: 'cal-drawer hidden' });

    this.root.append(
      h('aside', { class: 'cal-side' },
        h('button', { class: 'btn primary compose-btn', onclick: () => this.openEditor() }, icon('plus'), 'New event'),
        this.mini,
        h('div', { class: 'folder-heading' }, 'My calendars'),
        this.calList),
      h('section', { class: 'cal-body' },
        h('div', { class: 'cal-toolbar' },
          h('button', { class: 'btn', onclick: () => this.go(0) }, 'Today'),
          h('button', { class: 'icon-btn', title: 'Previous', onclick: () => this.go(-1) }, icon('left')),
          h('button', { class: 'icon-btn', title: 'Next', onclick: () => this.go(1) }, icon('right')),
          this.rangeLabel,
          h('div', { class: 'grow' }),
          h('div', { class: 'seg' }, this.modeBtns.week, this.modeBtns.agenda),
          h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => this.load() }, icon('refresh'))),
        this.banner,
        this.main),
      this.drawer);
    this.renderBanner();
    this.renderMini();
  }

  renderBanner() {
    if (this.access.calendarFull) { this.banner.replaceChildren(); return; }
    this.banner.replaceChildren(h('div', { class: 'cal-banner' },
      icon('calendar'),
      h('span', {}, 'Showing your main calendar, read-only. Allow more access to see all your calendars and create, edit or reply to events.'),
      this.connectButton('Allow')));
  }

  setMode(mode) {
    this.mode = mode;
    localStorage.setItem('cal-mode', mode);
    this.load();
  }

  go(dir) {
    if (dir === 0) this.anchor = startOfDay(new Date());
    else this.anchor = addDays(this.anchor, dir * (this.mode === 'week' ? 7 : 30));
    this.load();
  }

  range() {
    if (this.mode === 'week') { const start = startOfWeek(this.anchor); return { start, end: addDays(start, 7) }; }
    return { start: this.anchor, end: addDays(this.anchor, 30) };
  }

  renderRangeLabel() {
    const { start, end } = this.range();
    const last = addDays(end, -1);
    const sameMonth = start.getMonth() === last.getMonth();
    const a = start.toLocaleDateString([], { month: sameMonth ? 'long' : 'short', day: 'numeric' });
    const b = last.toLocaleDateString([], sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' });
    this.rangeLabel.textContent = `${a} – ${b}, ${last.getFullYear()}`;
    for (const [m, btn] of Object.entries(this.modeBtns)) btn.classList.toggle('active', m === this.mode);
    this.renderMini(true);
  }

  // ---------- date picker (small month calendar in the sidebar) ----------

  /** follow: jump the picker to the month being shown in the main view. */
  renderMini(follow = false) {
    if (!this.mini) return;
    if (follow || !this.miniMonth) this.miniMonth = new Date(this.anchor.getFullYear(), this.anchor.getMonth(), 1);
    const month = this.miniMonth;
    const today = ymd(new Date());
    const selected = ymd(this.anchor);
    const { start: rs, end: re } = this.range();
    const first = startOfWeek(month);
    const weekdays = Array.from({ length: 7 }, (_, i) => addDays(first, i)
      .toLocaleDateString([], { weekday: 'narrow' }));
    const step = (n) => { this.miniMonth = new Date(month.getFullYear(), month.getMonth() + n, 1); this.renderMini(); };
    const cells = Array.from({ length: 42 }, (_, i) => {
      const d = addDays(first, i);
      const key = ymd(d);
      const cls = ['mini-day'];
      if (d.getMonth() !== month.getMonth()) cls.push('other');
      if (key === today) cls.push('today');
      else if (key === selected) cls.push('selected');
      if (this.mode === 'week' && d >= rs && d < re) cls.push('in-range');
      return h('button', {
        class: cls.join(' '),
        title: d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }),
        'aria-current': key === today ? 'date' : null,
        onclick: () => { this.anchor = startOfDay(d); this.load(); },
      }, String(d.getDate()));
    });
    this.mini.replaceChildren(
      h('div', { class: 'mini-head' },
        h('div', { class: 'mini-title' }, month.toLocaleDateString([], { month: 'long', year: 'numeric' })),
        h('button', { class: 'icon-btn mini-nav', title: 'Previous month', onclick: () => step(-1) }, icon('left')),
        h('button', { class: 'icon-btn mini-nav', title: 'Next month', onclick: () => step(1) }, icon('right'))),
      h('div', { class: 'mini-grid' },
        ...weekdays.map((w) => h('div', { class: 'mini-dow' }, w)),
        ...cells));
  }

  // ---------- data ----------

  primaryFallback() {
    return {
      id: 'primary', summary: this.ctx.state.profile.email, backgroundColor: '#3b6ef5', primary: true,
      accessRole: this.access.calendarFull ? 'owner' : 'reader', defaultReminders: [{ method: 'popup', minutes: 10 }],
    };
  }

  async loadCalendars() {
    this.calendars = [this.primaryFallback()];
    if (this.access.calendarFull) {
      try {
        const r = await api('GET', `${CAL}/users/me/calendarList`, { query: { maxResults: 250 } });
        const items = (r.items || []).filter((c) => !c.deleted && !c.hidden);
        if (items.length) {
          this.calendars = items.sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0)
            || (a.summaryOverride || a.summary).localeCompare(b.summaryOverride || b.summary));
        }
      } catch { /* fall back to the primary calendar */ }
    }
    this.renderCalList();
  }

  calName(c) { return c.primary ? (c.summaryOverride || 'My calendar') : (c.summaryOverride || c.summary); }

  renderCalList() {
    this.calList.replaceChildren(...this.calendars.map((c) => {
      const box = h('input', { type: 'checkbox', style: `accent-color:${c.backgroundColor}` });
      box.checked = !this.hidden.has(c.id);
      box.addEventListener('change', () => {
        if (box.checked) this.hidden.delete(c.id); else this.hidden.add(c.id);
        localStorage.setItem('cal-hidden', JSON.stringify([...this.hidden]));
        this.load(true);
        this.refreshUpcoming();
      });
      return h('label', { class: 'cal-item', title: c.summary }, box, h('span', {}, this.calName(c)));
    }));
  }

  visibleCalendars() { return this.calendars.filter((c) => !this.hidden.has(c.id)); }

  async fetchEvents(cal, start, end) {
    const items = [];
    let pageToken;
    do {
      const r = await api('GET', `${CAL}/calendars/${encodeURIComponent(cal.id)}/events`, {
        query: { timeMin: start.toISOString(), timeMax: end.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 250, pageToken },
      });
      items.push(...(r.items || []));
      pageToken = r.nextPageToken;
    } while (pageToken && items.length < 1000);
    return items.filter((e) => e.status !== 'cancelled').map((e) => Object.assign(e, { _cal: cal }, eventTimes(e)));
  }

  async load(quiet = false) {
    const seq = ++this.loadSeq;
    const { start, end } = this.range();
    this.renderRangeLabel();
    if (!quiet) this.main.replaceChildren(spinner());
    const cals = this.visibleCalendars();
    const results = await mapLimit(cals, 4, (c) => this.fetchEvents(c, start, end));
    if (seq !== this.loadSeq) return;
    const failed = results.find((r) => !ok(r));
    this.events = results.filter(ok).flat();
    if (failed && !this.events.length) {
      this.main.replaceChildren(errorState(explainError(failed.__error, 'Google Calendar API'), () => this.load()));
      return;
    }
    if (this.mode === 'week') this.renderWeek(); else this.renderAgenda();
  }

  color(e) { return e._cal?.backgroundColor || '#3b6ef5'; }

  // ---------- week ----------

  // A hidden view can't be scrolled, so the first scroll to 7 AM waits until Calendar is shown.
  applyInitialScroll() {
    const body = this.main?.querySelector('.wk-body');
    if (!body || !body.clientHeight) return;
    // Keep header columns lined up with the grid, which loses width to its scrollbar.
    const sbw = `${body.offsetWidth - body.clientWidth}px`;
    this.main.querySelectorAll('.wk-head, .wk-allday').forEach((row) => { row.style.paddingRight = sbw; });
    if (this.didScroll) return;
    body.scrollTop = Math.max(0, 7 * HOUR_PX - 8);
    this.didScroll = true;
  }

  renderWeek() {
    const prevScroll = this.didScroll ? this.main.querySelector('.wk-body')?.scrollTop : undefined;
    const days = Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(this.anchor), i));
    const today = startOfDay(new Date()).getTime();

    const head = h('div', { class: 'wk-row wk-head' }, h('div', { class: 'wk-gutter' }),
      ...days.map((d) => h('div', { class: `wk-day-head${d.getTime() === today ? ' today' : ''}` },
        h('span', { class: 'wk-dow' }, d.toLocaleDateString([], { weekday: 'short' })),
        h('span', { class: 'wk-date' }, d.getDate()))));

    const allDay = h('div', { class: 'wk-row wk-allday' }, h('div', { class: 'wk-gutter muted small' }, 'all-day'),
      ...days.map((d) => h('div', { class: 'wk-allday-cell' },
        ...this.events.filter((e) => e._allDay && e._start <= d && e._end > d).map((e) => this.chip(e)))));

    const hours = h('div', { class: 'wk-hours' },
      ...Array.from({ length: 24 }, (_, i) => h('div', { class: 'wk-hour-label' }, i ? fmtHour(i) : '')));
    const body = h('div', { class: 'wk-body' },
      h('div', { class: 'wk-grid' }, hours, ...days.map((d) => this.dayColumn(d, d.getTime() === today))));

    this.main.replaceChildren(h('div', { class: 'wk' }, head, allDay, body));
    if (prevScroll !== undefined) body.scrollTop = prevScroll;
    this.applyInitialScroll();
  }

  chip(e) {
    return h('div', {
      class: `cal-chip${isDeclined(e) ? ' declined' : ''}`,
      style: `--c:${this.color(e)}`,
      title: e.summary || '(No title)',
      onclick: () => this.showDetails(e),
    }, e.summary || '(No title)');
  }

  dayColumn(day, isToday) {
    const dayStart = day.getTime();
    const dayEnd = addDays(day, 1).getTime();
    const items = this.events
      .filter((e) => !e._allDay && e._start.getTime() < dayEnd && e._end.getTime() > dayStart)
      .map((e) => ({
        e,
        s: (Math.max(e._start.getTime(), dayStart) - dayStart) / 60000,
        en: (Math.min(e._end.getTime(), dayEnd) - dayStart) / 60000,
      }));
    items.forEach((it) => { if (it.en - it.s < 20) it.en = it.s + 20; });
    layoutLanes(items);

    const col = h('div', { class: `wk-col${isToday ? ' today' : ''}`, title: '' });
    col.addEventListener('click', (ev) => {
      if (ev.target !== col) return;
      const mins = Math.floor((ev.offsetY / HOUR_PX) * 2) * 30;
      this.openEditor({ start: new Date(dayStart + mins * 60000) });
    });
    for (const it of items) {
      const e = it.e;
      const height = Math.max(18, ((it.en - it.s) / 60) * HOUR_PX - 2);
      col.append(h('div', {
        class: `wk-event${isDeclined(e) ? ' declined' : ''}`,
        style: `top:${(it.s / 60) * HOUR_PX}px;height:${height}px;left:calc(${(it.lane / it.lanes) * 100}% + 2px);width:calc(${100 / it.lanes}% - 4px);--c:${this.color(e)}`,
        title: `${e.summary || '(No title)'}\n${fmtTime(e._start)} – ${fmtTime(e._end)}`,
        onclick: () => this.showDetails(e),
      },
      h('div', { class: 'ev-title' }, e.summary || '(No title)'),
      height > 30 ? h('div', { class: 'ev-time' }, `${fmtTime(e._start)} – ${fmtTime(e._end)}`) : null));
    }
    if (isToday) {
      const mins = (Date.now() - dayStart) / 60000;
      col.append(h('div', { class: 'now-line', style: `top:${(mins / 60) * HOUR_PX}px` }));
    }
    return col;
  }

  // ---------- agenda ----------

  renderAgenda() {
    const { start, end } = this.range();
    const nodes = [];
    for (let d = start; d < end; d = addDays(d, 1)) {
      const dayStart = d.getTime();
      const dayEnd = addDays(d, 1).getTime();
      const todays = this.events.filter((e) => (e._allDay
        ? e._start <= d && e._end > d
        : e._start.getTime() < dayEnd && e._end.getTime() > dayStart));
      if (!todays.length) continue;
      todays.sort((a, b) => (b._allDay - a._allDay) || a._start - b._start);
      nodes.push(h('div', { class: 'day-label' }, fmtDay(d)));
      for (const e of todays) {
        const link = meetLinkOf(e);
        nodes.push(h('div', { class: `agenda-row${isDeclined(e) ? ' declined' : ''}`, onclick: () => this.showDetails(e) },
          h('div', { class: 'agenda-time' }, e._allDay ? 'All day' : `${fmtTime(e._start)} – ${fmtTime(e._end)}`),
          h('span', { class: 'cal-dot', style: `background:${this.color(e)}` }),
          h('div', { class: 'agenda-main' },
            h('div', { class: 'agenda-title' }, e.summary || '(No title)'),
            e.location ? h('div', { class: 'muted small' }, e.location) : null),
          link ? h('button', { class: 'btn', onclick: (ev) => { ev.stopPropagation(); this.joinMeet(link); } }, icon('video'), 'Join') : null));
      }
    }
    this.main.replaceChildren(nodes.length
      ? h('div', { class: 'agenda' }, ...nodes)
      : emptyState('calendar', 'No events in the next 30 days'));
  }

  // ---------- details ----------

  canEdit(e) {
    return this.access.calendarFull && ['owner', 'writer'].includes(e._cal?.accessRole)
      && (e.organizer?.self || e.guestsCanModify || !e.organizer);
  }

  closeDetails() {
    this.drawer.classList.add('hidden');
    this.openEvent = null;
  }

  showDetails(e) {
    this.openEvent = e;
    const link = meetLinkOf(e);
    const me = selfAttendee(e);
    const when = e._allDay
      ? (() => {
        const last = addDays(e._end, -1);
        return last > e._start ? `${fmtDay(e._start)} – ${fmtDay(last)}` : `${fmtDay(e._start)} · All day`;
      })()
      : `${e._start.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} · ${fmtTime(e._start)} – ${fmtTime(e._end)}`;
    const desc = e.description ? htmlToText(e.description.includes('<') ? e.description : e.description.replace(/\n/g, '<br>')) : '';
    const row = (ic, ...content) => h('div', { class: 'det-row' }, icon(ic), h('div', { class: 'det-content' }, ...content));

    const rsvp = me && this.access.calendarFull
      ? h('div', { class: 'rsvp' }, h('span', { class: 'muted' }, 'Going?'),
        ...[['accepted', 'Yes'], ['declined', 'No'], ['tentative', 'Maybe']].map(([status, label]) =>
          h('button', { class: `btn${me.responseStatus === status ? ' primary' : ''}`, onclick: () => this.rsvp(e, status) }, label)))
      : null;

    const guests = (e.attendees || []).filter((a) => !a.resource);
    this.drawer.replaceChildren(...[
      h('div', { class: 'det-tools' },
        this.canEdit(e) ? h('button', { class: 'icon-btn', title: 'Edit', onclick: () => this.openEditor({ event: e }) }, icon('pen')) : null,
        this.canEdit(e) ? h('button', { class: 'icon-btn', title: 'Delete', onclick: () => this.deleteEvent(e) }, icon('trash')) : null,
        e.htmlLink ? h('button', { class: 'icon-btn', title: 'Open in Google Calendar', onclick: () => hub.openExternal(e.htmlLink) }, icon('external')) : null,
        h('div', { class: 'grow' }),
        h('button', { class: 'icon-btn', title: 'Close', onclick: () => this.closeDetails() }, icon('close'))),
      h('div', { class: 'det-head' },
        h('span', { class: 'cal-dot big', style: `background:${this.color(e)}` }),
        h('div', {},
          h('h2', { class: 'det-title' }, e.summary || '(No title)'),
          h('div', { class: 'muted' }, when))),
      link ? h('button', { class: 'btn primary det-join', onclick: () => this.joinMeet(link) }, icon('video'), 'Join with Google Meet') : null,
      e.location ? row('pin', linkify(e.location)) : null,
      guests.length ? row('people',
        h('div', {}, `${guests.length} guest${guests.length === 1 ? '' : 's'}`),
        ...guests.map((a) => h('div', { class: 'guest' },
          h('span', {}, a.displayName || a.email, a.organizer ? h('span', { class: 'muted small' }, ' · organizer') : null, a.self ? h('span', { class: 'muted small' }, ' · you') : null),
          h('span', { class: `rsvp-tag ${a.responseStatus}` }, RSVP_LABEL[a.responseStatus] || '')))) : null,
      desc ? row('text', h('div', { class: 'det-desc' }, linkify(desc))) : null,
      row('calendar', h('span', {}, this.calName(e._cal))),
      rsvp].filter(Boolean));
    this.drawer.classList.remove('hidden');
  }

  joinMeet(link) {
    const u = new URL(link);
    u.searchParams.set('authuser', this.ctx.state.profile.email);
    hub.openExternal(u.toString());
    toast('Opening the meeting in your browser…');
  }

  eventUrl(e) { return `${CAL}/calendars/${encodeURIComponent(e._cal.id)}/events/${encodeURIComponent(e.id)}`; }

  async rsvp(e, status) {
    try {
      const attendees = e.attendees.map((a) => (a.self ? { ...a, responseStatus: status } : a));
      const updated = await api('PATCH', this.eventUrl(e), { query: { sendUpdates: 'all' }, body: { attendees } });
      const fresh = Object.assign(updated, { _cal: e._cal }, eventTimes(updated));
      this.replaceEvent(e, fresh);
      this.showDetails(fresh);
      toast(`Replied “${RSVP_LABEL[status]}”`);
    } catch (err) {
      toast(explainError(err, 'Google Calendar API'), { error: true });
    }
  }

  replaceEvent(oldE, newE) {
    const i = this.events.indexOf(oldE);
    if (i >= 0) this.events[i] = newE;
    if (this.mode === 'week') this.renderWeek(); else this.renderAgenda();
  }

  async deleteEvent(e) {
    const others = (e.attendees || []).some((a) => !a.self && !a.resource);
    const msg = `Delete “${e.summary || '(No title)'}”?`
      + (e.recurringEventId ? '\nOnly this occurrence will be deleted.' : '')
      + (others ? '\nGuests will be notified.' : '');
    if (!confirm(msg)) return;
    try {
      await api('DELETE', this.eventUrl(e), { query: { sendUpdates: others ? 'all' : 'none' } });
      this.events = this.events.filter((x) => x !== e);
      this.closeDetails();
      if (this.mode === 'week') this.renderWeek(); else this.renderAgenda();
      this.refreshUpcoming();
      toast('Event deleted');
    } catch (err) {
      toast(explainError(err, 'Google Calendar API'), { error: true });
    }
  }

  // ---------- create / edit ----------

  closeEditor() {
    this.editorEl?.remove();
    this.editorEl = null;
  }

  openEditor({ start, event } = {}) {
    if (!this.access.calendarFull) {
      toast('Allow calendar editing first (banner at the top of Calendar).', { error: true });
      return;
    }
    this.closeEditor();
    const editing = !!event;
    let s;
    let en;
    if (editing) {
      s = event._start;
      en = event._allDay ? addDays(event._end, -1) : event._end;
    } else {
      s = start || new Date(Math.ceil(Date.now() / (30 * 60000)) * 30 * 60000);
      en = new Date(s.getTime() + 60 * 60000);
    }

    const title = h('input', { class: 'ed-title', placeholder: 'Add title', value: event?.summary || '' });
    const allDay = h('input', { type: 'checkbox' });
    allDay.checked = !!event?._allDay;
    const sd = h('input', { type: 'date', value: ymd(s) });
    const st = h('input', { type: 'time', value: hhmm(s), step: 300 });
    const ed = h('input', { type: 'date', value: ymd(en) });
    const et = h('input', { type: 'time', value: hhmm(en), step: 300 });
    const writable = this.calendars.filter((c) => ['owner', 'writer'].includes(c.accessRole));
    const calSel = h('select', {}, ...writable.map((c) => h('option', { value: c.id }, this.calName(c))));
    const hasMeet = !!(event && meetLinkOf(event));
    const meet = h('input', { type: 'checkbox' });
    meet.checked = hasMeet || (!editing && this.ctx.state.accountType === 'workspace');
    meet.disabled = hasMeet;
    const guestEmails = (event?.attendees || []).filter((a) => !a.self && !a.resource).map((a) => a.email);
    const guests = h('input', { placeholder: 'Add guests (emails, comma-separated)', value: guestEmails.join(', ') });
    const location = h('input', { placeholder: 'Add location', value: event?.location || '' });
    const desc = h('textarea', { placeholder: 'Add description', rows: 4, value: event?.description ? htmlToText(event.description) : '' });

    // Keep the end after the start when the start moves.
    let lengthMs = en - s;
    const readStart = () => new Date(`${sd.value}T${allDay.checked ? '00:00' : st.value}`);
    const readEnd = () => new Date(`${ed.value}T${allDay.checked ? '00:00' : et.value}`);
    const onStartChange = () => {
      const ns = readStart();
      if (Number.isNaN(ns.getTime())) return;
      const ne = new Date(ns.getTime() + lengthMs);
      ed.value = ymd(ne);
      et.value = hhmm(ne);
    };
    const onEndChange = () => { const d = readEnd() - readStart(); if (d >= 0) lengthMs = d; };
    sd.addEventListener('change', onStartChange);
    st.addEventListener('change', onStartChange);
    ed.addEventListener('change', onEndChange);
    et.addEventListener('change', onEndChange);
    const syncAllDay = () => { st.classList.toggle('hidden', allDay.checked); et.classList.toggle('hidden', allDay.checked); };
    allDay.addEventListener('change', syncAllDay);
    syncAllDay();

    const save = h('button', { class: 'btn primary' }, 'Save');
    save.addEventListener('click', async () => {
      const startD = readStart();
      const endD = readEnd();
      if (Number.isNaN(startD.getTime()) || Number.isNaN(endD.getTime())) { toast('Check the dates and times', { error: true }); return; }
      if (allDay.checked ? endD < startD : endD <= startD) { toast('The event must end after it starts', { error: true }); return; }

      const body = { summary: title.value.trim() || '(No title)', location: location.value.trim(), description: desc.value };
      // When editing, explicitly clear the other kind of time (all-day <-> timed) with null.
      const clear = (k) => (editing ? { [k]: null } : {});
      if (allDay.checked) {
        body.start = { date: sd.value, ...clear('dateTime') };
        body.end = { date: ymd(addDays(parseYmd(ed.value), 1)), ...clear('dateTime') };
      } else {
        body.start = { dateTime: startD.toISOString(), timeZone: TZ, ...clear('date') };
        body.end = { dateTime: endD.toISOString(), timeZone: TZ, ...clear('date') };
      }
      const emails = splitAddresses(guests.value).map((a) => parseAddress(a).email.trim()).filter(Boolean);
      const bad = emails.find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
      if (bad) { toast(`“${bad}” isn't a valid email address`, { error: true }); return; }
      const existing = new Map((event?.attendees || []).map((a) => [a.email.toLowerCase(), a]));
      const keep = (event?.attendees || []).filter((a) => a.self || a.resource);
      body.attendees = [...keep, ...emails.filter((x) => !keep.some((k) => k.email.toLowerCase() === x.toLowerCase()))
        .map((x) => existing.get(x.toLowerCase()) || { email: x })];
      if (meet.checked && !hasMeet) {
        body.conferenceData = { createRequest: { requestId: uuid(), conferenceSolutionKey: { type: 'hangoutsMeet' } } };
      }
      const notifyGuests = body.attendees.some((a) => !a.self && !a.resource);
      const query = { conferenceDataVersion: 1, sendUpdates: notifyGuests ? 'all' : 'none' };

      save.disabled = true;
      try {
        const cal = editing ? event._cal : (writable.find((c) => c.id === calSel.value) || writable[0]);
        const saved = editing
          ? await api('PATCH', this.eventUrl(event), { query, body })
          : await api('POST', `${CAL}/calendars/${encodeURIComponent(cal.id)}/events`, { query, body });
        this.closeEditor();
        toast(editing ? 'Event updated' : 'Event created');
        await this.load(true);
        this.refreshUpcoming();
        const fresh = this.events.find((x) => x.id === saved.id && x._cal.id === cal.id);
        if (fresh) this.showDetails(fresh); else this.closeDetails();
      } catch (err) {
        save.disabled = false;
        toast(explainError(err, 'Google Calendar API'), { error: true });
      }
    });

    const field = (ic, ...content) => h('div', { class: 'ed-row' }, icon(ic), h('div', { class: 'ed-content' }, ...content));
    this.editorEl = h('div', { class: 'modal-backdrop', onclick: (ev) => { if (ev.target === this.editorEl) this.closeEditor(); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-label': editing ? 'Edit event' : 'New event' },
        h('div', { class: 'modal-head' }, h('span', {}, editing ? 'Edit event' : 'New event'),
          h('button', { class: 'icon-btn', title: 'Close', onclick: () => this.closeEditor() }, icon('close'))),
        title,
        field('clock',
          h('div', { class: 'ed-when' }, sd, st, h('span', { class: 'muted' }, 'to'), ed, et),
          h('label', { class: 'toggle-row' }, allDay, h('span', {}, 'All day'))),
        editing ? null : field('calendar', calSel),
        field('video', h('label', { class: 'toggle-row' }, meet, h('span', {}, hasMeet ? 'Has a Google Meet link' : 'Add Google Meet video call'))),
        field('people', guests),
        field('pin', location),
        field('text', desc),
        h('div', { class: 'modal-foot' }, h('button', { class: 'btn', onclick: () => this.closeEditor() }, 'Cancel'), save)));
    this.editorEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') { ev.stopPropagation(); this.closeEditor(); }
      if (ev.key === 'Enter' && ev.ctrlKey) save.click();
    });
    this.root.append(this.editorEl);
    title.focus();
  }

  // ---------- reminders ----------

  async refreshUpcoming() {
    if (!this.access.calendar || !this.calendars.length) return;
    const now = new Date();
    const end = new Date(now.getTime() + DAY_MS);
    const results = await mapLimit(this.visibleCalendars(), 4, (c) => this.fetchEvents(c, now, end));
    this.upcoming = results.filter(ok).flat().filter((e) => !e._allDay && !isDeclined(e));
  }

  reminderMinutes(e) {
    const popup = (list) => (list || []).filter((r) => r.method === 'popup').map((r) => r.minutes);
    if (e.reminders && e.reminders.useDefault === false) return popup(e.reminders.overrides);
    const defaults = popup(e._cal?.defaultReminders);
    return defaults.length ? defaults : [10];
  }

  checkReminders() {
    const now = Date.now();
    for (const e of this.upcoming) {
      for (const mins of this.reminderMinutes(e)) {
        const fireAt = e._start.getTime() - mins * 60000;
        const key = `${e._cal.id}|${e.id}|${mins}|${e._start.getTime()}`;
        if (this.reminded.has(key) || now < fireAt || now - fireAt > 90000) continue;
        this.reminded.add(key);
        const prefs = NotifyPrefs.get();
        if (!prefs.calendar) continue;
        this.reminderEvents.set(key, e);
        hub.showReminder({
          key,
          title: e.summary || '(No title)',
          start: e._start.toISOString(),
          end: e._end.toISOString(),
          location: e.location || '',
          calendar: this.calName(e._cal),
          color: this.color(e),
          meetLink: meetLinkOf(e) || '',
          silent: !prefs.sound,
        });
      }
    }
  }

  // "Open" in the reminder pop-up.
  openReminder(key) {
    this.ctx.show('calendar');
    const e = this.reminderEvents.get(key);
    if (e) this.showDetails(e);
  }
}

// The pop-up's "Open" button arrives here; route it to the current Calendar view.
let activeCalendar = null;
hub.onReminderOpen((key) => activeCalendar?.openReminder(key));

/** Shows sample reminders: a meeting (with Join) and a personal event, so the user can see both kinds. */
async function previewReminder() {
  const at = (mins) => { const d = new Date(Date.now() + mins * 60000); d.setSeconds(0, 0); return d; };
  const silent = !NotifyPrefs.get().sound;
  const id = Date.now();
  const meeting = at(5);
  const personal = at(10);
  await hub.showReminder({
    key: `preview|meeting|${id}`,
    title: 'Example: Team meeting',
    start: meeting.toISOString(),
    end: new Date(meeting.getTime() + 30 * 60000).toISOString(),
    location: '',
    calendar: 'Preview',
    color: '#16a765',
    meetLink: 'https://meet.google.com/', // Join opens Google Meet's home page for the preview
    silent: true,
  });
  return hub.showReminder({
    key: `preview|personal|${id}`,
    title: 'Example: Dentist appointment',
    start: personal.toISOString(),
    end: new Date(personal.getTime() + 60 * 60000).toISOString(),
    location: '12 Main St',
    calendar: 'Preview',
    color: '#3b6ef5',
    meetLink: '',
    silent, // one chime for the pair
  });
}
