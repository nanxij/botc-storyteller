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
let bluffPick = null;          // Spy's pick on the night screen

// Add ?p=2, ?p=3 … to the URL to play several seats from one browser (each gets its own saved session).
const KEY = 'botc' + (new URLSearchParams(location.search).get('p') || '');
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const session = () => read(KEY, null);                 // the table this tab is sitting at
const myGames = () => read(KEY + ':games', []);         // tables you can rejoin
function saveSession(r) {
  write(KEY, { code: r.code, token: r.token });
  write(KEY + ':games', [{ code: r.code, token: r.token, name: $('#name').value.trim() }, ...myGames().filter((g) => g.code !== r.code)].slice(0, 8));
}
function forget(code) {
  write(KEY + ':games', myGames().filter((g) => g.code !== code));
  if (session()?.code === code) localStorage.removeItem(KEY);
}

function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 2600); }
function act(type, args = {}) { socket.emit('action', { type, ...args }, (r) => r?.error && toast(r.error)); }
const P = (id) => S.players.find((p) => p.id === id);
const roleName = (id) => S.script.find((r) => r.id === id)?.name || id;

// ---------- connection & home ----------
// After a deploy the server's build changes: reload so this page runs the new code.
// The seat is saved, so the reload rejoins the game right where it was.
let build = null;
socket.on('build', (b) => { if (build && b !== build) location.reload(); build = b; });
let atTable = false; let leftCode = null; let openTables = [];
socket.on('connect', () => {
  const s = session();
  if (s) socket.emit('resume', s, (r) => { if (r.error) { forget(s.code); showHome(); } });
  else showHome();
});
socket.on('state', (st) => { if (st.code === leftCode) return; S = st; atTable = true; render(); });
socket.on('rooms', (list) => { openTables = list; renderHome(); });
socket.on('closed', ({ code, by }) => {
  forget(code); leftCode = code; showHome();
  toast(`${by} closed table ${code}`);
});

function showHome() {
  S = null; atTable = false; sheetFor = null; showRole = false;
  for (const x of ['#sheet', '#inbox', '#night', '#main']) $(x).classList.add('hidden');
  $('#join').classList.remove('hidden');
  socket.emit('home');
  renderHome();
}
function enter(r) { if (r.error) return toast(r.error); leftCode = null; saveSession(r); keepAwake(); }
const askName = () => { const n = $('#name').value.trim(); if (!n) { toast('Enter your name first'); $('#name').focus(); } return n; };
const joinTable = (code) => { const name = askName(); if (name) socket.emit('join', { name, code }, enter); };
const rejoin = (g) => socket.emit('resume', g, (r) => { if (r.error) { toast(r.error); forget(g.code); renderHome(); } else enter(r); });
$('#name').value = read('botcName', '');
$('#name').addEventListener('input', () => write('botcName', $('#name').value));
$('#create').onclick = () => { const name = askName(); if (name) socket.emit('create', { name }, enter); };
$('#joinBtn').onclick = () => joinTable($('#code').value);
$('#code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTable($('#code').value); });

const tableStatus = (t) => t.phase === 'lobby' ? `${t.seated} of ${t.seatCount} seats taken`
  : t.phase === 'over' ? 'Game over' : 'Game in progress';

function renderHome() {
  if (atTable) return;
  const mine = myGames();
  const live = new Map(openTables.map((t) => [t.code, t]));
  fill($('#mine'), mine.length ? [h('h2', {}, 'Your games'), h('ul', {}, mine.map((g) => {
    const t = live.get(g.code);
    return h('li', {}, h('span', { class: 'code' }, g.code),
      h('span', { class: 'meta' }, h('b', {}, t ? tableStatus(t) : 'Nobody at the table'), h('br'), `You played as ${g.name || 'yourself'}`),
      h('button', { onclick: () => rejoin(g) }, 'Rejoin'));
  }))] : null);
  const others = openTables.filter((t) => !mine.some((g) => g.code === t.code));
  fill($('#open'), h('h2', {}, 'Open tables'), others.length ? h('ul', {}, others.map((t) =>
    h('li', {}, h('span', { class: 'code' }, t.code),
      h('span', { class: 'meta' }, h('b', {}, `${t.host}'s table`), h('br'), tableStatus(t)),
      t.phase === 'lobby' ? h('button', { onclick: () => joinTable(t.code) }, 'Join') : null)))
    : h('div', { class: 'empty' }, 'No tables are open right now. Create one and share the code.'));
}

$('#leaveBtn').onclick = () => {
  if (!S) return;
  const lobby = S.phase === 'lobby';
  if (!confirm(lobby ? 'Leave this table?' : 'Leave this game? You keep your seat and can rejoin from the home screen.')) return;
  leftCode = S.code;
  if (lobby) forget(S.code); else localStorage.removeItem(KEY);
  socket.emit('leave', {}, () => showHome());
};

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
    lobby: 'Gathering', setup: 'Read your character', dusk: 'Night is falling', night: `Night ${S.nightNum}`, day: `Day ${S.dayNum}`, over: 'Game over',
  }[S.phase];
  renderDial();
  renderCircle();
  renderCenter();
  renderHost(isHost);
  renderRole();
  $('#hint').textContent = S.phase === 'lobby' ? 'Tap an empty seat to sit. Tap your seat again to stand up.'
    : S.phase === 'day' ? 'Tap a player to note their claim, nominate them, or claim Slayer.' : '';
  fill($('#log'), ...S.log.map((l) => h('li', { class: /^(Dawn|Night \d+ falls)/.test(l) ? 'dawn' : '' }, l)));
  fill($('#stLog'), ...(S.stLog ? [h('details', {}, h('summary', {}, 'Storyteller log'), h('div', { class: 'lines' }, S.stLog.join('\n')))] : []));
  renderNight();
  renderInbox();
  if (sheetFor) openSheet(sheetFor);
}

