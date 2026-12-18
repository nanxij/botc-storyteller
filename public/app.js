'use strict';
const socket = io();
const $ = (s) => document.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v; else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
};

const fill = (el, ...k) => el.replaceChildren(...k.flat().filter((x) => x != null && x !== false));
let S = null;                 // latest state from server
let showRole = false;
let sheetFor = null;          // player id whose sheet is open
let picks = [];               // night target selections
let lastStepId = null;

// Add ?p=2, ?p=3 … to the URL to play several seats from one browser (each gets its own saved session).
const KEY = 'botc' + (new URLSearchParams(location.search).get('p') || '');
const session = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } };
const saveSession = (r) => localStorage.setItem(KEY, JSON.stringify({ code: r.code, token: r.token }));

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2600); }
function act(type, args = {}) { socket.emit('action', { type, ...args }, (r) => r?.error && toast(r.error)); }
const P = (id) => S.players.find((p) => p.id === id);
const roleName = (id) => S.script.find((r) => r.id === id)?.name || id;

// ---------- connection ----------
socket.on('connect', () => {
  const s = session();
  if (s) socket.emit('resume', s, (r) => { if (r.error) { localStorage.removeItem(KEY); showJoin(); } });
  else showJoin();
});
socket.on('state', (st) => { S = st; render(); });

function showJoin() { $('#join').classList.remove('hidden'); $('#main').classList.add('hidden'); }
function enter(r) { if (r.error) return toast(r.error); saveSession(r); keepAwake(); }
$('#create').onclick = () => socket.emit('create', { name: $('#name').value }, enter);
$('#joinBtn').onclick = () => socket.emit('join', { name: $('#name').value, code: $('#code').value }, enter);

// Keep the screen from sleeping (a sleeping phone drops the connection and can't vibrate).
let wakeLock = null;
async function keepAwake() { try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S) keepAwake(); });

function buzz() { try { navigator.vibrate?.([400, 150, 400, 150, 400]); } catch {} }

// ---------- render ----------
function render() {
  $('#join').classList.add('hidden');
  $('#main').classList.remove('hidden');
  const isHost = S.you === S.hostId;
  $('#roomCode').textContent = S.code;
  $('#phaseLabel').textContent = {
    lobby: 'Lobby', setup: 'Look at your character', night: `Night ${S.nightNum}`, day: `Day ${S.dayNum}`, over: 'Game over',
  }[S.phase];
  renderCircle();
  renderCenter();
  renderHost(isHost);
  renderRole();
  $('#hint').textContent = S.phase === 'lobby' ? 'Tap an empty seat to sit. Tap your seat again to stand.'
    : S.phase === 'day' ? 'Tap a player to note their claim, nominate, or claim Slayer.' : '';
  fill($('#log'), ...S.log.map((l) => h('div', {}, l)));
  fill($('#stLog'), ...(S.stLog ? [h('details', { class: 'card' }, h('summary', {}, 'Storyteller log'), S.stLog.join('\n'))] : []));
  renderNight();
  renderInbox();
  if (sheetFor) openSheet(sheetFor);
}

function renderCircle() {
  const c = $('#circle');
  const n = S.seatCount;
  c.style.setProperty('--tok', Math.min(20, 240 / n) + '%');
  const vote = S.day?.vote;
  const kids = [];
  for (let i = 0; i < n; i++) {
    const a = (-90 + (360 * i) / n) * Math.PI / 180;
    const p = S.players.find((q) => q.seat === i);
    const style = `left:${50 + 41 * Math.cos(a)}%;top:${50 + 41 * Math.sin(a)}%`;
    if (!p) {
      kids.push(h('button', { class: 'seat empty', style, onclick: () => S.phase === 'lobby' && act('seat', { seat: i }) }, S.phase === 'lobby' ? 'Sit' : ''));
      continue;
    }
    const rv = S.reveal?.find((r) => r.id === p.id);
    const cls = ['seat', p.id === S.you && 'me', !p.alive && 'dead', !p.connected && 'offline',
      S.day?.blockId === p.id && 'block', vote?.nomineeId === p.id && 'nominee', rv && (rv.evil ? 'revealEvil' : 'revealGood')].filter(Boolean).join(' ');
    const claim = rv ? rv.roleName : S.notes[p.id] ? roleName(S.notes[p.id]) : '';
    const badges = [vote?.hands.includes(p.id) && '✋', !p.alive && p.ghostVote && '👻', S.day?.nominators.includes(p.id) && '·N'].filter(Boolean).join(' ');
    kids.push(h('button', { class: cls, style, onclick: () => onSeat(p, i) },
      h('span', { class: 'nm' }, p.name), h('span', { class: 'claim' }, claim), h('span', { class: 'badges' }, badges)));
  }
  fill(c, ...kids);
}

