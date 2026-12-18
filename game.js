'use strict';
const crypto = require('crypto');
const { ROLES, DIST, FIRST_NIGHT, OTHER_NIGHTS } = require('./roles');

// ---- timing (ms). FAST=1 shrinks everything for automated tests. ----
const FAST = process.env.FAST === '1';
const T = FAST
  ? { reveal: 30, gapMin: 5, gapMax: 20, act: 3000, done: 3000, countdown: 3, sweep: 2, afterExecution: 5 }
  : { reveal: 15000, gapMin: 5000, gapMax: 10000, act: 90000, done: 60000, countdown: 1000, sweep: 900, afterExecution: 4000 };
// gapMin/gapMax: random pause before the first wake, between wakes, and before dawn.

// Storyteller tendencies
const MISREGISTER = 0.35;  // chance the Recluse registers as evil on a given check
// The Spy lies most of the time: as the good character they confirmed they are bluffing
// each night, else a consistent good alias; now and then as another Minion.
const SPY_AS_GOOD = 0.85, SPY_AS_OTHER_MINION = 0.10, SPY_TRIGGERS_VIRGIN = 0.95;
// How often false info for a drunk or poisoned player is shaped to fit the evil team's bluffs.
const FIT_BLUFFS = 0.8;
const MAYOR_BOUNCE = 0.5;  // chance a demon kill on a sober Mayor bounces

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const byType = (t) => Object.keys(ROLES).filter((k) => ROLES[k].type === t);
const rname = (r) => ROLES[r].name;
const names = (ps) => ps.map((p) => p.name).join(', ');
// A believable wrong number: one step from the truth (0 -> 1, otherwise down by one),
// never above what the table could actually produce.
const nearbyWrong = (truth, max) => {
  if (max <= 0) return 0;
  const n = truth === 0 ? 1 : truth - 1;
  return Math.min(n, max);
};

// ---------------- Night ability handlers ----------------
// Each handler either has info(g, actor) -> string, or choose + resolve(g, actor, targets) -> string.
const H = {
  minioninfo: {
    title: 'Minion info',
    bluff: true,
    info(g, a) {
      const others = g.minions().filter((m) => m !== a);
      return `You are evil. The Demon is ${g.demon().name}.` + (others.length ? `\nYour fellow Minions: ${names(others)}.` : '');
    },
  },
  demoninfo: {
    title: 'Demon info',
    bluff: true,
    info(g) {
      return `Your Minions: ${names(g.minions())}.\nThese characters are not in play (safe bluffs): ${g.bluffs.map(rname).join(', ')}.`;
    },
  },
  evilbluffs: {
    title: 'Your bluff',
    text: 'Tell the storyteller which good character you are claiming, so the town\'s information can back you up.',
    bluff: true,
    info(g, a) {
      // Teammates' bluffs, only where the evil team already knows each other (7+ players).
      if (g.seated().length < 7) return 'Pick the character you are claiming, or Undecided.';
      const mates = g.seated().filter((p) => p.evil && p !== a);
      return 'Your team is claiming:\n' + mates.map((m) => `${m.name}${m.alive ? '' : ' (dead)'}: ${m.bluff ? rname(m.bluff) : 'undecided'}`).join('\n');
    },
  },
  poisoner: {
    choose: { count: 1, allowSelf: true },
    resolve(g, a, [t]) { t.poisoned = true; return `${t.name} is poisoned tonight and tomorrow.`; },
  },
  monk: {
    choose: { count: 1, allowSelf: false },
    resolve(g, a, [t]) { if (!g.droisoned(a)) t.protected = true; return `${t.name} is safe from the Demon tonight.`; },
  },
  imp: {
    choose: { count: 1, allowSelf: true },
    resolve(g, a, [t]) { g.impKill(a, t); return t === a ? 'You chose yourself.' : `You chose ${t.name}.`; },
  },
  washerwoman: { info: (g, a) => g.pingInfo(a, 'townsfolk') },
  librarian: { info: (g, a) => g.pingInfo(a, 'outsider') },
  investigator: { info: (g, a) => g.pingInfo(a, 'minion') },
  chef: {
    info(g, a) {
      const s = g.seated();
      const evil = s.map((p) => g.reg(p).evil);
      let pairs = 0;
      for (let i = 0; i < s.length; i++) if (evil[i] && evil[(i + 1) % s.length]) pairs++;
      // Most pairs possible = evil players - 1 (all sitting together).
      if (g.droisoned(a)) pairs = nearbyWrong(pairs, s.filter((p) => p.evil).length - 1);
      return `There ${pairs === 1 ? 'is 1 pair' : `are ${pairs} pairs`} of evil players.`;
    },
  },
  empath: {
    info(g, a) {
      const ns = g.aliveNeighbours(a);
      let n = ns.filter((p) => g.reg(p).evil).length;
      if (g.droisoned(a)) n = nearbyWrong(n, Math.min(ns.length, g.alive().filter((p) => p.evil).length));
      return `${n} of your alive neighbours ${n === 1 ? 'is' : 'are'} evil.`;
    },
  },
  fortuneteller: {
    choose: { count: 2, allowSelf: true },
    resolve(g, a, ts) {
      let yes = ts.some((t) => t === g.redHerring || g.reg(t).type === 'demon');
      if (g.droisoned(a)) yes = ts.some((t) => t.role === 'imp') ? Math.random() > FIT_BLUFFS : Math.random() < 0.5;
      return `${names(ts)}: ${yes ? 'YES, one of them is the Demon.' : 'NO, neither is the Demon.'}`;
    },
  },
  undertaker: {
    info(g, a) {
      const e = g.executedLastDay;
      const r = g.droisoned(a) ? g.falseCharacter(e) : g.reg(e).role;
      return `${e.name}, executed today, was the ${rname(r)}.`;
    },
  },
  ravenkeeper: {
    text: 'You died tonight. Choose a player to learn their character.',
    choose: { count: 1, allowSelf: true },
    resolve(g, a, [t]) {
      const r = g.droisoned(a) ? g.falseCharacter(t) : g.reg(t).role;
      return `${t.name} is the ${rname(r)}.`;
    },
  },
  butler: {
    choose: { count: 1, allowSelf: false },
    resolve(g, a, [t]) { g.butlerMaster = t; return `Your master is ${t.name}. Tomorrow, only vote if they vote too.`; },
  },
  spy: {
    info(g) {
      return 'The Grimoire:\n' + g.seated().map((s) =>
        `${s.seat + 1}. ${s.name}: ${rname(s.role)}` +
        (s.role === 'drunk' ? ` (thinks ${rname(s.shownRole)})` : '') +
        (!s.alive ? ' [dead]' : '') + (s.poisoned ? ' [poisoned]' : '') +
        (s.protected ? ' [protected]' : '') + (s === g.redHerring ? ' [red herring]' : '')).join('\n') +
        `\nBluffs given to the Demon: ${g.bluffs.map(rname).join(', ')}`;
    },
  },
};

