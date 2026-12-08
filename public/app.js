// Meeting memory — prototype UI. Vanilla JS, no libraries.
// The API is described in CONTRACT.md.

const LS = 'mm.';
const BOT_NAME = 'Meeting memory';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const AVATAR_COLORS = { maria: '#0f766e', oliver: '#4f46e5', tom: '#a1520a', helen: '#b1245a' };
const SPARE_COLORS = ['#0e7490', '#6b45c2', '#3f6212', '#9f1239', '#1d4ed8', '#7c2d12'];

const $ = (id) => document.getElementById(id);
const els = {
  app: $('app'),
  switcher: $('persona-switch'),
  model: $('proto-model'),
  reset: $('reset-demo'),
  list: $('list'),
  composer: $('composer'),
  input: $('input'),
  send: $('send'),
  toasts: $('toasts'),
  panel: $('panel'),
};

const state = {
  personas: [],
  model: null,
  current: null,
  chats: {},   // personaId -> { items: [...] }, mirrored in localStorage
  inbox: {},   // personaId -> inbox items from the server
  busy: null,  // { as, at } while /api/ask is running
  panel: null, // { meetingId, lineId, opener, as, loaded }
  seq: 0,
};

// ---------- small helpers ----------

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false || kid === '') continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

const ICONS = {
  check: '<path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  chev: '<path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  arrow: '<path d="M3 8h9.5M8.5 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
};
function icon(name, size = 14) {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true" focusable="false"${name === 'chev' ? ' class="chev"' : ''}>${ICONS[name]}</svg>`;
  return t.content.firstChild;
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
function fmtTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}
const fmtMs = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const smooth = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const uid = () => `c${Date.now().toString(36)}${(state.seq++).toString(36)}`;
const nowIso = () => new Date().toISOString();

function avatarColor(key = '') {
  if (AVATAR_COLORS[key]) return AVATAR_COLORS[key];
  let n = 0;
  for (const ch of key) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return SPARE_COLORS[n % SPARE_COLORS.length];
}

async function api(method, path, body) {
  try {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}
const GET = (path) => api('GET', path);
const POST = (path, body) => api('POST', path, body || {});
const q = encodeURIComponent;

function toast(text) {
  if (!text) return;
  const t = h('div', { class: 'toast', text });
  els.toasts.append(t);
  requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('show')));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, 2600);
}

// ---------- chat history (memory + localStorage, one key per persona) ----------

function loadChat(id) {
  if (!state.chats[id]) {
    let chat = null;
    try { chat = JSON.parse(localStorage.getItem(`${LS}chat.${id}`)); } catch { chat = null; }
    state.chats[id] = chat && Array.isArray(chat.items) ? chat : { items: [] };
  }
  return state.chats[id];
}

function saveChat(id) {
  if (!state.chats[id]) return;
  try { localStorage.setItem(`${LS}chat.${id}`, JSON.stringify(state.chats[id])); } catch { /* storage full or blocked */ }
}

function clearChats() {
  state.chats = {};
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(`${LS}chat.`)).forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore */ }
}

// ---------- personas (Prototype bar) ----------

const persona = (id = state.current) => state.personas.find((p) => p.id === id);

async function refreshPersonas() {
  const r = await GET('/api/personas');
  if (!r.ok || !r.data || !Array.isArray(r.data.personas) || !r.data.personas.length) return false;
  state.personas = r.data.personas;
  state.model = r.data.model || null;
  renderSwitcher();
  renderModel();
  return true;
}

function renderSwitcher() {
  const box = els.switcher;
  const ids = state.personas.map((p) => p.id).join(',');
  if (box.dataset.ids !== ids) {
    box.replaceChildren(...state.personas.map((p) => h('button', {
      type: 'button', role: 'radio', 'data-id': p.id,
      onclick: () => selectPersona(p.id),
    },
    h('span', { class: 'who', text: p.name }),
    h('span', { class: 'role', text: `· ${p.role}` }),
    h('span', { class: 'dot', hidden: true }))));
    box.dataset.ids = ids;
  }
  for (const b of box.children) {
    const p = persona(b.dataset.id);
    const checked = p.id === state.current;
    const fresh = p.unread > 0 && !checked;
    b.setAttribute('aria-checked', String(checked));
    b.setAttribute('aria-label', `${p.name} · ${p.role}${fresh ? ', something new' : ''}`);
    b.tabIndex = checked ? 0 : -1;
    b.querySelector('.dot').hidden = !fresh;
  }
}