function onSeat(p, i) {
  if (S.phase === 'lobby') { if (p.id === S.you) act('seat', { seat: i }); return; }
  sheetFor = p.id; openSheet(p.id);
}

function renderCenter() {
  const c = $('#center'); const kids = [];
  if (S.phase === 'lobby') {
    const seated = S.players.filter((p) => p.seat !== null).length;
    kids.push(h('div', {}, `Room code`), h('div', { style: 'font-size:2rem;letter-spacing:.2em;color:var(--gold)' }, S.code), h('div', {}, `${seated} / ${S.seatCount} seated`));
  } else if (S.phase === 'day') {
    const d = S.day; const v = d.vote;
    if (v) {
      const mine = v.hands.includes(S.you);
      const canVote = S.me.seat !== null && (S.me.alive || S.me.ghostVote);
      kids.push(h('div', {}, `${P(v.nominatorId).name} nominated`), h('strong', {}, P(v.nomineeId).name),
        h('div', {}, `✋ ${v.hands.length} · need ${Math.max(d.needed, d.highVotes ? d.highVotes + 1 : 0)}`),
        canVote ? h('button', { class: mine ? 'primary' : '', onclick: () => act('hand', { up: !mine }) }, mine ? 'Hand up ✋' : 'Raise hand') : null,
        !S.me.alive && S.me.ghostVote ? h('div', { class: 'hint' }, 'Raising uses your ghost vote') : null);
    } else {
      kids.push(h('div', {}, `Day ${S.dayNum}`));
      if (d.over) kids.push(h('div', {}, `${P(d.executedId).name} was executed`));
      else if (d.blockId) kids.push(h('div', {}, `On the block: `), h('strong', {}, `${P(d.blockId).name} (${d.highVotes})`));
      else kids.push(h('div', { class: 'hint' }, 'Nominations are open'));
      const alive = S.players.filter((p) => p.seat !== null && p.alive).length;
      kids.push(h('div', { class: 'hint' }, `${alive} alive · ${d.needed} votes to execute`));
    }
  } else if (S.phase === 'over') {
    kids.push(h('h2', { class: S.winner === 'good' ? 'team-good' : 'team-evil', style: 'margin:0;font-family:Georgia' }, `${S.winner === 'good' ? 'Good' : 'Evil'} wins`), h('div', {}, S.reason));
  } else if (S.phase === 'setup') kids.push(h('div', {}, 'Check your character. Night falls soon.'));
  fill(c, ...kids);
}

function renderHost(isHost) {
  const c = $('#hostControls'); const kids = [];
  if (isHost && S.phase === 'lobby') {
    kids.push(h('button', { onclick: () => act('seats', { n: S.seatCount - 1 }), disabled: S.seatCount <= 5 }, '− seat'),
      h('button', { onclick: () => act('seats', { n: S.seatCount + 1 }), disabled: S.seatCount >= 15 }, '+ seat'),
      h('button', { class: 'primary', onclick: () => act('start') }, `Start game (${S.seatCount})`));
  } else if (isHost && S.phase === 'day') {
    if (S.day.vote) kids.push(h('button', { class: 'primary', onclick: () => act('closeVote') }, 'Close vote'));
    else kids.push(h('button', { class: 'primary', onclick: () => confirm('End the day? Whoever is on the block will be executed.') && act('endDay') }, 'End day → night'));
  } else if (S.phase === 'lobby') kids.push(h('div', { class: 'hint' }, 'Waiting for the host to start…'));
  if (isHost && S.phase === 'over') kids.push(h('button', { class: 'primary', onclick: () => act('reset') }, 'New game (same seats)'));
  else if (isHost && S.phase !== 'lobby') kids.push(h('button', { class: 'ghost', onclick: endGame }, 'End game'));
  fill(c, ...kids);
}

function renderRole() {
  const r = S.me.role;
  $('#roleBtn').classList.toggle('hidden', !r);
  $('#roleBtn').textContent = showRole ? 'Hide my character' : 'Show my character';
  $('#roleBtn').onclick = () => { showRole = !showRole; render(); };
  const card = $('#roleCard');
  const open = r && (showRole || S.phase === 'setup');
  card.classList.toggle('hidden', !open);
  if (!open) return;
  fill(card, 
    h('h2', {}, r.name), h('div', { class: `team-${S.me.team}` }, `${S.me.team === 'good' ? 'Good' : 'Evil'} · ${r.type}`),
    h('p', {}, r.ability),
    S.me.history.length ? h('div', { class: 'history' }, S.me.history.join('\n\n')) : null,
    r.id === 'butler' ? h('p', { class: 'hint' }, 'Honour rule: only raise your hand if your master does.') : null);
}

