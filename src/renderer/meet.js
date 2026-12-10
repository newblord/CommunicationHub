'use strict';
/* Meet view: create meetings (Meet API), list upcoming ones (Calendar API).
   The call itself opens in the browser — Google offers no API to join a Meet call from another app. */

const meetLinkOf = (e) => e.hangoutLink
  || e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri
  || null;

class MeetView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.events = [];
    this.render();
    this.loadEvents();
    // Reminders for all events (Meet calls included) come from the Calendar view.
    this.timers = [setInterval(() => this.loadEvents(true), 120000)];
  }

  stop() { this.timers.forEach(clearInterval); }

  activate() { this.loadEvents(true); }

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
        h('h2', {}, 'Upcoming'),
        h('button', { class: 'icon-btn', title: 'Refresh', onclick: () => this.loadEvents() }, icon('refresh'))),
      this.list));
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
      this.list.replaceChildren(emptyState('calendar', 'Calendar access wasn\'t granted, so upcoming meetings can\'t be listed.'));
      return;
    }
    if (!quiet) this.list.replaceChildren(spinner());
    try {
      const now = new Date();
      const r = await api('GET', `${CAL}/calendars/primary/events`, {
        query: {
          timeMin: now.toISOString(),
          timeMax: new Date(now.getTime() + 7 * 864e5).toISOString(),
          singleEvents: true,
          orderBy: 'startTime',
          maxResults: 100,
        },
      });
      this.events = (r.items || []).filter((e) => e.status !== 'cancelled'
        && meetLinkOf(e)
        && e.attendees?.find((a) => a.self)?.responseStatus !== 'declined');
      this.renderEvents();
    } catch (e) {
      if (!quiet) this.list.replaceChildren(errorState(explainError(e, 'Google Calendar API'), () => this.loadEvents()));
    }
  }

  renderEvents() {
    if (!this.events.length) {
      this.list.replaceChildren(emptyState('calendar', 'No video meetings in the next 7 days'));
      return;
    }
    const nodes = [];
    let lastDay = '';
    const now = Date.now();
    for (const e of this.events) {
      const start = new Date(e.start.dateTime || `${e.start.date}T00:00:00`);
      const end = new Date(e.end.dateTime || `${e.end.date}T00:00:00`);
      const allDay = !e.start.dateTime;
      const day = fmtDay(start);
      if (day !== lastDay) { nodes.push(h('div', { class: 'day-label' }, day)); lastDay = day; }
      const live = start.getTime() <= now && now < end.getTime();
      const link = meetLinkOf(e);
      const others = (e.attendees || []).filter((a) => !a.self && !a.resource).length;
      nodes.push(h('div', { class: `event${live ? ' live' : ''}` },
        h('div', { class: 'event-time' }, allDay ? 'All day' : `${fmtTime(start)} – ${fmtTime(end)}`),
        h('div', { class: 'event-main' },
          h('div', { class: 'event-title' }, e.summary || '(No title)', live ? h('span', { class: 'pill' }, 'Now') : null),
          h('div', { class: 'muted small' }, others ? `${others} other ${others === 1 ? 'guest' : 'guests'}` : 'Just you')),
        h('button', { class: 'icon-btn', title: 'Copy link', onclick: () => { navigator.clipboard.writeText(link); toast('Link copied'); } }, icon('copy')),
        h('button', { class: `btn${live ? ' primary' : ''}`, onclick: () => this.join(link) }, icon('video'), 'Join')));
    }
    this.list.replaceChildren(...nodes);
  }
}