function renderModel() {
  const off = state.model && state.model.connected === false;
  els.model.hidden = !off;
  els.model.textContent = off ? 'Model not connected' : '';
}

function wireSwitcherKeys() {
  els.switcher.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step || !state.personas.length) return;
    e.preventDefault();
    const i = state.personas.findIndex((p) => p.id === state.current);
    const next = state.personas[(i + step + state.personas.length) % state.personas.length];
    selectPersona(next.id);
    els.switcher.querySelector(`[data-id="${CSS.escape(next.id)}"]`)?.focus();
  });
}

function selectPersona(id) {
  if (id === state.current) return Promise.resolve();
  return showPersona(id);
}

let showSeq = 0;
async function showPersona(id) {
  const seq = ++showSeq;
  state.current = id;
  try { localStorage.setItem(`${LS}current`, id); } catch { /* ignore */ }
  closePanel();
  renderSwitcher();
  loadChat(id);
  const r = await GET(`/api/inbox?as=${q(id)}`);
  if (seq !== showSeq) return;
  state.inbox[id] = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : [];
  renderConversation();
  scrollToBottom(false);
  updateComposer();
  await POST('/api/inbox/read', { as: id });
  if (seq !== showSeq) return;
  await refreshPersonas();
}

// ---------- conversation ----------