const seatAngle = (i, n) => -90 + (360 * i) / n;

// The town square is a clock face: one brass tick per seat, and a hand that
// swings to whoever is nominated.
let dialFor = 0;
function renderDial() {
  const n = S.seatCount; const svg = $('#dial');
  if (dialFor !== n) {
    dialFor = n;
    const ticks = []; const minors = [];
    for (let i = 0; i < n; i++) {
      const a = seatAngle(i, n) * Math.PI / 180;
      ticks.push(`<line class="tick" x1="${50 + 46 * Math.cos(a)}" y1="${50 + 46 * Math.sin(a)}" x2="${50 + 49 * Math.cos(a)}" y2="${50 + 49 * Math.sin(a)}"/>`);
      for (let k = 1; k < 4; k++) {
        const b = (seatAngle(i, n) + (360 / n) * k / 4) * Math.PI / 180;
        minors.push(`<line class="minor" x1="${50 + 47.5 * Math.cos(b)}" y1="${50 + 47.5 * Math.sin(b)}" x2="${50 + 49 * Math.cos(b)}" y2="${50 + 49 * Math.sin(b)}"/>`);
      }
    }
    svg.innerHTML = `<defs><radialGradient id="plateGrad" cx="50%" cy="42%" r="60%"><stop offset="0" stop-color="#3a0c10"/><stop offset=".75" stop-color="#1d0507"/><stop offset="1" stop-color="#120304"/></radialGradient></defs>
      <circle class="plate" cx="50" cy="50" r="49.5"/>
      <circle class="rim" cx="50" cy="50" r="49.5" stroke-width=".6"/>
      <circle class="rim" cx="50" cy="50" r="45.5" stroke-width=".3"/>
      <circle class="rim inner" cx="50" cy="50" r="24" stroke-width=".3"/>
      ${minors.join('')}${ticks.join('')}
      <g id="hand" class="idle"><path d="M47.6 26.5 L50 18.5 L52.4 26.5 Q50 25.4 47.6 26.5 Z"/></g>`;
  }
  const hand = svg.querySelector('#hand');
  const v = S.day?.vote; const c = v?.count;
  const target = c?.currentId || v?.nomineeId || S.day?.blockId;
  const p = target && P(target);
  hand.classList.toggle('sweeping', c?.stage === 'counting');
  if (!p) { hand.classList.add('idle'); return; }
  let a = seatAngle(p.seat, n) + 90;
  if (c?.stage === 'counting') { while (a < handAngle) a += 360; }          // keep going clockwise
  else { while (a - handAngle > 180) a -= 360; while (handAngle - a > 180) a += 360; }
  handAngle = a;
  hand.style.transform = `rotate(${a}deg)`;
  hand.classList.remove('idle');
}
let handAngle = 0;