class Game {
  constructor(code, onChange) {
    Object.assign(this, {
      code, onChange, players: [], hostId: null, seatCount: 7, phase: 'lobby',
      nightNum: 0, dayNum: 0, log: [], stLog: [], notes: {}, pending: new Map(), day: null,
      winner: null, reason: '', virginSpent: false, slayerSpent: false, slayClaims: new Set(),
      executedLastDay: null, killedTonight: [], runToken: null, bluffs: [], redHerring: null, butlerMaster: null,
    });
  }

  changed() { this.onChange(this); }

  // The host closed the table: stop every timer so nothing fires afterwards.
  dispose() {
    this.closed = true;
    this.onChange = () => {};
    clearTimeout(this.setupTimer);
    clearTimeout(this.day?.endTimer);
    for (const e of this.pending.values()) clearTimeout(e.timer);
    this.pending.clear();
    this.runToken = null;
    this.day = null;
    this.phase = 'closed';
  }
  addLog(msg) { this.log.push(msg); }

  // ---------- players & lobby ----------
  addPlayer(name) {
    name = String(name || '').trim().slice(0, 20);
    if (!name) throw new Error('Enter a name');
    if (this.phase !== 'lobby') throw new Error('That game has already started');
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new Error('That name is taken');
    const p = {
      id: crypto.randomUUID().slice(0, 8), token: crypto.randomUUID(), name, seat: null, connected: false,
      role: null, shownRole: null, evil: false, alive: true, ghostVote: true, poisoned: false, protected: false,
      diedNight: null, killedByDemon: false, inbox: [], history: [],
    };
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    return p;
  }
  // Leaving a table. In the lobby the player is removed; mid-game they keep their seat
  // (and can rejoin), but the host role passes to someone who is still here.
  leave(p) {
    if (this.phase === 'lobby') {
      this.players = this.players.filter((q) => q !== p);
      for (const k of Object.keys(this.notes)) delete this.notes[k][p.id];
      delete this.notes[p.id];
    } else {
      p.connected = false; p.socketId = null;
    }
    if (this.hostId === p.id) this.passHost();
    this.changed();
  }
  passHost() {
    const next = this.players.find((q) => q.connected && q.id !== this.hostId && q.seat !== null) ||
      this.players.find((q) => q.connected && q.id !== this.hostId);
    if (next) { this.hostId = next.id; this.addLog(`${next.name} is now the host.`); }
  }
  summary() {
    const host = this.byId(this.hostId);
    return { code: this.code, host: host?.name || '', phase: this.phase, seated: this.seated().length,
      seatCount: this.seatCount, here: this.players.filter((p) => p.connected).length };
  }