function renderConversation() {
  const id = state.current;
  const p = persona(id);
  if (!p) return;
  const chat = loadChat(id);
  const entries = [
    ...(state.inbox[id] || []).map((it) => ({ inbox: true, at: it.at, it })),
    ...chat.items.map((it) => ({ inbox: false, at: it.at, it })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  const frag = document.createDocumentFragment();
  frag.append(renderGreeting(p, chat));
  let dividerShown = false;
  for (const e of entries) {
    if (e.inbox && isNew(e.it) && !dividerShown) {
      frag.append(h('div', { class: 'new-divider', role: 'separator', text: 'New' }));
      dividerShown = true;
    }
    frag.append(e.inbox ? renderInboxItem(e.it) : renderChatItem(e.it));
  }
  if (state.busy && state.busy.as === id) frag.append(renderPending(state.busy.at));
  els.list.replaceChildren(frag);
}

// Slack's red "New" line: above the first message you haven't seen yet.
const isNew = (it) => !!it.unread;

function scrollToBottom(animated) {
  els.list.scrollTo({ top: els.list.scrollHeight, behavior: animated ? smooth() : 'auto' });
}

// Show the question and the start of a long answer, not just its last line.
function revealAnswer(userEl, botEl) {
  const list = els.list;
  const top = (userEl && userEl.isConnected ? userEl : botEl).offsetTop - 8;
  const bottom = botEl.offsetTop + botEl.offsetHeight;
  const target = bottom - top <= list.clientHeight ? list.scrollHeight - list.clientHeight : top;
  list.scrollTo({ top: target, behavior: smooth() });
}

function keepInView(el, wasAtBottom) {
  const list = els.list;
  if (el && el.isConnected && list.contains(el)) {
    const r = el.getBoundingClientRect();
    const lr = list.getBoundingClientRect();
    if (r.bottom > lr.bottom - 8) list.scrollTop += r.bottom - lr.bottom + 16;
    else if (r.top < lr.top + 8) list.scrollTop -= lr.top + 8 - r.top;
  } else if (wasAtBottom) {
    list.scrollTop = list.scrollHeight;
  }
}

function keepVisible(el) {
  const r = el.getBoundingClientRect();
  const lr = els.list.getBoundingClientRect();
  if (r.bottom > lr.bottom - 8) els.list.scrollBy({ top: r.bottom - lr.bottom + 16, behavior: smooth() });
}

function botRow(at, body, id, extra) {
  return h('div', { class: `row bot${extra ? ` ${extra}` : ''}`, 'data-id': id },
    h('div', { class: 'bot-avatar', 'aria-hidden': 'true' }),
    h('div', { class: 'row-main' },
      h('div', { class: 'row-head' },
        h('span', { class: 'row-name', text: BOT_NAME }),
        h('span', { class: 'tag', text: 'App' }),
        at ? h('time', { class: 'row-time', datetime: at, text: fmtTime(at) }) : null),
      h('div', { class: 'row-body' }, body)));
}

function userRow(item) {
  const p = persona();
  return h('div', { class: 'row user', 'data-id': item.id },
    h('div', { class: 'avatar', style: `background:${avatarColor(p.id)}`, 'aria-hidden': 'true', text: p.initials || initials(p.name) }),
    h('div', { class: 'row-main' },
      h('div', { class: 'row-head' },
        h('span', { class: 'row-name', text: p.name }),
        h('time', { class: 'row-time', datetime: item.at, text: fmtTime(item.at) })),
      h('div', { class: 'row-body' }, h('p', { class: 'user-text bubble', text: item.text }))));
}

function renderGreeting(p, chat) {
  const asked = chat.items.some((i) => i.type === 'user');
  const chips = !asked && p.suggestions && p.suggestions.length
    ? h('div', { class: 'chips' }, p.suggestions.map((s) => h('button', { type: 'button', class: 'chip', text: s, onclick: () => send(s) })))
    : null;
  return botRow(null, [h('p', { text: p.greeting }), chips], 'greeting');
}

function refreshGreeting() {
  const old = els.list.querySelector('[data-id="greeting"]');
  if (old) old.replaceWith(renderGreeting(persona(), loadChat(state.current)));
}

function renderPending(at) {
  return botRow(at, [h('p', { class: 'searching', text: 'Searching meetings you can see…' })], 'pending');
}

function renderChatItem(item) {
  try {
    if (item.type === 'user') return userRow(item);
    return botRow(item.at, renderResponse(item), item.id);
  } catch (err) {
    console.error(err);
    return botRow(item.at, [h('p', { class: 'error-text', text: 'This message can’t be shown.' })], item.id);
  }
}

function replaceRow(id, node) {
  const old = els.list.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (old) old.replaceWith(node);
}

function renderResponse(item) {
  const r = item.res || {};
  switch (r.kind) {
    case 'answer': return renderAnswer(r, item);
    case 'share_confirm': return renderShareConfirm(r, item);
    case 'message': return [h('p', { class: `msg tone-${r.tone || 'info'}`, text: r.text })];
    case 'error': return [h('p', { class: 'error-text', text: r.text || 'Something went wrong. Try again.' })];
    default: return [h('p', { class: 'error-text', text: 'Something went wrong. Try again.' })];
  }
}

function sourceLine(pt) {
  const who = !pt.speaker ? '' : pt.speaker.you ? 'You' : [pt.speaker.name, pt.speaker.org].filter(Boolean).join(', ');
  return [who, pt.meeting && pt.meeting.title, pt.meeting && fmtDate(pt.meeting.date)].filter(Boolean).join(' · ');
}

function quoteButton(quote, src, meetingId, lineId, title) {
  const b = h('button', {
    type: 'button', class: 'quote', 'data-meeting': meetingId, 'data-line': lineId,
    'aria-label': [`“${quote}”`, src].filter(Boolean).join(' — '),
    onclick: () => openMeeting(meetingId, lineId, b, title, quote),
  },
  h('span', { class: 'quote-text', text: `“${quote}”` }),
  h('span', { class: 'quote-src' },
    src ? h('span', { class: 'quote-who', text: src }) : null,
    h('span', { class: 'quote-open' }, 'Open meeting', icon('arrow', 13))));
  return b;
}

// The answer first, in bold. Then the three points that matter most; the rest wait behind "Show more".
const SHOW_POINTS = 3;
const DATE_LEAD = /^((?:[A-Z][a-z]{2,8}|[А-ЯЁ][а-яё]{2,8})\.? \d{4})\s*[:—–-]\s*/;

function renderAnswer(r, item) {
  const found = r.found !== false;
  const out = [h('p', { class: found ? 'answer-text' : 'answer-text not-found', text: r.answer })];
  const hasPoints = found && Array.isArray(r.points) && r.points.length > 0;
  const hasList = found && Array.isArray(r.meetings) && r.meetings.length > 0;
  if (hasPoints) out.push(renderPoints(r.points, item.id));
  if (hasList) out.push(renderMeetingList(r.meetings, item.id));
  // "Not found" keeps its footer too: it shows the search ran only over meetings this person can see.
  if (r.meta) out.push(renderFoot(r.meta, item.id, hasList ? 'count' : hasPoints ? 'answer' : 'none'));
  return out;
}

function renderPoint(pt) {
  const m = DATE_LEAD.exec(pt.text || '');
  return h('li', { class: 'point' },
    h('p', { class: 'point-text' }, m ? h('span', { class: 'point-date', text: m[1] }) : null, m ? pt.text.slice(m[0].length) : pt.text),
    pt.quote ? quoteButton(pt.quote, sourceLine(pt), pt.meeting && pt.meeting.id, pt.lineId, pt.meeting && pt.meeting.title) : null);
}

function moreToggle(label, target, onToggle) {
  const text = h('span', { text: label(false) });
  const btn = h('button', {
    type: 'button', class: 'morebtn', 'aria-expanded': 'false', 'aria-controls': target.id,
    onclick: () => {
      const open = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(open));
      text.textContent = label(open);
      onToggle(open);
      if (open) keepVisible(target);
    },
  }, text, icon('chev', 12));
  return btn;
}

function renderPoints(points, id) {
  const ul = h('ul', { class: 'points', id: `points-${id}` }, points.map((pt, i) => {
    const li = renderPoint(pt);
    if (i >= SHOW_POINTS) li.hidden = true;
    return li;
  }));
  if (points.length <= SHOW_POINTS) return ul;
  const extra = points.length - SHOW_POINTS;
  return h('div', { class: 'points-wrap' }, ul, moreToggle((open) => (open ? 'Show fewer' : `Show ${extra} more`), ul, (open) => {
    [...ul.children].slice(SHOW_POINTS).forEach((li) => { li.hidden = !open; });
  }));
}

// "How many calls with Acme?": the number first; the meetings on request, yours on top.
function renderMeetingList(meetings, id) {
  const mine = meetings.filter((m) => m.you);
  const others = meetings.filter((m) => !m.you);
  const row = (m) => h('li', {}, h('button', {
    type: 'button', class: 'mrow', onclick: (e) => openMeeting(m.id, null, e.currentTarget, m.title),
  },
  h('span', { class: 'mrow-head' }, h('span', { class: 'mrow-title', text: m.title }), h('span', { class: 'mrow-date', text: fmtDate(m.date) })),
  m.summary ? h('span', { class: 'mrow-sum', text: m.summary }) : null));
  const group = (label, arr) => (arr.length ? [h('h3', { class: 'mgroup', text: `${label} · ${arr.length}` }), h('ul', { class: 'mlist' }, arr.map(row))] : []);
  const box = h('div', { class: 'mlist-box', id: `mlist-${id}`, hidden: true }, group('You were there', mine), group('Without you', others));
  const n = meetings.length;
  const btn = moreToggle((open) => (open ? 'Hide the meetings' : n === 1 ? 'Show the meeting' : `Show the ${n} meetings`), box, (open) => { box.hidden = !open; });
  return h('div', { class: 'mlist-wrap' }, btn, box);
}

function renderFoot(meta, id, kind) {
  const parts = [];
  if (kind === 'count') parts.push('Counted from meeting records, no model');
  else if (kind === 'none' && meta.visibleMeetings != null) parts.push(`Looked in ${plural(meta.visibleMeetings, 'meeting', 'meetings')} you can see`);
  else if (kind === 'answer' && meta.meetingsSearched != null) parts.push(`From ${plural(meta.meetingsSearched, 'meeting', 'meetings')} you can see`);
  if (meta.model) parts.push(meta.model);
  if (meta.totalMs != null) parts.push(`${(meta.totalMs / 1000).toFixed(1)} s`);

  const foot = h('div', { class: 'foot' });
  parts.forEach((t, i) => {
    if (i) foot.append(h('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }));
    foot.append(h('span', { text: t }));
  });
  if (!Array.isArray(meta.steps) || !meta.steps.length) return foot;

  const stepsId = `steps-${id}`;
  const steps = h('ol', { class: 'steps', id: stepsId, hidden: true }, meta.steps.map((s) => h('li', { class: 'step' },
    h('div', { class: 'step-head' },
      h('span', { class: 'step-label', text: s.label }),
      h('span', { class: 'step-by', text: [s.by, s.ms != null ? fmtMs(s.ms) : null].filter(Boolean).join(' · ') })),
    s.detail ? h('div', { class: 'step-detail', text: s.detail }) : null)));
  const toggle = h('button', {
    type: 'button', class: 'linkbtn', 'aria-expanded': 'false', 'aria-controls': stepsId,
    onclick: () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      steps.hidden = !open;
      if (open) keepVisible(steps);
    },
  }, 'How I found this', icon('chev', 12));
  if (parts.length) foot.append(h('span', { class: 'sep', 'aria-hidden': 'true', text: '·' }));
  foot.append(toggle);
  return h('div', { class: 'answer-meta' }, foot, steps);
}

function statusLine(res) {
  const tone = res.kind === 'error' ? 'error' : res.tone === 'success' ? 'success' : 'info';
  return h('p', { class: `status ${tone}` }, tone === 'success' ? icon('check', 14) : null, h('span', { text: res.text }));
}

function renderShareConfirm(r, item) {
  const m = r.meeting || {};
  const to = r.recipient || {};
  const result = item.ui && item.ui.result;
  const actions = result ? statusLine(result) : h('div', { class: 'actions' },
    h('button', { type: 'button', class: 'btn primary', text: 'Share', onclick: (e) => resolveShare(item, 'confirm', e.currentTarget) }),
    h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: (e) => resolveShare(item, 'cancel', e.currentTarget) }));
  return [
    h('p', { text: r.text }),
    h('div', { class: 'card' },
      h('button', { type: 'button', class: 'card-title', text: m.title, onclick: (e) => openMeeting(m.id, null, e.currentTarget, m.title) }),
      h('div', { class: 'card-meta', text: [fmtDate(m.date), m.kindLabel].filter(Boolean).join(' · ') }),
      m.who ? h('div', { class: 'card-meta', text: m.who }) : null,
      h('hr', { class: 'card-sep' }),
      h('div', { class: 'recipient' },
        h('span', { class: 'avatar sm', style: `background:${avatarColor(to.id || to.name)}`, 'aria-hidden': 'true', text: initials(to.name) }),
        h('strong', { text: to.name }),
        to.title ? h('span', { class: 'who-title', text: `· ${to.title}` }) : null),
      r.note ? h('p', { class: 'note', text: r.note }) : null,
      actions),
  ];
}