function renderCircle() {
  const c = $('#circle');
  const n = S.seatCount;
  c.style.setProperty('--tok', Math.min(19.5, 235 / n) + '%');
  const vote = S.day?.vote;
  const kids = [];
  for (let i = 0; i < n; i++) {
    const a = seatAngle(i, n) * Math.PI / 180;
    const p = S.players.find((q) => q.seat === i);
    const style = `left:${50 + 37 * Math.cos(a)}%;top:${50 + 37 * Math.sin(a)}%`;
    if (!p) {
      kids.push(h('button', { class: 'seat empty', style, 'aria-label': `Seat ${i + 1}, empty`, onclick: () => S.phase === 'lobby' && act('seat', { seat: i }) }, S.phase === 'lobby' ? 'Sit here' : ''));
      continue;
    }
    const rv = S.reveal?.find((r) => r.id === p.id);
    const cls = ['seat', p.id === S.you && 'me', !p.alive && 'dead', !p.connected && 'offline',
      S.day?.blockId === p.id && 'block', vote?.nomineeId === p.id && 'nominee', rv && (rv.evil ? 'revealEvil' : 'revealGood'),
      vote?.count?.counted.includes(p.id) && 'counted', vote?.count?.currentId === p.id && 'current'].filter(Boolean).join(' ');
    const claimId = rv ? rv.role : S.notes[p.id];
    const claimRole = claimId && S.script.find((r) => r.id === claimId);
    const badges = [S.phase === 'setup' && p.ready && '✓', vote?.hands.includes(p.id) && '✋', !p.alive && p.ghostVote && '◌', S.day?.nominators.includes(p.id) && '⚑'].filter(Boolean).join(' ');
    kids.push(h('button', { class: cls, style, onclick: () => onSeat(p, i) },
      h('span', { class: 'nm' }, p.name),
      h('span', { class: 'claim ' + (claimRole?.type || '') }, claimRole?.name || ''),
      h('span', { class: 'badges' }, badges)));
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
    kids.push(h('div', { class: 'quiet' }, 'Share this code'), h('div', { class: 'big' }, S.code), h('div', {}, `${seated} of ${S.seatCount} seats taken`));
  } else if (S.phase === 'day') {
    const d = S.day; const v = d.vote;
    if (v) {
      const c = v.count;
      const mine = v.hands.includes(S.you);
      const locked = c?.stage === 'counting' && c.passed.includes(S.you);
      const canVote = S.me.seat !== null && (S.me.alive || S.me.ghostVote || mine) && !locked;
      const need = Math.max(d.needed, d.highVotes ? d.highVotes + 1 : 0);
      kids.push(h('div', { class: 'quiet' }, `${P(v.nominatorId).name} nominates`), h('div', { class: 'who' }, P(v.nomineeId).name));
      if (c?.stage === 'countdown') kids.push(h('div', { class: 'countdown', key: c.n }, String(c.n)));
      else if (c) kids.push(h('div', { class: 'tally' }, `${c.counted.length} vote${c.counted.length === 1 ? '' : 's'}, ${need} needed`));
      else kids.push(h('div', { class: 'tally' }, `${v.hands.length} hand${v.hands.length === 1 ? '' : 's'} up, ${need} needed`),
        h('div', { class: 'quiet' }, 'Waiting for the host to start the count'));
      if (locked) kids.push(h('div', { class: 'quiet' }, c.counted.includes(S.you) ? 'Your vote was counted' : 'The hand has passed you'));
      else if (canVote) kids.push(h('button', { class: mine ? 'primary' : '', onclick: () => act('hand', { up: !mine }) }, mine ? 'Lower my hand' : 'Raise my hand'));
      if (!S.me.alive && S.me.ghostVote && !locked) kids.push(h('div', { class: 'quiet' }, 'Voting spends your ghost vote'));
    } else {
      if (d.over) kids.push(h('div', { class: 'quiet' }, 'Executed today'), h('div', { class: 'who' }, P(d.executedId).name), h('div', { class: 'quiet' }, 'The day is over. Night falls in a moment.'));
      else if (d.blockId) kids.push(h('div', { class: 'quiet' }, 'About to die'), h('div', { class: 'who' }, P(d.blockId).name), h('div', {}, `${d.highVotes} votes`));
      else kids.push(h('div', { class: 'who' }, `Day ${S.dayNum}`), h('div', { class: 'quiet' }, 'Nominations are open'));
      const alive = S.players.filter((p) => p.seat !== null && p.alive).length;
      kids.push(h('div', { class: 'quiet' }, `${alive} alive, ${d.needed} votes to execute`));
    }
  } else if (S.phase === 'over') {
    kids.push(h('h2', { class: 'winner ' + (S.winner === 'good' ? 'team-good' : 'team-evil') }, `${S.winner === 'good' ? 'Good' : 'Evil'} wins`), h('div', { class: 'quiet' }, S.reason));
  } else if (S.phase === 'setup' || S.phase === 'dusk') {
    const seated = S.players.filter((p) => p.seat !== null);
    const ready = seated.filter((p) => p.ready).length;
    kids.push(h('div', { class: 'who' }, 'Dusk'),
      S.phase === 'dusk' ? h('div', { class: 'quiet' }, 'Close your eyes. Night is falling.')
        : h('div', { class: 'tally' }, `${ready} of ${seated.length} ready`),
      S.phase === 'setup' && S.me.seat !== null ? h('button', { class: S.me.ready ? '' : 'primary', onclick: () => act('ready', { on: !S.me.ready }) },
        S.me.ready ? 'Not ready yet' : "I'm ready") : null);
  }
  fill(c, ...kids);
}