  byId(id) { return this.players.find((p) => p.id === id); }
  byToken(t) { return this.players.find((p) => p.token === t); }
  seated() { return this.players.filter((p) => p.seat !== null).sort((a, b) => a.seat - b.seat); }
  alive() { return this.seated().filter((p) => p.alive); }
  minions() { return this.seated().filter((p) => ROLES[p.role].type === 'minion'); }
  demon() { return this.seated().find((p) => p.role === 'imp' && p.alive); }
  droisoned(p) { return p.role === 'drunk' || p.poisoned; }

  handle(pid, type, a = {}) {
    const p = this.byId(pid);
    if (!p) throw new Error('Unknown player');
    const host = () => { if (pid !== this.hostId) throw new Error('Only the host can do that'); };
    switch (type) {
      case 'seat': return this.claimSeat(p, a.seat);
      case 'seats': host(); return this.setSeats(a.n);
      case 'start': host(); return this.start();
      case 'note': return this.setNote(p, a.targetId, a.claim);
      case 'nominate': return this.nominate(p, this.byId(a.targetId));
      case 'hand': return this.hand(p, !!a.up);
      case 'startCount': host(); return this.startCount();
      case 'slay': return this.slay(p, this.byId(a.targetId));
      case 'endDay': host(); return this.endDay();
      case 'choose': return this.choose(p, a.stepId, a.targetIds);
      case 'done': return this.done(p, a.stepId, a.bluff);
      case 'reset': host(); return this.reset();
      case 'ready': return this.ready(p, a.on !== false);
      case 'forceNight': host(); if (this.phase !== 'setup') throw new Error('Not waiting on anyone'); return this.beginNight();
      case 'ackInbox': p.inbox.shift(); return this.changed();
      default: throw new Error('Unknown action');
    }
  }