async function resolveShare(item, action, btn) {
  const as = state.current;
  const box = btn.closest('.actions');
  box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const r = await POST(`/api/share/${action}`, { as, token: item.res.token });
  const res = r.data && r.data.kind ? r.data
    : { kind: 'error', text: r.status === 0 ? 'Couldn’t reach the server. Try again.' : 'Something went wrong. Try again.' };
  item.ui = { ...(item.ui || {}), result: res };
  saveChat(as);
  if (state.current === as) replaceRow(item.id, renderChatItem(item));
  if (action === 'confirm') {
    await refreshPersonas();
    if (state.panel && item.res.meeting && state.panel.meetingId === item.res.meeting.id) reloadPanel();
  }
}

// ---------- inbox items (questions and notifications from the bot) ----------

function renderInboxItem(it) {
  try {
    if (it.type === 'question') return botRow(it.at, renderQuestion(it), it.id, it.status === 'pending' ? 'needs-you' : null);
    if (it.type === 'shared') return botRow(it.at, renderShared(it), it.id);
    return botRow(it.at, [h('p', { text: it.text || '' })], it.id);
  } catch (err) {
    console.error(err);
    return botRow(it.at, [h('p', { class: 'error-text', text: 'This message can’t be shown.' })], it.id);
  }
}