function renderHost(isHost) {
  const c = $('#hostControls'); const kids = [];
  if (isHost && S.phase === 'lobby') {
    kids.push(h('button', { onclick: () => act('seats', { n: S.seatCount - 1 }), disabled: S.seatCount <= 5, 'aria-label': 'Remove a seat' }, 'Fewer seats'),
      h('button', { onclick: () => act('seats', { n: S.seatCount + 1 }), disabled: S.seatCount >= 15, 'aria-label': 'Add a seat' }, 'More seats'),
      h('button', { class: 'primary', onclick: () => act('start') }, `Start with ${S.seatCount}`));
  } else if (isHost && S.phase === 'setup') {
    kids.push(h('button', { onclick: () => confirm('Start the night without waiting for everyone to be ready?') && act('forceNight') }, 'Start the night now'));
  } else if (isHost && S.phase === 'day' && S.day.over) {
    kids.push(h('div', { class: 'hint' }, 'Night falls in a moment…'));
  } else if (isHost && S.phase === 'day') {
    if (S.day.vote?.count) kids.push(h('div', { class: 'hint' }, 'Counting…'));
    else if (S.day.vote) kids.push(h('button', { class: 'primary', onclick: () => act('startCount') }, 'Start the count'));
    else kids.push(h('button', { class: 'primary', onclick: () => confirm('End the day? Whoever is about to die will be executed.') && act('endDay') }, 'End the day'));
  } else if (S.phase === 'lobby') kids.push(h('div', { class: 'hint' }, 'The host starts the game once every seat is taken.'));
  if (isHost && S.phase === 'over') kids.push(h('button', { class: 'primary', onclick: () => act('reset') }, 'New game, same seats'));
  else if (isHost && S.phase !== 'lobby') kids.push(h('button', { class: 'ghost', onclick: endGame }, 'End game'));
  if (isHost) kids.push(h('button', { class: 'ghost', onclick: closeTable }, 'Close table'));
  fill(c, ...kids);
}

