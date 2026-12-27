// The reminder pop-up. Everything shown here is set with textContent (never HTML).
const listEl = document.getElementById('list');
const titleEl = document.getElementById('title');
const dismissAllBtn = document.getElementById('dismiss-all');
let reminders = [];

const snoozeFor = new Map(); // key -> the choice made in its list, kept when the cards are redrawn
const SNOOZE = [[5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min'], [60, '1 hour']];

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n[k] = v;
  }
  for (const c of kids) if (c != null) n.append(c);
  return n;
}

const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function relative(start) {
  const mins = Math.round((start.getTime() - Date.now()) / 60000);
  if (mins > 0) return { text: mins >= 60 ? `In ${Math.floor(mins / 60)} hr${mins % 60 ? ` ${mins % 60} min` : ''}` : `In ${mins} min`, late: false };
  if (mins === 0) return { text: 'Starting now', late: false };
  return { text: `Started ${-mins} min ago`, late: true };
}

function card(r) {
  const start = new Date(r.start);
  const end = r.end ? new Date(r.end) : null;
  const rel = relative(start);
  // Until the event starts, it can also be snoozed to exactly that moment.
  const choices = start.getTime() > Date.now() ? [['start', '0 min before start'], ...SNOOZE] : SNOOZE;
  const snoozeSel = el('select', { title: 'Snooze for', onchange: () => snoozeFor.set(r.key, snoozeSel.value) }, ...choices.map(([v, t]) => el('option', { value: String(v), textContent: t })));
  snoozeSel.value = snoozeFor.get(r.key) || '5';
  if (!snoozeSel.value) snoozeSel.value = '5';
  const act = (action, minutes) => window.reminderHub.act(r.key, action, minutes);
  return el('div', { class: 'card' },
    el('div', { class: 'bar', style: `background:${r.color}` }),
    el('div', { class: 'info' },
      el('div', { class: 'name', textContent: r.title, title: r.title }),
      el('div', {},
        el('span', { class: `when${rel.late ? ' late' : ''}`, textContent: rel.text }),
        el('span', { class: 'sub', textContent: ` · ${fmtTime(start)}${end ? ` – ${fmtTime(end)}` : ''}` })),
      el('div', { class: 'sub', textContent: [r.location, r.calendar].filter(Boolean).join(' · ') }),
      el('div', { class: 'actions' },
        r.meetLink ? el('button', { class: 'primary', textContent: 'Join', title: 'Join the Google Meet call', onclick: () => act('join') }) : null,
        el('button', { class: r.meetLink ? '' : 'primary', textContent: 'Open', title: 'Show the event in Communication Hub', onclick: () => act('open') }),
        el('div', { class: 'grow' }),
        snoozeSel,
        el('button', { textContent: 'Snooze', onclick: () => act('snooze', snoozeSel.value === 'start' ? 'start' : Number(snoozeSel.value)) }),
        el('button', { textContent: 'Dismiss', onclick: () => act('dismiss') }))));
}

function render() {
  titleEl.textContent = reminders.length > 1 ? `${reminders.length} reminders` : 'Reminder';
  dismissAllBtn.hidden = reminders.length < 2;
  listEl.replaceChildren(...[...reminders].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map(card));
}

// A short two-note chime, made in code so no sound file is needed.
function chime() {
  try {
    const ctx = new AudioContext();
    [[880, 0], [1175, 0.18]].forEach(([freq, at]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.5);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + at);
      osc.stop(ctx.currentTime + at + 0.55);
    });
    setTimeout(() => ctx.close(), 1200);
  } catch { /* no audio device */ }
}

dismissAllBtn.addEventListener('click', () => window.reminderHub.act('', 'dismissAll'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && reminders.length === 1) window.reminderHub.act(reminders[0].key, 'dismiss'); });

window.reminderHub.onList(({ list, chime: ring, accent, text }) => {
  if (text) {
    document.documentElement.style.setProperty('--font', text.css);
    document.documentElement.style.setProperty('--fs', text.scale);
  }
  if (/^#[0-9a-f]{6}$/i.test(accent || '')) document.documentElement.style.setProperty('--accent', accent);
  reminders = list || [];
  for (const k of snoozeFor.keys()) if (!reminders.some((r) => r.key === k)) snoozeFor.delete(k);
  render();
  if (ring) chime();
});
setInterval(render, 15000); // keep "In 5 min" / "Started 2 min ago" current
window.reminderHub.ready();