function renderQuestion(it) {
  const m = it.meeting || {};
  const s = it.suggestion;
  const out = [
    it.status === 'pending' ? h('span', { class: 'needs-tag', text: 'Needs your answer' }) : null,
    h('p', { text: it.text }),
    h('button', {
      type: 'button', class: 'meeting-ref',
      'aria-label': [m.title, fmtDate(m.date), m.who].filter(Boolean).join(' · '),
      onclick: (e) => openMeeting(m.id, null, e.currentTarget, m.title),
    }, h('strong', { text: m.title }), ` · ${fmtDate(m.date)}`, m.who ? ` · ${m.who}` : ''),
  ];
  if (s && s.quote) out.push(quoteButton(s.quote, s.by ? `Suggested by ${s.by}` : '', m.id, s.lineId, m.title));
  if (it.question) out.push(h('p', { class: 'question', text: it.question }));
  if (it.status === 'pending') {
    out.push(h('div', { class: 'actions' }, (it.options || []).map((o) => h('button', {
      type: 'button', class: o.primary ? 'btn primary' : 'btn', text: o.label,
      onclick: (e) => answerQuestion(it, o.id, e.currentTarget),
    }))));
  } else if (it.answer) {
    out.push(statusLine({ kind: 'message', tone: 'success', text: it.answer }));
  }
  return out;
}