const TYPE_NAME = { townsfolk: 'Townsfolk', outsider: 'Outsider', minion: 'Minion', demon: 'Demon' };
function renderRole() {
  const r = S.me.role;
  $('#roleBtn').classList.toggle('hidden', !r || S.phase === 'setup' || S.phase === 'dusk');
  $('#roleBtn').textContent = showRole ? 'Hide my character' : 'Show my character';
  $('#roleBtn').onclick = () => { showRole = !showRole; render(); };
  const card = $('#roleCard');
  const open = r && (showRole || S.phase === 'setup' || S.phase === 'dusk');
  card.classList.toggle('hidden', !open);
  if (!open) return;
  const team = S.me.team;
  fill(card,
    h('div', { class: `medal team-${team}` }, r.name[0]),
    h('h2', {}, r.name),
    h('div', { class: `kind team-${team}` }, `${team === 'good' ? 'A good' : 'An evil'} ${TYPE_NAME[r.type]}`),
    h('p', { class: 'ability' }, r.ability),
    S.me.team === 'evil' ? h('p', { class: 'hint', style: 'text-align:left' }, S.me.bluff ? `You are bluffing ${roleName(S.me.bluff)}. You confirm it each night.` : 'You confirm your bluff each night.') : null,
    r.id === 'butler' ? h('p', { class: 'hint', style: 'text-align:left' }, 'Raise your hand only if your master raises theirs.') : null,
    S.me.history.length ? h('ul', { class: 'history' }, S.me.history.map((x) => h('li', {}, x))) : null);
}

// ---------- player sheet (claims, nominate, slayer) ----------
function openSheet(id) {
  const p = P(id); const m = $('#sheet'); const body = m.querySelector('.sheetBody');
  if (!p || S.phase === 'lobby') { closeSheet(); return; }
  const claim = S.notes[id] || '';
  const GROUP = { townsfolk: 'Townsfolk', outsider: 'Outsiders', minion: 'Minions', demon: 'Demon' };
  const groups = Object.keys(GROUP).map((t) => [
    h('div', { class: 'grp' }, GROUP[t]),
    h('div', { class: 'roles ' + t }, S.script.filter((r) => r.type === t).map((r) =>
      h('button', { class: r.id === claim ? 'on' : '', onclick: () => { act('note', { targetId: id, claim: r.id === claim ? '' : r.id }); closeSheet(); } }, r.name))),
  ]);
  const d = S.day;
  const canNom = d && !d.over && !d.vote && S.me.alive && S.me.seat !== null && !d.nominators.includes(S.you) && !d.nominees.includes(id);
  fill(body,
    h('div', { class: 'sheetHead' },
      h('h3', {}, p.name + (p.id === S.you ? ' (you)' : '') + (p.alive ? '' : ', dead')), h('button', { class: 'ghost', onclick: closeSheet }, 'Close')),
    h('div', { class: 'hint', style: 'text-align:left' }, claim ? 'Tap their claim again to clear it. Only you see these notes.' : 'What are they claiming? Only you see these notes.'),
    ...groups.flat(),
    S.phase === 'day' ? h('div', { class: 'actions' },
      h('button', { class: 'primary', disabled: !canNom, onclick: () => { act('nominate', { targetId: id }); closeSheet(); } }, `Nominate ${p.name}`),
      h('button', { disabled: !S.me.alive || S.me.slayClaimed,
        onclick: () => { if (confirm(`Publicly claim Slayer and shoot ${p.name}?`)) { act('slay', { targetId: id }); closeSheet(); } } }, 'Slayer shot')) : null);
  m.classList.remove('hidden');
}
function closeSheet() { sheetFor = null; $('#sheet').classList.add('hidden'); }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

