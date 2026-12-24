'use strict';
/* Meet view: create meetings (Meet API), and list one day's meetings (Calendar API) under a strip of 7 days.
   The call itself opens in the browser — Google offers no API to join a Meet call from another app. */

const meetLinkOf = (e) => e.hangoutLink
  || e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri
  || null;

// For meetings that run past midnight: "Dec 23, 11:00 PM".
const fmtShortDay = (d) => d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const STRIP_DAYS = 7;
const STRIP_BEFORE = 3; // days shown before the middle one, which is today to begin with

class MeetView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.events = [];
    this.loadSeq = 0;
    this.today = startOfDay(new Date());
    this.middle = this.today;   // the day in the middle of the strip
    this.selected = this.today; // the day whose meetings are listed
    this.render();
    this.loadEvents();
    // Reminders for all events (Meet calls included) come from the Calendar view.
    this.timers = [setInterval(() => this.loadEvents(true), 120000)];
  }

  stop() { this.timers.forEach(clearInterval); }

  activate() { this.loadEvents(true); }

  get firstDay() { return addDays(this.middle, -STRIP_BEFORE); }

  /** Adds authuser so the browser opens the call with this same Google account. */
  withAccount(url) {
    const u = new URL(url);
    u.searchParams.set('authuser', this.ctx.state.profile.email);
    return u.toString();
  }

  join(url) {
    hub.openExternal(this.withAccount(url));
    toast('Opening the meeting in your browser…');
  }

  render() {
    this.codeInput = h('input', { placeholder: 'Enter a code or link', 'aria-label': 'Meeting code or link' });
    this.newBtn = h('button', { class: 'btn primary', onclick: () => this.newMeeting() }, icon('plus'), 'New meeting');
    this.created = h('div');
    this.list = h('div', { class: 'meet-list' }, spinner());
    this.range = h('h2', { 'aria-live': 'polite' });
    this.todayBtn = h('button', { class: 'btn', onclick: () => this.goTo(this.today, true) }, 'Today');
    this.strip = h('div', { class: 'day-strip', role: 'group', 'aria-label': 'Choose a day' });
    this.strip.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault();
      this.goTo(addDays(this.selected, step));
      this.strip.querySelector('.selected')?.focus();
    });
    this.dayTitle = h('h3', { class: 'meet-day-title' });

    this.root.replaceChildren(h('div', { class: 'meet' },
      h('div', { class: 'meet-hero' },
        h('h1', {}, 'Meetings'),
        h('p', { class: 'muted' }, 'Start or join a video call. Calls open in your web browser, signed in as ',
          h('b', {}, this.ctx.state.profile.email), '.'),
        h('div', { class: 'meet-actions' },
          this.newBtn,
          h('form', { class: 'join-form', onsubmit: (e) => { e.preventDefault(); this.joinTyped(); } },
            icon('link'), this.codeInput, h('button', { class: 'btn' }, 'Join'))),
        this.created),
      h('div', { class: 'section-head' },
        this.range,
        this.todayBtn,
        h('button', { class: 'icon-btn', title: 'Previous 7 days', 'aria-label': 'Previous 7 days', onclick: () => this.page(-1) }, icon('left')),
        h('button', { class: 'icon-btn', title: 'Next 7 days', 'aria-label': 'Next 7 days', onclick: () => this.page(1) }, icon('right')),
        h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => this.loadEvents() }, icon('refresh'))),
      this.strip,
      this.dayTitle,
      this.list));
    this.renderStrip();
  }

  // ---------- moving between days ----------

  /** Lists one day. The strip only moves when that day isn't on it, or to put today back in the middle. */
  goTo(day, recenter = false) {
    this.selected = startOfDay(day);
    const before = this.middle;
    const last = addDays(this.firstDay, STRIP_DAYS - 1);
    if (recenter) this.middle = this.selected;
    else if (this.selected < this.firstDay) this.middle = addDays(this.middle, -STRIP_DAYS);
    else if (this.selected > last) this.middle = addDays(this.middle, STRIP_DAYS);
    this.show(!sameDay(before, this.middle));
  }

  /** Back or forward a whole strip, keeping the same position on it. */
  page(dir) {
    this.middle = addDays(this.middle, dir * STRIP_DAYS);
    this.selected = addDays(this.selected, dir * STRIP_DAYS);
    this.show(true);
  }

  show(newDays) {
    if (newDays) { this.events = []; this.loaded = false; }
    this.renderStrip();
    if (newDays || !this.loaded) this.loadEvents();
    else this.renderEvents();
  }

  /** After midnight, move along with today if that's what was being shown. */
  checkToday() {
    const now = startOfDay(new Date());
    if (sameDay(now, this.today)) return;
    const following = sameDay(this.selected, this.today) && sameDay(this.middle, this.today);
    this.today = now;
    if (following) { this.selected = now; this.middle = now; }
    this.renderStrip();
  }

  eventsOn(day) {
    const next = addDays(day, 1);
    return this.events.filter((e) => {
      const { _start, _end } = eventTimes(e);
      return _start < next && (_end > day || _start >= day);
    });
  }

  renderStrip() {
    const hadFocus = this.strip.contains(document.activeElement);
    const days = Array.from({ length: STRIP_DAYS }, (_, i) => addDays(this.firstDay, i));
    this.range.textContent = new Intl.DateTimeFormat([], { month: 'long', day: 'numeric', year: 'numeric' })
      .formatRange(days[0], days[STRIP_DAYS - 1]);
    this.todayBtn.disabled = sameDay(this.selected, this.today) && sameDay(this.middle, this.today);
    this.strip.replaceChildren(...days.map((d) => {
      const n = this.eventsOn(d).length;
      const on = sameDay(d, this.selected);
      const isToday = sameDay(d, this.today);
      const full = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
      return h('button', {
        class: `strip-day${on ? ' selected' : ''}${isToday ? ' today' : ''}${d < this.today ? ' past' : ''}`,
        'aria-pressed': String(on),
        'aria-label': `${full}${isToday ? ', today' : ''}${this.loaded ? `, ${n} ${n === 1 ? 'meeting' : 'meetings'}` : ''}`,
        onclick: () => this.goTo(d),
      },
      h('span', { class: 'strip-dow' }, isToday ? 'Today' : d.toLocaleDateString([], { weekday: 'short' })),
      h('span', { class: 'strip-num' }, d.getDate()),
      h('span', { class: 'strip-count' }, n || ''));
    }));
    if (hadFocus) this.strip.querySelector('.selected')?.focus();
    this.dayTitle.textContent = (sameDay(this.selected, this.today) ? 'Today, ' : '')
      + this.selected.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  }

  async newMeeting() {
    this.newBtn.disabled = true;
    try {
      const space = await api('POST', `${MEET}/spaces`, { body: {} });
      this.showCreated(space.meetingUri);
    } catch {
      // Meet API unavailable: let Google create the meeting in the browser instead.
      this.join('https://meet.google.com/new');
    } finally {
      this.newBtn.disabled = false;
    }
  }

  showCreated(uri) {
    this.created.replaceChildren(h('div', { class: 'created-card' },
      h('div', {}, h('div', { class: 'created-title' }, 'Your meeting is ready'),
        h('div', { class: 'created-link' }, uri)),
      h('div', { class: 'created-actions' },
        h('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(uri); toast('Link copied'); } }, icon('copy'), 'Copy link'),
        h('button', { class: 'btn primary', onclick: () => this.join(uri) }, icon('video'), 'Join now'))));
  }

  joinTyped() {
    const v = this.codeInput.value.trim();
    if (/^https:\/\/meet\.google\.com\/[\w-]+/i.test(v)) { this.join(v); return; }
    const m = v.replace(/\s/g, '').match(/^([a-z]{3})-?([a-z]{4})-?([a-z]{3})$/i);
    if (!m) { toast("That doesn't look like a Meet code (abc-defg-hij) or link", { error: true }); return; }
    this.join(`https://meet.google.com/${m[1]}-${m[2]}-${m[3]}`.toLowerCase());
  }

  async loadEvents(quiet = false) {
    if (!this.ctx.state.access.calendar) {
      this.list.replaceChildren(emptyState('calendar', 'Calendar access wasn\'t granted, so your meetings can\'t be listed.'));
      return;
    }
    this.checkToday();
    if (!quiet) this.list.replaceChildren(spinner());
    const seq = ++this.loadSeq; // a slow reply for days no longer shown is dropped
    try {
      const r = await api('GET', `${CAL}/calendars/primary/events`, {
        query: {
          timeMin: this.firstDay.toISOString(),
          timeMax: addDays(this.firstDay, STRIP_DAYS).toISOString(),
          singleEvents: true,
          orderBy: 'startTime',
          maxResults: 250,
        },
      });
      if (seq !== this.loadSeq) return;
      this.events = (r.items || []).filter((e) => e.status !== 'cancelled'
        && meetLinkOf(e)
        && e.attendees?.find((a) => a.self)?.responseStatus !== 'declined');
      this.loaded = true;
      this.renderStrip();
      this.renderEvents();
    } catch (e) {
      if (seq === this.loadSeq && (!quiet || !this.loaded)) this.list.replaceChildren(errorState(explainError(e, 'Google Calendar API'), () => this.loadEvents()));
    }
  }

  renderEvents() {
    const events = this.eventsOn(this.selected);
    if (!events.length) {
      this.list.replaceChildren(emptyState('calendar', `No video meetings ${sameDay(this.selected, this.today) ? 'today' : 'on this day'}`));
      return;
    }
    const nodes = [];
    const now = Date.now();
    for (const e of events) {
      const { _allDay: allDay, _start: start, _end: end } = eventTimes(e);
      const live = start.getTime() <= now && now < end.getTime();
      const ended = end.getTime() <= now;
      const link = meetLinkOf(e);
      const others = (e.attendees || []).filter((a) => !a.self && !a.resource).length;
      nodes.push(h('div', { class: `event${live ? ' live' : ''}${ended ? ' ended' : ''}` },
        h('div', { class: 'event-time' }, allDay ? 'All day' : sameDay(start, end) ? `${fmtTime(start)} – ${fmtTime(end)}` : `${fmtShortDay(start)} – ${fmtShortDay(end)}`),
        h('div', { class: 'event-main' },
          h('div', { class: 'event-title' }, e.summary || '(No title)', live ? h('span', { class: 'pill' }, 'Now') : null,
            ended ? h('span', { class: 'pill quiet' }, 'Ended') : null),
          h('div', { class: 'muted small' }, others ? `${others} other ${others === 1 ? 'guest' : 'guests'}` : 'Just you')),
        h('button', { class: 'icon-btn', title: 'Copy link', onclick: () => { navigator.clipboard.writeText(link); toast('Link copied'); } }, icon('copy')),
        h('button', { class: `btn${live ? ' primary' : ''}`, onclick: () => this.join(link) }, icon('video'), 'Join')));
    }
    this.list.replaceChildren(...nodes);
  }
}