// ---------- player sheet (claims, nominate, slayer) ----------
function openSheet(id) {
  const p = P(id); const m = $('#sheet'); const body = m.querySelector('.sheetBody');
  if (!p || S.phase === 'lobby') { closeSheet(); return; }
  const claim = S.notes[id] || '';
  const groups = ['townsfolk', 'outsider', 'minion', 'demon'].map((t) => [
    h('div', { class: 'grp' }, t),
    h('div', { class: 'roles' }, S.script.filter((r) => r.type === t).map((r) =>
      h('button', { class: r.id === claim ? 'on' : '', onclick: () => { act('note', { targetId: id, claim: r.id === claim ? '' : r.id }); closeSheet(); } }, r.name))),
  ]);
  const d = S.day;
  const canNom = d && !d.over && !d.vote && S.me.alive && S.me.seat !== null && !d.nominators.includes(S.you) && !d.nominees.includes(id);
  fill(body, 
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center' },
      h('h3', { style: 'margin:0' }, p.name + (p.id === S.you ? ' (you)' : '') + (p.alive ? '' : ' ☠')), h('button', { class: 'ghost', onclick: closeSheet }, 'Close')),
    h('div', { class: 'hint', style: 'text-align:left' }, 'Their claim (only you can see this)'),
    ...groups.flat(),
    S.phase === 'day' ? h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'primary', style: 'flex:1', disabled: !canNom, onclick: () => { act('nominate', { targetId: id }); closeSheet(); } }, 'Nominate'),
      h('button', { style: 'flex:1', disabled: !S.me.alive || S.me.slayClaimed,
        onclick: () => { if (confirm(`Publicly claim Slayer and shoot ${p.name}?`)) { act('slay', { targetId: id }); closeSheet(); } } }, 'Slayer shot')) : null);
  m.classList.remove('hidden');
}
function closeSheet() { sheetFor = null; $('#sheet').classList.add('hidden'); }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

function endGame() { if (confirm('End this game for everyone and go back to the lobby?')) act('reset'); }

// ---------- night ----------
function renderNight() {
  const o = $('#night'); const body = o.querySelector('.nightBody');
  const nightish = S.phase === 'night';
  o.classList.toggle('hidden', !nightish);
  if (!nightish) return;
  const w = S.me.night;
  if (!w) {
    picks = [];
    body.className = 'nightBody';
    fill(body, h('h2', {}, `Night ${S.nightNum}`), h('div', {}, 'Close your eyes. Your phone will vibrate if you need to wake.'), h('div', { class: 'hint' }, 'Keep this screen face down.'),
      S.you === S.hostId ? h('button', { class: 'ghost', style: 'margin-top:40px', onclick: endGame }, 'Host: end game') : null);
    return;
  }
  if (w.stepId !== lastStepId) { lastStepId = w.stepId; picks = []; buzz(); }
  body.className = 'nightBody awake';
  const kids = [h('div', {}, 'Wake up'), h('h2', {}, w.title), h('div', {}, w.text)];
  if (w.stage === 'choose') {
    const opts = S.players.filter((p) => p.seat !== null && (w.choose.allowSelf || p.id !== S.you)).sort((a, b) => a.seat - b.seat);
    kids.push(h('div', {}, `Choose ${w.choose.count} player${w.choose.count > 1 ? 's' : ''}`),
      h('div', { class: 'pickList' }, opts.map((p) => h('button', {
        class: picks.includes(p.id) ? 'on' : '',
        onclick: () => {
          picks = picks.includes(p.id) ? picks.filter((x) => x !== p.id) : [...picks, p.id].slice(-w.choose.count);
          renderNight();
        },
      }, p.name + (p.alive ? '' : ' ☠')))),
      h('button', { class: 'primary', disabled: picks.length !== w.choose.count, onclick: () => act('choose', { stepId: w.stepId, targetIds: picks }) }, 'Confirm'));
  } else {
    kids.push(h('div', { class: 'info' }, w.info), h('button', { class: 'primary', onclick: () => act('done', { stepId: w.stepId }) }, 'Done, back to sleep'));
  }
  fill(body, ...kids);
}

function renderInbox() {
  const m = $('#inbox');
  const msg = S.phase !== 'night' && S.me.inbox;
  m.classList.toggle('hidden', !msg);
  if (msg) fill(m.querySelector('.sheetBody'), h('h3', { style: 'margin:0' }, 'Private message'), h('div', {}, msg),
    h('button', { class: 'primary', onclick: () => act('ackInbox') }, 'Got it'));
}