function renderShared(it) {
  const m = it.meeting || {};
  return [
    h('p', { text: it.text }),
    h('div', { class: 'shared-row' },
      h('span', {}, h('span', { class: 'meeting-name', text: m.title }), h('span', { class: 'meeting-date', text: ` · ${fmtDate(m.date)}` })),
      h('button', { type: 'button', class: 'btn primary', text: 'Open', onclick: (e) => openMeeting(m.id, null, e.currentTarget, m.title) })),
  ];
}

async function answerQuestion(it, option, btn) {
  const as = state.current;
  const box = btn.closest('.actions');
  box.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  const r = await POST('/api/inbox/answer', { as, id: it.id, option });
  if (!r.ok || !r.data || !r.data.item) {
    box.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    toast('Couldn’t save the answer. Try again.');
    return;
  }
  const items = state.inbox[as] || [];
  const i = items.findIndex((x) => x.id === it.id);
  if (i >= 0) items[i] = r.data.item;
  if (state.current === as) replaceRow(it.id, renderInboxItem(r.data.item));
  toast(r.data.toast);
  refreshPersonas();
  if (state.panel && it.meeting && state.panel.meetingId === it.meeting.id) reloadPanel();
}

// ---------- asking ----------

async function send(text) {
  const message = String(text || '').trim();
  if (!message || state.busy) return;
  const as = state.current;
  const chat = loadChat(as);
  const userItem = { type: 'user', id: uid(), at: nowIso(), text: message };
  chat.items.push(userItem);
  saveChat(as);

  els.input.value = '';
  autosize();
  refreshGreeting();
  const userEl = userRow(userItem);
  els.list.append(userEl);
  state.busy = { as, at: nowIso() };
  els.list.append(renderPending(state.busy.at));
  updateComposer();
  scrollToBottom(true);
  if (document.activeElement === document.body || !document.activeElement || document.activeElement.classList.contains('chip')) els.input.focus();

  const r = await POST('/api/ask', { as, message });
  let res = r.data;
  if (!res || !res.kind) {
    res = { kind: 'error', text: r.status === 0 ? 'Couldn’t reach the server. Try again.' : (res && (res.text || res.error)) || 'Something went wrong. Try again.' };
  }
  const botItem = { type: 'bot', id: uid(), at: nowIso(), res };
  chat.items.push(botItem);
  saveChat(as);
  state.busy = null;
  updateComposer();

  if (state.current === as) {
    els.list.querySelector('[data-id="pending"]')?.remove();
    const botEl = renderChatItem(botItem);
    els.list.append(botEl);
    revealAnswer(els.list.querySelector(`[data-id="${CSS.escape(userItem.id)}"]`) || userEl, botEl);
  }
}

function autosize() {
  const t = els.input;
  t.style.height = 'auto';
  t.style.height = `${Math.min(t.scrollHeight, 180)}px`;
}

function updateComposer() {
  els.send.disabled = !els.input.value.trim() || !!state.busy;
}

function wireComposer() {
  els.input.addEventListener('input', () => { autosize(); updateComposer(); });
  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(els.input.value);
    }
  });
  els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    send(els.input.value);
  });
}

// ---------- meeting panel ----------

let panelSeq = 0;

function markActiveQuote(opener) {
  els.list.querySelectorAll('.quote.is-active').forEach((b) => b.classList.remove('is-active'));
  if (opener && opener.classList && opener.classList.contains('quote')) opener.classList.add('is-active');
}