  claimSeat(p, seat) {
    if (this.phase !== 'lobby') throw new Error('Seats are locked once the game starts');
    seat = Number(seat);
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.seatCount) throw new Error('Bad seat');
    const holder = this.players.find((q) => q.seat === seat);
    if (holder && holder !== p) throw new Error('That seat is taken');
    p.seat = holder === p ? null : seat; // tap your own seat to stand up
    this.changed();
  }

  setSeats(n) {
    if (this.phase !== 'lobby') throw new Error('Game already started');
    n = Number(n);
    if (!DIST[n]) throw new Error('Trouble Brewing needs 5–15 players');
    this.seatCount = n;
    for (const p of this.players) if (p.seat !== null && p.seat >= n) p.seat = null;
    this.changed();
  }

  setNote(p, targetId, claim) {
    if (!this.byId(targetId)) throw new Error('Unknown player');
    if (claim && !ROLES[claim]) throw new Error('Not a Trouble Brewing character');
    const mine = (this.notes[p.id] ||= {});
    if (claim) mine[targetId] = claim; else delete mine[targetId];
    this.changed();
  }

  // ---------- setup ----------
  start() {
    if (this.phase !== 'lobby') throw new Error('Already started');
    const s = this.seated();
    if (s.length !== this.seatCount) throw new Error(`Fill all ${this.seatCount} seats first`);
    let [nT, nO, nM] = DIST[s.length];
    const minions = shuffle(byType('minion')).slice(0, nM);
    if (minions.includes('baron')) { nO += 2; nT -= 2; }
    const outsiders = shuffle(byType('outsider')).slice(0, nO);
    const towns = shuffle(byType('townsfolk')).slice(0, nT);
    const bag = shuffle([...towns, ...outsiders, ...minions, 'imp']);
    const notInPlay = byType('townsfolk').filter((r) => !towns.includes(r));
    const drunkFake = pick(notInPlay);
    this.bluffs = shuffle(notInPlay.filter((r) => r !== drunkFake)).slice(0, 3);
    s.forEach((p, i) => {
      p.role = bag[i];
      p.shownRole = p.role === 'drunk' ? drunkFake : p.role;
      p.evil = ['minion', 'demon'].includes(ROLES[p.role].type);
    });
    this.redHerring = pick(s.filter((p) => !p.evil));
    const freeOutsiders = ['saint', 'drunk'].filter((r) => !bag.includes(r));
    this.spyAlias = freeOutsiders.length && Math.random() < 0.35 ? pick(freeOutsiders) : pick(notInPlay);
    for (const p of this.players) p.ready = false;
    this.stLog.push(`Setup: ${s.map((p) => `${p.name}=${rname(p.role)}${p.role === 'drunk' ? ` (thinks ${rname(p.shownRole)})` : ''}`).join(', ')}`);
    this.stLog.push(`Red herring: ${this.redHerring.name}. Bluffs: ${this.bluffs.map(rname).join(', ')}` +
      (bag.includes('spy') ? `. Spy's default alias: ${rname(this.spyAlias)}` : ''));
    this.phase = 'setup';
    this.addLog('The game has begun. Read your character, then press Ready.');
    this.changed();
  }

  // Night 1 starts once every seated player is ready, or when the host says so.
  ready(p, on) {
    if (this.phase !== 'setup') throw new Error('Nothing to get ready for');
    if (p.seat === null) throw new Error('Spectators do not need to be ready');
    p.ready = on;
    this.changed();
    if (this.seated().every((q) => q.ready)) this.beginNight();
  }
  beginNight() {
    if (this.phase !== 'setup') return;
    this.phase = 'dusk';               // block double starts
    this.addLog('Everyone is ready.');
    this.setupTimer = setTimeout(() => { this.phase = 'setup'; this.runNight(); }, FAST ? 5 : 1500);
    this.changed();
  }

  // ---------- night ----------
  async runNight() {
    if (this.winner || this.phase === 'lobby') return;
    for (const p of this.players) p.ready = false;
    this.phase = 'night';
    this.nightNum++;
    this.day = null;
    for (const p of this.players) { p.poisoned = false; p.protected = false; }
    this.butlerMaster = null;
    this.killedTonight = [];
    this.addLog(`Night ${this.nightNum} falls.`);
    this.changed();
    const token = (this.runToken = {});
    const live = () => this.phase === 'night' && this.runToken === token;
    const order = this.nightNum === 1 ? FIRST_NIGHT : OTHER_NIGHTS;
    // Only characters that actually wake take time. Every wake is preceded by a
    // random pause, and another random pause comes before dawn.
    for (const step of order) {
      if (!live()) return;
      const actors = this.actorsFor(step);
      if (!actors.length) continue;
      await sleep(rand(T.gapMin, T.gapMax));
      if (!live()) return;
      await Promise.all(actors.map((a) => this.wake(a, step)));
    }
    await sleep(rand(T.gapMin, T.gapMax));
    if (live()) this.dawn();
  }

  actorsFor(role) {
    const s = this.seated();
    if (role === 'minioninfo') return s.length >= 7 ? this.minions().filter((p) => p.alive) : [];
    if (role === 'demoninfo') return s.length >= 7 ? s.filter((p) => p.role === 'imp' && p.alive) : [];
    if (role === 'ravenkeeper') return s.filter((p) => p.shownRole === 'ravenkeeper' && p.diedNight === this.nightNum && p.killedByDemon);
    if (role === 'undertaker' && !this.executedLastDay) return [];
    if (role === 'evilbluffs') return s.filter((p) => p.alive && p.evil && p.bluffAsked !== this.nightNum);
    return s.filter((p) => p.alive && p.shownRole === role); // the Drunk wakes as the role they think they are
  }

  wake(a, role) {
    return new Promise((resolve) => {
      const h = H[role];
      const title = h.title || rname(role);
      const e = {
        stepId: crypto.randomUUID(), title, text: h.text || ROLES[role]?.ability || '',
        stage: h.choose ? 'choose' : 'info', choose: h.choose || null, info: null, timer: null,
      };
      const record = () => {
        this.stLog.push(`N${this.nightNum} ${title} — ${a.name}${a.role === 'drunk' ? ' (Drunk)' : ''}${a.poisoned ? ' (poisoned)' : ''}: ${e.info.replace(/\n/g, ' | ')}`);
        a.history.push(`Night ${this.nightNum} · ${title}: ${e.info}`);
      };
      e.done = () => { clearTimeout(e.timer); if (this.pending.get(a.id) === e) this.pending.delete(a.id); this.changed(); resolve(); };
      e.finishChoose = (targets) => {
        if (e.stage !== 'choose') return;
        clearTimeout(e.timer);
        e.info = h.resolve(this, a, targets);
        e.stage = 'info';
        record();
        e.timer = setTimeout(e.done, T.done);
        this.changed();
      };
      if (h.bluff) { e.bluff = { options: [...byType('townsfolk'), ...byType('outsider')], current: a.bluff || '' }; a.bluffAsked = this.nightNum; }
      if (e.stage === 'info') { e.info = h.info(this, a); record(); e.timer = setTimeout(e.done, T.done); }
      else e.timer = setTimeout(() => e.finishChoose(shuffle(this.validTargets(a, e.choose)).slice(0, e.choose.count)), T.act);
      this.pending.set(a.id, e);
      this.changed();
    });
  }

  validTargets(a, c) { return this.seated().filter((p) => c.allowSelf || p !== a); }

  choose(p, stepId, ids) {
    const e = this.pending.get(p.id);
    if (!e || e.stepId !== stepId || e.stage !== 'choose') throw new Error('Nothing to choose right now');
    if (!Array.isArray(ids) || ids.length !== e.choose.count || new Set(ids).size !== ids.length) throw new Error(`Choose ${e.choose.count} player(s)`);
    const valid = this.validTargets(p, e.choose);
    const ts = ids.map((id) => valid.find((v) => v.id === id));
    if (ts.some((t) => !t)) throw new Error('Invalid choice');
    e.finishChoose(ts);
  }

  done(p, stepId, bluff) {
    const e = this.pending.get(p.id);
    if (!e || e.stepId !== stepId || e.stage !== 'info') throw new Error('Nothing to finish');
    if (e.bluff && bluff !== undefined) {
      if (bluff && !e.bluff.options.includes(bluff)) throw new Error('Pick a good character, or Undecided');
      p.bluff = bluff || null;
      this.stLog.push(`N${this.nightNum} ${p.name} (${rname(p.role)}) is bluffing: ${bluff ? rname(bluff) : 'undecided'}`);
    }
    e.done();
  }

  // How a player registers for one check (Spy and Recluse may lie).
  reg(p) {
    if (p.role === 'spy' && !this.droisoned(p)) {
      const x = Math.random();
      if (x < SPY_AS_GOOD) { const r = this.spyGoodAlias(p); return { evil: false, type: ROLES[r].type, role: r }; }
      if (x < SPY_AS_GOOD + SPY_AS_OTHER_MINION) return { evil: true, type: 'minion', role: pick(byType('minion').filter((m) => m !== 'spy')) };
    }
    if (p.role === 'recluse' && !this.droisoned(p) && Math.random() < MISREGISTER) {
      const r = Math.random() < 0.7 ? pick(byType('minion')) : 'imp';
      return { evil: true, type: ROLES[r].type, role: r };
    }
    return { evil: p.evil, type: ROLES[p.role].type, role: p.role };
  }

  spyGoodAlias(p) { return p.bluff || this.spyAlias; } // the Spy's confirmed bluff

  // The character a drunk or poisoned info role is told for player t: usually the evil
  // player's own bluff, otherwise any character other than the true one.
  falseCharacter(t) {
    if (t.evil && t.bluff && Math.random() < FIT_BLUFFS) return t.bluff;
    return pick(Object.keys(ROLES).filter((x) => x !== t.role && x !== this.reg(t).role));
  }

  pingInfo(a, type) {
    const others = this.seated().filter((p) => p !== a);
    const pair = (x) => shuffle([x, pick(others.filter((o) => o !== x))]);
    if (this.droisoned(a)) {
      const backing = others.filter((p) => p.evil && p.bluff && ROLES[p.bluff].type === type);
      if (backing.length && Math.random() < FIT_BLUFFS) {
        const liar = pick(backing); const [x, y] = pair(liar);
        return `One of ${x.name} or ${y.name} is the ${rname(liar.bluff)}.`;
      }
      const good = others.filter((p) => !p.evil);
      if (type === 'minion' && good.length >= 2 && Math.random() < FIT_BLUFFS) {
        const [x, y] = shuffle(good);
        return `One of ${x.name} or ${y.name} is the ${rname(pick(byType('minion')))}.`;
      }
      if (type === 'outsider' && Math.random() < 0.25) return 'There are zero Outsiders in play.';
      const [x, y] = shuffle(others);
      return `One of ${x.name} or ${y.name} is the ${rname(pick(byType(type)))}.`;
    }
    let c = others.map((p) => ({ p, r: this.reg(p) })).filter((x) => x.r.type === type);
    if (!c.length) c = others.map((p) => ({ p, r: { role: p.role, type: ROLES[p.role].type } })).filter((x) => x.r.type === type);
    if (!c.length) return type === 'outsider' ? 'There are zero Outsiders in play.' : `No ${type} could be shown.`;
    const ch = pick(c);
    const [x, y] = pair(ch.p);
    return `One of ${x.name} or ${y.name} is the ${rname(ch.r.role)}.`;
  }

  aliveNeighbours(a) {
    const s = this.seated(); const n = s.length; const i = s.indexOf(a); const out = [];
    for (const dir of [1, -1]) {
      for (let k = 1; k < n; k++) {
        const q = s[(i + dir * k + n * n) % n];
        if (q.alive && q !== a) { if (!out.includes(q)) out.push(q); break; }
      }
    }
    return out;
  }

  impKill(imp, t) {
    if (this.droisoned(imp)) return;
    if (t === imp) return this.kill(imp, 'demon', { starpass: true });
    if (t.role === 'mayor' && t.alive && !this.droisoned(t) && Math.random() < MAYOR_BOUNCE) {
      const alts = this.alive().filter((p) => p !== imp && p !== t);
      if (alts.length) { t = pick(alts); this.stLog.push(`N${this.nightNum} Mayor bounce → ${t.name}`); }
    }
    if (!t.alive || t.protected || (t.role === 'soldier' && !this.droisoned(t))) return;
    this.kill(t, 'demon');
  }

  kill(p, cause, { starpass = false } = {}) {
    if (!p.alive) return;
    const aliveBefore = this.alive().length;
    p.alive = false;
    if (this.phase === 'night') { p.diedNight = this.nightNum; p.killedByDemon = cause === 'demon'; this.killedTonight.push(p); }
    if (p.role === 'imp') {
      const ms = this.alive().filter((m) => ROLES[m.role].type === 'minion');
      if (starpass && ms.length) {
        this.becomeImp(ms.find((m) => m.role === 'scarletwoman') || pick(ms), 'The Imp killed themself and passed the Demon to you. You are now the Imp!');
      } else if (!starpass) {
        const sw = ms.find((m) => m.role === 'scarletwoman' && !this.droisoned(m));
        if (sw && aliveBefore >= 5) this.becomeImp(sw, 'The Demon died. As the Scarlet Woman, you are now the Imp!');
      }
    }
    this.checkWin();
  }

  becomeImp(p, msg) {
    this.stLog.push(`${p.name} becomes the Imp`);
    p.role = 'imp'; p.shownRole = 'imp';
    p.inbox.push(msg);
    p.history.push(msg);
  }

  dawn() {
    this.phase = 'day';
    this.dayNum++;
    const died = this.killedTonight;
    this.addLog(died.length ? `Dawn ${this.dayNum}: ${names(died)} died in the night.` : `Dawn ${this.dayNum}: nobody died.`);
    this.day = { nominators: new Set(), nominees: new Set(), vote: null, blockId: null, highVotes: 0, executedId: null, over: false };
    this.checkWin();
    this.changed();
  }

  // ---------- day ----------
  requireDay() { if (this.phase !== 'day') throw new Error('Only during the day'); }

  nominate(p, t) {
    this.requireDay();
    const d = this.day;
    if (!t || t.seat === null) throw new Error('Unknown player');
    if (d.over) throw new Error('There has already been an execution today');
    if (d.vote) throw new Error('A vote is in progress');
    if (!p.alive) throw new Error('Dead players cannot nominate');
    if (d.nominators.has(p.id)) throw new Error('You have already nominated today');
    if (d.nominees.has(t.id)) throw new Error(`${t.name} has already been nominated today`);
    d.nominators.add(p.id); d.nominees.add(t.id);
    if (t.role === 'virgin' && !this.virginSpent) {
      this.virginSpent = true;
      const countsAsTownsfolk = p.role === 'spy' && !this.droisoned(p)
        ? Math.random() < SPY_TRIGGERS_VIRGIN : this.reg(p).type === 'townsfolk';
      if (!this.droisoned(t) && countsAsTownsfolk) {
        this.addLog(`${p.name} nominated ${t.name}... and is executed immediately!`);
        this.execute(p);
        return this.changed();
      }
    }
    d.vote = { nominatorId: p.id, nomineeId: t.id, hands: new Set() };
    this.addLog(`${p.name} nominates ${t.name}.`);
    this.changed();
  }

  hand(p, up) {
    this.requireDay();
    const v = this.day.vote;
    if (!v) throw new Error('No vote is open');
    if (p.seat === null) throw new Error('Spectators cannot vote');
    const c = v.count;
    if (c && c.stage === 'counting' && c.order.indexOf(p.id) <= c.idx) throw new Error('The hand has passed you. Your vote is locked.');
    if (up && !p.alive && !p.ghostVote) throw new Error('You have used your ghost vote');
    if (up) v.hands.add(p.id); else v.hands.delete(p.id);
    this.changed();
  }

  // Host starts the count: 3, 2, 1, then the clock hand goes round clockwise from the
  // player after the nominee and ends on the nominee. Each vote locks as the hand passes.
  startCount() {
    this.requireDay();
    const v = this.day.vote;
    if (!v) throw new Error('No vote is open');
    if (v.count) throw new Error('The count has already started');
    const s = this.seated();
    const i = s.findIndex((p) => p.id === v.nomineeId);
    v.count = { stage: 'countdown', n: 3, order: [...s.slice(i + 1), ...s.slice(0, i + 1)].map((p) => p.id), idx: -1, counted: [] };
    this.addLog('The count begins.');
    this.changed();
    const step = () => {
      if (this.day?.vote !== v) return; // day ended or game reset
      const c = v.count;
      if (c.stage === 'countdown') {
        if (c.n > 1) { c.n--; this.changed(); return setTimeout(step, T.countdown); }
        c.stage = 'counting';
      }
      c.idx++;
      if (c.idx >= c.order.length) return this.finishVote();
      const p = this.byId(c.order[c.idx]);
      if (v.hands.has(p.id) && (p.alive || p.ghostVote)) {
        c.counted.push(p.id);
        if (!p.alive) p.ghostVote = false;
      }
      this.changed();
      setTimeout(step, T.sweep);
    };
    setTimeout(step, T.countdown);
  }

  finishVote() {
    const d = this.day; const v = d.vote;
    const voters = v.count.counted.map((id) => this.byId(id));
    const count = voters.length;
    const needed = Math.ceil(this.alive().length / 2);
    const nominee = this.byId(v.nomineeId);
    let result;
    if (count >= needed && count > d.highVotes) { d.blockId = nominee.id; d.highVotes = count; result = `${nominee.name} is about to die.`; }
    else if (count >= needed && count === d.highVotes) { d.blockId = null; result = 'Tied. Nobody is about to die.'; }
    else result = count < needed ? `Not enough votes (needed ${needed}).` : 'Not enough to beat the current block.';
    this.addLog(`Vote on ${nominee.name}: ${count} (${names(voters) || 'nobody'}). ${result}`);
    d.vote = null;
    this.changed();
  }

  slay(p, t) {
    this.requireDay();
    if (!t || t.seat === null) throw new Error('Unknown player');
    if (!p.alive) throw new Error('Dead players cannot use abilities');
    if (this.slayClaims.has(p.id)) throw new Error('You have already claimed Slayer');
    this.slayClaims.add(p.id);
    this.addLog(`${p.name} claims Slayer and shoots ${t.name}...`);
    let hit = false;
    if (p.role === 'slayer' && !this.slayerSpent) {
      this.slayerSpent = true;
      hit = !this.droisoned(p) && t.alive && this.reg(t).type === 'demon';
    }
    if (hit) { this.addLog(`${t.name} dies!`); this.kill(t, 'slayer'); } else this.addLog('Nothing happens.');
    this.changed();
  }

  // An execution always ends the day: night falls a few seconds later on its own.
  execute(p) {
    const d = this.day;
    d.executedId = p.id; d.over = true; d.blockId = null; d.vote = null;
    this.addLog(`${p.name} is executed. The day is over.`);
    if (p.alive && p.role === 'saint' && !this.droisoned(p)) {
      p.alive = false;
      return this.end('evil', `${p.name} was the Saint and was executed.`);
    }
    this.kill(p, 'execution');
    if (this.phase === 'day' && !d.ending) {
      d.ending = true;
      d.endTimer = setTimeout(() => { if (this.day === d && this.phase === 'day') this.closeDay(); }, T.afterExecution);
    }
  }

  endDay() {
    this.requireDay();
    const d = this.day;
    if (d.vote) throw new Error(d.vote.count ? 'Wait for the count to finish' : 'Start the count first, or wait for it to finish');
    if (!d.executedId && d.blockId) this.execute(this.byId(d.blockId));
    this.closeDay();
  }

  closeDay() {
    const d = this.day;
    clearTimeout(d.endTimer);
    if (this.phase !== 'day') return this.changed();
    if (!d.executedId) this.addLog('No execution today.');
    this.executedLastDay = d.executedId ? this.byId(d.executedId) : null;
    if (!this.executedLastDay) {
      const alive = this.alive();
      if (alive.length === 3 && alive.some((p) => p.role === 'mayor' && !this.droisoned(p))) {
        return this.end('good', 'Three players live, no execution, and the Mayor stands.');
      }
    }
    this.runNight();
  }

  checkWin() {
    if (this.winner) return;
    const alive = this.alive();
    if (!alive.some((p) => p.role === 'imp')) this.end('good', 'The Demon is dead.');
    else if (alive.length <= 2) this.end('evil', 'Only two players remain and the Demon lives.');
  }

  end(winner, reason) {
    if (this.winner) return;
    this.winner = winner; this.reason = reason; this.phase = 'over'; this.runToken = null;
    for (const e of this.pending.values()) clearTimeout(e.timer);
    this.pending.clear();
    this.addLog(`${winner === 'good' ? 'Good' : 'Evil'} wins! ${reason}`);
    this.changed();
  }

  // Host: stop the current game (finished or not) and return to the lobby with the same seats.
  reset() {
    if (this.phase === 'lobby') throw new Error('No game in progress');
    clearTimeout(this.setupTimer);
    for (const e of this.pending.values()) clearTimeout(e.timer);
    this.pending.clear();
    this.runToken = null;
    for (const p of this.players) Object.assign(p, {
      role: null, shownRole: null, evil: false, alive: true, ghostVote: true, poisoned: false, protected: false,
      diedNight: null, killedByDemon: false, inbox: [], history: [], ready: false, bluff: null, bluffAsked: null,
    });
    clearTimeout(this.day?.endTimer);
    Object.assign(this, {
      phase: 'lobby', nightNum: 0, dayNum: 0, log: [], stLog: [], notes: {}, day: null, winner: null, reason: '',
      virginSpent: false, slayerSpent: false, slayClaims: new Set(), executedLastDay: null, killedTonight: [],
      bluffs: [], redHerring: null, butlerMaster: null,
    });
    this.addLog('The host started a new game. Same seats. Tap yours to stand up.');
    this.changed();
  }

  // ---------- per-player view (never leaks other players' secrets) ----------
  stateFor(p) {
    const d = this.day;
    const role = p.shownRole && { id: p.shownRole, ...ROLES[p.shownRole] };
    const e = this.pending.get(p.id);
    const s = {
      code: this.code, phase: this.phase, seatCount: this.seatCount, nightNum: this.nightNum, dayNum: this.dayNum,
      hostId: this.hostId, you: p.id, winner: this.winner, reason: this.reason, log: this.log.slice(-40),
      script: Object.entries(ROLES).map(([id, r]) => ({ id, name: r.name, type: r.type })),
      players: this.players.map((q) => ({ id: q.id, name: q.name, seat: q.seat, alive: q.alive, ghostVote: q.ghostVote, connected: q.connected, ready: !!q.ready })),
      notes: this.notes[p.id] || {},
      day: d && {
        nominators: [...d.nominators], nominees: [...d.nominees], blockId: d.blockId, highVotes: d.highVotes,
        executedId: d.executedId, over: d.over, needed: Math.ceil(this.alive().length / 2),
        vote: d.vote && {
          nominatorId: d.vote.nominatorId, nomineeId: d.vote.nomineeId, hands: [...d.vote.hands],
          count: d.vote.count && { stage: d.vote.count.stage, n: d.vote.count.n, counted: d.vote.count.counted,
            currentId: d.vote.count.order[d.vote.count.idx] || null, passed: d.vote.count.order.slice(0, d.vote.count.idx + 1) },
        },
      },
      me: {
        seat: p.seat, alive: p.alive, ghostVote: p.ghostVote, role, ready: !!p.ready, bluff: p.evil ? p.bluff : null,
        team: role ? (['minion', 'demon'].includes(role.type) ? 'evil' : 'good') : null,
        history: p.history, inbox: p.inbox[0] || null, slayClaimed: this.slayClaims.has(p.id),
        night: e && { stepId: e.stepId, stage: e.stage, title: e.title, text: e.text, choose: e.choose, info: e.info, bluff: e.bluff || null },
      },
    };
    if (this.phase === 'over') {
      s.reveal = this.seated().map((q) => ({ id: q.id, role: q.role, roleName: rname(q.role), shownRole: q.shownRole, evil: q.evil }));
      s.stLog = this.stLog;
    }
    return s;
  }
}

module.exports = { Game, T };
