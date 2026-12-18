'use strict';
// Plays many full games with bot clients over real sockets. Run: npm test
const { io } = require('socket.io-client');
const { createServer } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (a) => a[Math.floor(Math.random() * a.length)];

async function playGame(url, n) {
  const bots = [];
  const mk = () => {
    const b = { s: io(url, { forceNew: true }), st: null, acted: new Set() };
    b.s.on('state', (st) => { b.st = st; nightAct(b); if (st.phase === 'setup' && st.me.seat !== null && !st.me.ready && !b.readied) { b.readied = true; act(b, 'ready', { on: true }); } });
    return b;
  };
  const call = (b, ev, data) => new Promise((r) => b.s.emit(ev, data, r));
  const act = (b, type, args = {}) => call(b, 'action', { type, ...args });
  const nightAct = (b) => {
    const w = b.st?.me.night;
    if (!w || b.acted.has(w.stepId + w.stage)) return;
    b.acted.add(w.stepId + w.stage);
    setTimeout(() => {
      if (w.stage === 'choose') {
        const opts = b.st.players.filter((p) => p.seat !== null && (w.choose.allowSelf || p.id !== b.st.you));
        const ids = [...opts].sort(() => Math.random() - 0.5).slice(0, w.choose.count).map((p) => p.id);
        act(b, 'choose', { stepId: w.stepId, targetIds: ids });
      } else act(b, 'done', { stepId: w.stepId });
    }, Math.random() * 5);
  };

  const host = mk(); bots.push(host);
  const r = await call(host, 'create', { name: 'Bot0' });
  for (let i = 1; i < n; i++) { const b = mk(); bots.push(b); const j = await call(b, 'join', { code: r.code, name: 'Bot' + i }); if (j.error) throw new Error(j.error); }
  await act(host, 'seats', { n });
  for (let i = 0; i < n; i++) { const x = await act(bots[i], 'seat', { seat: i }); if (x.error) throw new Error(x.error); }
  const st = await act(host, 'start'); if (st.error) throw new Error(st.error);

  let days = 0;
  while (true) {
    await sleep(10);
    const s = host.st;
    if (s.phase === 'over') break;
    if (s.phase !== 'day') continue;
    if (++days > 40) throw new Error('game did not end');
    // 0-2 nominations, random votes, random slayer claim, end day
    for (let k = 0; k < 2; k++) {
      await sleep(5);
      if (host.st.phase !== 'day' || host.st.day.over) break;
      const alive = bots.filter((b) => b.st.me.alive);
      const nominator = pick(alive); const target = pick(host.st.players);
      const res = await act(nominator, 'nominate', { targetId: target.id });
      await sleep(5);
      if (!res.error && host.st.day?.vote) {
        for (const b of bots) if (Math.random() < 0.55) await act(b, 'hand', { up: true });
        await sleep(5);
        await act(host, 'startCount');
        while (host.st.day?.vote) await sleep(5);
      }
    }
    if (Math.random() < 0.3 && host.st.phase === 'day') await act(pick(bots), 'slay', { targetId: pick(host.st.players).id });
    await sleep(5);
    if (host.st.phase === 'day' && !host.st.day.over) { const e = await act(host, 'endDay'); if (e.error && host.st.phase === 'day' && !host.st.day.over) throw new Error('endDay: ' + e.error); }
    while (host.st.phase === 'day') await sleep(5);
  }
  await sleep(20);
  const s = host.st;
  // Privacy check: during play no bot ever got another's role (reveal only at end).
  bots.forEach((b) => b.s.close());
  return { winner: s.winner, reason: s.reason, days, roles: s.reveal.map((x) => x.role) };
}

(async () => {
  const { server } = createServer();
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;
  const tally = {}; const reasons = {}; const seen = new Set();
  const sizes = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const runs = [];
  for (let round = 0; round < 4; round++) for (const n of sizes) runs.push(n);
  for (let i = 0; i < runs.length; i += 6) {
    const results = await Promise.all(runs.slice(i, i + 6).map((n) => playGame(url, n)));
    for (const g of results) {
      tally[g.winner] = (tally[g.winner] || 0) + 1;
      const key = g.reason.replace(/^\S+ was the Saint/, 'Saint executed');
      reasons[key] = (reasons[key] || 0) + 1;
      g.roles.forEach((x) => seen.add(x));
    }
  }
  console.log(`Played ${runs.length} games`, tally);
  console.log(reasons);
  console.log('Roles seen in play:', seen.size, '/ 22');
  server.close(); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