function panelShell(title, body) {
  const head = h('div', { class: 'panel-head' },
    h('h2', { class: 'panel-title', id: 'panel-title', tabindex: '-1', text: title || ' ' }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', title: 'Close', onclick: closePanel }, icon('close', 16)));
  const bodyEl = h('div', { class: 'panel-body', id: 'panel-body' }, body);
  els.panel.replaceChildren(head, bodyEl);
  els.panel.setAttribute('aria-labelledby', 'panel-title');
  return bodyEl;
}

async function openMeeting(meetingId, lineId, opener, titleHint, quote) {
  if (!meetingId) return;
  const as = state.current;
  markActiveQuote(opener);
  const same = state.panel && state.panel.loaded && state.panel.meetingId === meetingId && state.panel.as === as;
  const wasOpen = !els.panel.hidden;
  const list = els.list;
  const wasAtBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
  state.panel = { meetingId, lineId: lineId || null, quote: quote || null, opener, as, loaded: !!same };
  els.panel.hidden = false;
  els.app.classList.add('panel-open');
  // The chat column just got narrower and its text re-wrapped: keep what was clicked in view.
  if (!wasOpen) keepInView(opener, wasAtBottom);
  if (same) {
    highlightLine(lineId, false, quote);
    return;
  }
  const seq = ++panelSeq;
  panelShell(titleHint || 'Meeting', [h('p', { class: 'panel-empty', text: 'Loading…' })]);
  const r = await GET(`/api/meeting/${q(meetingId)}?as=${q(as)}`);
  if (seq !== panelSeq || !state.panel || state.panel.meetingId !== meetingId) return;
  if (r.ok && r.data && r.data.id) {
    renderMeeting(r.data);
    state.panel.loaded = true;
    highlightLine(lineId, true, quote);
  } else {
    panelShell(titleHint || 'Meeting', [h('p', { class: 'panel-empty', text: r.status === 404 ? 'This meeting isn’t available.' : 'Couldn’t load this meeting. Try again.' })]);
  }
  $('panel-title')?.focus({ preventScroll: true });
}

async function reloadPanel() {
  if (!state.panel) return;
  const { meetingId, lineId, quote, as } = state.panel;
  const seq = ++panelSeq;
  const keep = $('panel-body') ? $('panel-body').scrollTop : 0;
  const r = await GET(`/api/meeting/${q(meetingId)}?as=${q(as)}`);
  if (seq !== panelSeq || !state.panel || state.panel.meetingId !== meetingId) return;
  if (!r.ok || !r.data || !r.data.id) {
    panelShell('Meeting', [h('p', { class: 'panel-empty', text: 'This meeting isn’t available.' })]);
    return;
  }
  renderMeeting(r.data);
  state.panel.loaded = true;
  const body = $('panel-body');
  const li = lineId ? body.querySelector(`[data-line-id="${CSS.escape(lineId)}"]`) : null;
  if (li) { li.classList.add('hl'); markQuote(li, quote); }
  body.scrollTop = keep;
}

function closePanel() {
  if (!state.panel && els.panel.hidden) return;
  const opener = state.panel && state.panel.opener;
  const hadFocus = els.panel.contains(document.activeElement);
  state.panel = null;
  panelSeq++;
  els.panel.hidden = true;
  els.panel.replaceChildren();
  els.app.classList.remove('panel-open');
  markActiveQuote(null);
  if (hadFocus && opener && opener.isConnected) opener.focus({ preventScroll: true });
}

function section(label, ...kids) {
  return h('section', { class: 'm-sec' }, h('h3', { class: 'm-label', text: label }), kids);
}

function more(label, ...kids) {
  return h('details', { class: 'm-more' }, h('summary', {}, icon('chev', 12), label), kids);
}

function renderMeeting(m) {
  const body = [];
  body.push(h('div', { class: 'm-meta' },
    h('span', { text: [fmtDate(m.date), m.time, m.durationMin ? `${m.durationMin} min` : null].filter(Boolean).join(' · ') }),
    m.kindLabel ? h('span', { class: `kind-chip ${m.kind || ''}`, text: m.kindLabel }) : null));

  if (m.access) {
    body.push(section('Who can see it',
      h('div', { class: 'm-value', text: m.access.label }),
      m.access.why ? h('div', { class: 'm-why', text: m.access.why }) : null));
  }
  if (m.customer) {
    body.push(section('Customer',
      h('div', { class: 'm-value', text: m.customer.name }),
      m.customer.how ? h('div', { class: 'm-why', text: m.customer.how }) : null));
  }
  if (m.requisition) {
    const rq = m.requisition;
    const label = typeof rq === 'string' ? rq : [rq.id, rq.title].filter(Boolean).join(' ');
    body.push(section('Job opening',
      h('div', { class: 'm-value', text: label }),
      rq.how ? h('div', { class: 'm-why', text: rq.how }) : null));
  }
  if (Array.isArray(m.grants) && m.grants.length) {
    body.push(section('Shared with', h('ul', { class: 'm-list' }, m.grants.map((g) => h('li', {},
      h('span', { class: 'm-value', text: g.to }),
      h('span', { class: 'm-why', text: [g.by ? ` · by ${g.by}` : '', g.at ? `, ${fmtDate(g.at)}` : ''].join('') }))))));
  }
  if (Array.isArray(m.participants) && m.participants.length) {
    body.push(more(`People (${m.participants.length})`, h('ul', { class: 'm-list' }, m.participants.map((p) => h('li', {},
      h('div', {},
        h('span', { class: 'person-name', text: p.name }),
        p.org || p.role ? h('span', { class: 'person-org', text: ` · ${[p.org, p.role].filter(Boolean).join(', ')}` }) : null),
      p.how ? h('div', { class: 'person-how', text: p.how }) : null)))));
  }
  if (Array.isArray(m.sources) && m.sources.length) {
    body.push(more(`Recordings (${m.sources.length})`,
      h('ul', { class: 'm-list' }, m.sources.map((s) => h('li', {},
        h('div', {},
          h('span', { class: 'person-name', text: s.tool }),
          h('span', { class: 'person-org', text: [s.title ? ` · “${s.title}”` : '', s.lines != null ? ` · ${plural(s.lines, 'line', 'lines')}` : ''].join('') })),
        s.note ? h('div', { class: 'rec-note', text: s.note }) : null))),
      m.dedup ? h('p', { class: 'dedup', text: m.dedup }) : null));
  }
  if (m.summary) body.push(section('Summary', h('p', { class: 'm-summary', text: m.summary })));
  if (Array.isArray(m.lines) && m.lines.length) {
    body.push(h('section', { class: 'transcript' },
      h('h3', { class: 'm-label', text: 'Transcript' }),
      h('ol', { class: 'lines' }, m.lines.map((l) => h('li', { class: 'line', 'data-line-id': l.id },
        h('div', { class: 'line-meta' },
          l.t ? h('span', { class: 'line-t', text: l.t }) : null,
          h('span', { class: 'line-speaker', text: l.speaker }),
          l.org ? h('span', { class: 'line-org', text: l.org }) : null),
        h('p', { class: 'line-text', text: l.text }))))));
  }
  panelShell(m.title, body);
}

function highlightLine(lineId, fresh, quote) {
  const body = $('panel-body');
  if (!body) return;
  body.querySelectorAll('.line.hl').forEach((el) => {
    el.classList.remove('hl');
    const p = el.querySelector('.line-text');
    if (p) p.textContent = p.textContent; // drop an earlier quote mark
  });
  if (fresh) body.scrollTop = 0;
  if (!lineId) return;
  const li = body.querySelector(`[data-line-id="${CSS.escape(lineId)}"]`);
  if (!li) return;
  void li.offsetWidth; // restart the flash
  li.classList.add('hl');
  markQuote(li, quote);
  const top = Math.max(0, li.offsetTop - body.clientHeight / 2 + li.offsetHeight / 2);
  requestAnimationFrame(() => body.scrollTo({ top, behavior: smooth() }));
}

// Inside a long line, mark the exact words that were quoted. Quote marks and case are ignored.
function markQuote(li, quote) {
  const p = li.querySelector('.line-text');
  if (!p || !quote) return;
  const text = p.textContent;
  const norm = (s) => s.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').toLowerCase();
  const needle = norm(quote.trim()).replace(/^"|"$/g, '').replace(/(\.\.\.|…)$/, '').trim();
  if (!needle) return;
  const i = norm(text).indexOf(needle);
  if (i < 0 || (i === 0 && needle.length >= text.trim().length)) return;
  p.replaceChildren(text.slice(0, i), h('mark', { class: 'q', text: text.slice(i, i + needle.length) }), text.slice(i + needle.length));
}

// ---------- reset and start ----------

async function resetDemo() {
  els.reset.disabled = true;
  const r = await POST('/api/reset', {});
  clearChats();
  state.inbox = {};
  state.busy = null;
  closePanel();
  renderConversation();
  toast(r.ok ? 'Demo reset' : 'Couldn’t reset the demo');
  await refreshPersonas();
  // A reset is a clean start for a demo or a test: always back to the first person (Sales).
  if (state.personas.length) state.current = state.personas[0].id;
  if (state.current) await showPersona(state.current);
  els.reset.disabled = false;
}

function renderFatal() {
  els.list.replaceChildren(botRow(null, [h('p', { class: 'error-text', text: 'Couldn’t load the prototype. Start the server and reload the page.' })], 'fatal'));
}

async function init() {
  wireComposer();
  wireSwitcherKeys();
  els.reset.addEventListener('click', resetDemo);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.panel) closePanel();
  });
  if (!(await refreshPersonas())) {
    renderFatal();
    return;
  }
  let id = null;
  try { id = localStorage.getItem(`${LS}current`); } catch { id = null; }
  if (!persona(id)) id = state.personas[0].id;
  await showPersona(id);
  els.input.focus({ preventScroll: true });
}

init();
