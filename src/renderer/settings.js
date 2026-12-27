'use strict';
/* Settings page: appearance (theme + accent color), notifications, startup, account, about.
   Opened from the account menu (your picture, bottom left); not one of the numbered sidebar views. */

const ACCENT_NAMES = {
  '#3b6ef5': 'Blue', '#7c4dff': 'Purple', '#0f9d8a': 'Teal',
  '#1e8e3e': 'Green', '#e8710a': 'Orange', '#d81b60': 'Pink',
};

/** Applies the accent color to this window. Light/dark comes from Windows via the main process. */
function applyAccent(color) {
  if (/^#[0-9a-f]{6}$/i.test(color || '')) document.documentElement.style.setProperty('--accent', color);
}

/** Applies the font and text size to this window, and to the emails open in it. */
function applyText(text) {
  if (!text) return;
  // A conversation showing its newest message keeps showing it.
  const atEnd = [...document.querySelectorAll('.view-chat .messages')].filter((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 60);
  const pages = [document, ...[...document.querySelectorAll('.email-frame')].map((f) => f.contentDocument)];
  for (const d of pages) {
    d?.documentElement?.style.setProperty('--font', text.css);
    d?.documentElement?.style.setProperty('--fs', text.scale);
  }
  for (const el of atEnd) el.scrollTop = el.scrollHeight;
}

class SettingsView {
  constructor(root, ctx) {
    this.root = root;
    this.ctx = ctx;
    this.app = null; // settings from the main process
    this.sections = [
      ['appearance', 'Appearance', 'palette'],
      ['notifications', 'Notifications', 'bell'],
      ['mail', 'Mail', 'mail'],
      ['general', 'General', 'monitor'],
      ['account', 'Accounts', 'user'],
      ['about', 'About', 'info'],
    ];
    hub.settings.onChanged((s) => { this.app = s; applyAccent(s.accent); applyText(s.text); if (this.body) this.render(); });
  }

  async activate() {
    this.app = await hub.settings.get();
    this.render();
  }

  update() { if (this.body) this.render(); }

  render() {
    const scrollTop = this.body?.scrollTop || 0;
    const side = h('nav', { class: 'set-side' },
      h('h1', {}, 'Settings'),
      ...this.sections.map(([id, name, ic]) => h('button', {
        class: 'set-link',
        onclick: () => this.root.querySelector(`#set-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
      }, icon(ic), name)));
    this.body = h('div', { class: 'set-body' },
      this.card('appearance', 'Appearance', 'Choose how Communication Hub looks.', this.appearance()),
      this.card('notifications', 'Notifications', 'Pick what you hear about. Event reminders open as a pop-up that stays until you act on it.', this.notifications()),
      this.card('mail', 'Mail', null, this.mailSettings()),
      this.card('general', 'General', null, this.general()),
      this.card('account', 'Accounts', null, this.account()),
      this.card('about', 'About', null, this.about()));
    this.root.replaceChildren(side, this.body);
    this.body.scrollTop = scrollTop;
  }

  card(id, title, desc, ...content) {
    return h('section', { class: 'set-card', id: `set-${id}` },
      h('h2', {}, title),
      desc ? h('p', { class: 'muted set-desc' }, desc) : null,
      ...content);
  }

  row(label, help, control) {
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-row-text' }, h('div', { class: 'set-label' }, label), help ? h('div', { class: 'muted small' }, help) : null),
      control);
  }

  switch(checked, onchange, disabled) {
    const box = h('input', { type: 'checkbox', role: 'switch', disabled });
    box.checked = !!checked;
    box.addEventListener('change', () => onchange(box.checked));
    return h('label', { class: `switch${disabled ? ' disabled' : ''}` }, box, h('span', { class: 'switch-track' }));
  }

  async save(patch) {
    this.app = await updateSetting(patch);
    applyAccent(this.app.accent);
    applyText(this.app.text);
    this.render();
  }

  // ---------- sections ----------

  appearance() {
    const themes = [['system', 'Follow Windows'], ['light', 'Light'], ['dark', 'Dark']];
    const tiles = h('div', { class: 'theme-tiles', role: 'radiogroup', 'aria-label': 'Theme' },
      ...themes.map(([id, name]) => h('button', {
        class: `theme-tile${this.app.theme === id ? ' selected' : ''}`,
        role: 'radio', 'aria-checked': String(this.app.theme === id),
        onclick: () => this.save({ theme: id }),
      },
      h('div', { class: `theme-preview tp-${id}` },
        h('div', { class: 'tp-half tp-light' }, h('i', { class: 'tp-nav' }), h('i', { class: 'tp-panel' }, h('b'), h('b'), h('b'))),
        h('div', { class: 'tp-half tp-dark' }, h('i', { class: 'tp-nav' }), h('i', { class: 'tp-panel' }, h('b'), h('b'), h('b')))),
      h('div', { class: 'theme-name' }, this.app.theme === id ? icon('check') : null, name))));
    const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Accent color' },
      ...(this.app.accents || []).map((c) => h('button', {
        class: `swatch${this.app.accent === c ? ' selected' : ''}`,
        style: `--sw:${c}`, title: ACCENT_NAMES[c] || c,
        role: 'radio', 'aria-checked': String(this.app.accent === c), 'aria-label': ACCENT_NAMES[c] || c,
        onclick: () => this.save({ accent: c }),
      }, this.app.accent === c ? icon('check') : null)));
    return [
      h('div', { class: 'set-label set-sub' }, 'Theme'),
      tiles,
      h('div', { class: 'set-label set-sub' }, 'Accent color'),
      swatches,
      h('div', { class: 'set-label set-sub' }, 'Font'),
      this.tiles('font', 'Font', this.app.fonts, (f) => [h('b', {}, 'Aa'), f.name], (f) => `font-family:${f.css}`),
      h('div', { class: 'set-label set-sub' }, 'Text size'),
      this.tiles('textSize', 'Text size', this.app.textSizes, (t) => [h('b', { style: `font-size:${Math.round(22 * t.scale)}px` }, 'Aa'), t.name]),
      h('div', { class: 'font-sample' }, 'Good morning! The team meeting is at 10:30 today.', h('div', { class: 'muted small' }, 'This is how text will look across the app.')),
      h('p', { class: 'muted small set-note' }, 'Emails that come with their own font keep it. To make those bigger, use the Mail zoom below.'),
      h('div', { class: 'set-label set-sub' }, 'Zoom'),
      this.zoomRow('mail', 'Mail'),
      this.ctx.state.accountType === 'workspace' ? this.zoomRow('chat', 'Chat') : null,
      h('p', { class: 'muted small set-note' }, 'In Mail or Chat, you can also press Ctrl and + or -, or hold Ctrl and turn the mouse wheel. Ctrl+0 goes back to 100%.'),
    ];
  }

  /** Tiles to choose one of a list from; the choice is saved under key. */
  tiles(key, label, list, content, style = () => null) {
    return h('div', { class: `font-tiles${key === 'textSize' ? ' size-tiles' : ''}`, role: 'radiogroup', 'aria-label': label },
      ...(list || []).map((x) => h('button', {
        class: `font-tile${this.app[key] === x.id ? ' selected' : ''}`, style: style(x),
        role: 'radio', 'aria-checked': String(this.app[key] === x.id), onclick: () => this.save({ [key]: x.id }),
      }, ...content(x))));
  }

  zoomRow(id, name) {
    const now = zoomOf(id);
    const btn = (label, title, direction, disabled) => h('button', { class: 'btn', title, 'aria-label': title, disabled,
      onclick: async () => { await changeZoom(id, direction); this.render(); } }, label);
    return this.row(name, null, h('div', { class: 'zoom-ctl' },
      btn('−', `Zoom out ${name}`, 'out', now <= ZOOM_STEPS[0]),
      h('span', { class: 'zoom-now' }, `${now}%`),
      btn('+', `Zoom in ${name}`, 'in', now >= ZOOM_STEPS.at(-1)),
      btn('Reset', `Reset ${name} zoom`, 'reset', now === 100)));
  }

  notifications() {
    const prefs = NotifyPrefs.get();
    const kinds = NOTIFY_KINDS.filter((k) => k.id !== 'chat' || this.ctx.state.accountType === 'workspace');
    const help = {
      mail: 'A Windows notification when new mail arrives in your inbox.',
      chat: 'A Windows notification for new Chat messages.',
      calendar: 'A pop-up before events start, with Join, Snooze and Dismiss.',
    };
    const test = h('button', { class: 'btn' }, 'Send a test notification');
    test.addEventListener('click', async () => {
      const r = await notify('test', 'Communication Hub', 'Notifications are working.', () => toast('You clicked the test notification'));
      toast(r?.ok
        ? 'Test sent. Nothing appeared? Check Windows Settings → System → Notifications, and Do not disturb.'
        : `Couldn't show a notification: ${r?.error || 'unknown error'}`, { error: !r?.ok });
    });
    return [
      ...kinds.flatMap((k) => [
        this.row(k.label, help[k.id], this.switch(prefs[k.id], (on) => { NotifyPrefs.set(k.id, on); if (k.id === 'calendar') this.render(); })),
        k.id === 'calendar' ? this.positionPicker(!prefs.calendar) : null,
      ]),
      this.row('Play sound', 'For notifications and the reminder chime.', this.switch(prefs.sound, (on) => NotifyPrefs.set('sound', on))),
      h('div', { class: 'set-actions' },
        test,
        h('button', { class: 'btn', onclick: () => previewReminder() }, 'Preview event reminders')),
    ];
  }

  /** A small picture of a screen: click a spot to choose where the reminder pop-up opens. */
  positionPicker(disabled) {
    const names = {
      'top-left': 'Top left', 'top-right': 'Top right', center: 'Center',
      'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right',
    };
    const current = this.app.reminderPosition || 'bottom-right';
    const screenPic = h('div', { class: 'pos-screen', role: 'radiogroup', 'aria-label': 'Reminder pop-up position' },
      ...Object.entries(names).map(([id, name]) => h('button', {
        class: `pos-spot pos-${id}${id === current ? ' selected' : ''}`,
        title: name, 'aria-label': name, role: 'radio', 'aria-checked': String(id === current), disabled,
        onclick: () => this.save({ reminderPosition: id }),
      })));
    return h('div', { class: `set-row set-subrow${disabled ? ' disabled' : ''}` },
      h('div', { class: 'set-row-text' },
        h('div', { class: 'set-label' }, 'Pop-up position'),
        h('div', { class: 'muted small' }, `${names[current]} of the screen you're using. Click a spot to change it; an open pop-up moves right away.`)),
      screenPic);
  }

  mailSettings() {
    return [
      this.row('Always show images',
        "Pictures in emails load automatically. Senders can see when you've opened their email this way. Emails in Spam always ask first.",
        this.switch(this.app.showImages !== false, (on) => this.save({ showImages: on }))),
    ];
  }

  general() {
    const sw = this.app.startWithWindows || {};
    return [
      this.row('Start with Windows',
        sw.available ? 'Opens in the tray when you sign in to Windows.' : 'Available in the installed app.',
        this.switch(sw.on, async (on) => { this.app.startWithWindows = await hub.settings.startWithWindows(on); this.render(); }, !sw.available)),
      this.row('Closing the window', 'Closing minimizes Communication Hub to the taskbar, so you still get notifications. To exit, right-click the tray icon and choose Quit, or press Ctrl+Q.', null),
    ];
  }

  account() {
    const s = this.ctx.state;
    const list = s.accounts?.length ? s.accounts : [{ ...s.profile, accountType: s.accountType, active: true }];
    const typeOf = (a) => (a.accountType === 'workspace' ? `Google Workspace · ${a.email.split('@')[1]}` : 'Personal Google account');
    const actions = addAccountItems(s, (label, fn) => h('button', { class: 'btn', onclick: fn }, icon('plus'), label));
    if (list.length > 1) actions.push(h('button', { class: 'btn', onclick: () => hub.auth.signOutAll() }, 'Sign out of all accounts'));
    return [
      ...list.map((a) => h('div', { class: 'set-account' },
        avatar(a.name, a.picture, 44),
        h('div', { class: 'grow acct-id' },
          h('div', { class: 'set-label' }, a.name, a.active ? h('span', { class: 'acct-current' }, 'Showing now') : null),
          h('div', { class: 'muted' }, a.email),
          h('div', { class: 'muted small' }, typeOf(a))),
        a.active ? null : h('button', { class: 'btn', onclick: () => hub.auth.switchTo(a.id) }, 'Switch'),
        h('button', { class: 'btn', onclick: () => hub.auth.signOut(a.id) }, icon('logout'), 'Sign out'))),
      actions.length ? h('div', { class: 'set-actions' }, ...actions) : null,
      h('p', { class: 'muted small set-note' }, 'All accounts get new-mail notifications. Event reminders come from the account on screen.'),
      s.accountType === 'personal'
        ? h('p', { class: 'muted small set-note' }, "Google Chat isn't shown: Google only offers Chat to other apps for Workspace (work or school) accounts.")
        : null,
    ];
  }

  about() {
    return [
      this.row('Communication Hub', `Version ${this.app.version}`, null),
      h('p', { class: 'muted small set-note' }, 'Your Google password is never seen by Communication Hub: you sign in on Google\'s own page in your browser. Your sign-in is stored encrypted on this PC.'),
    ];
  }
}