function closeTable() {
  if (!confirm('Close this table? Everyone is sent back to the home screen and the table is gone.')) return;
  const code = S.code;
  socket.emit('close', {}, (r) => { if (r?.error) return toast(r.error); forget(code); leftCode = code; showHome(); });
}
function endGame() { if (confirm('End this game for everyone and go back to the lobby?')) act('reset'); }

// ---------- night ----------
function renderNight() {
  const o = $('#night'); const body = o.querySelector('.nightBody');
  const isNight = S.phase === 'night';
  o.classList.toggle('hidden', !isNight);
  if (!isNight) return;
  const w = S.me.night;
  o.classList.toggle('awake', !!w);
  if (!w) {
    picks = [];
    body.className = 'nightBody';
    fill(body, h('h2', {}, `Night ${S.nightNum}`), h('div', {}, 'Close your eyes. Your phone will buzz if you need to wake.'), h('div', { class: 'quiet' }, 'Keep this screen face down.'),
      S.you === S.hostId ? h('button', { class: 'ghost', style: 'margin-top:48px', onclick: endGame }, 'End game') : null);
    return;
  }
  if (w.stepId !== lastStepId) { lastStepId = w.stepId; picks = []; bluffPick = w.bluff ? w.bluff.current : null; buzz(); }
  body.className = 'nightBody awake';
  const kids = [h('div', { class: 'wake' }, 'Wake, quietly'), h('h2', {}, w.title), h('div', { class: 'ability' }, w.text)];
  if (w.stage === 'choose') {
    const opts = S.players.filter((p) => p.seat !== null && (w.choose.allowSelf || p.id !== S.you)).sort((a, b) => a.seat - b.seat);
    kids.push(h('div', {}, `Choose ${w.choose.count === 1 ? 'a player' : `${w.choose.count} players`}`),
      h('div', { class: 'pickList' }, opts.map((p) => h('button', {
        class: picks.includes(p.id) ? 'on' : '',
        onclick: () => {
          picks = picks.includes(p.id) ? picks.filter((x) => x !== p.id) : [...picks, p.id].slice(-w.choose.count);
          renderNight();
        },
      }, p.name + (p.alive ? '' : ' (dead)')))),
      h('button', { class: 'primary', disabled: picks.length !== w.choose.count, onclick: () => act('choose', { stepId: w.stepId, targetIds: picks }) }, 'Confirm'));
  } else {
    kids.push(h('div', { class: 'info' }, w.info));
    if (w.bluff) {
      const grid = (t) => h('div', { class: 'roles ' + t }, w.bluff.options.filter((id) => S.script.find((r) => r.id === id).type === t).map((id) =>
        h('button', { class: bluffPick === id ? 'on' : '', onclick: () => { bluffPick = id; renderNight(); } }, roleName(id))));
      kids.push(h('div', {}, 'Which good character are you claiming?'),
        h('div', { class: 'grp' }, 'Townsfolk'), grid('townsfolk'), h('div', { class: 'grp' }, 'Outsiders'), grid('outsider'),
        h('button', { class: bluffPick === '' ? 'primary' : '', onclick: () => { bluffPick = ''; renderNight(); } }, 'Undecided'));
    }
    kids.push(h('button', { class: 'primary', onclick: () => act('done', { stepId: w.stepId, ...(w.bluff ? { bluff: bluffPick } : {}) }) },
      w.bluff ? 'Confirm and sleep' : 'Done, back to sleep'));
  }
  fill(body, ...kids);
}

function renderInbox() {
  const m = $('#inbox');
  const msg = S.phase !== 'night' && S.me.inbox;
  m.classList.toggle('hidden', !msg);
  if (msg) fill(m.querySelector('.sheetBody'), h('h3', {}, 'For your eyes only'), h('div', {}, msg),
    h('button', { class: 'primary', onclick: () => act('ackInbox') }, 'Got it'));
}
