'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const fs = require('fs');
const crypto = require('crypto');
const { Game } = require('./game');

// A fingerprint of the page files. Phones compare it on every (re)connect and reload
// themselves after a deploy, so an old page never talks to a new server.
const BUILD = crypto.createHash('sha1').update(['index.html', 'app.js', 'style.css']
  .map((f) => fs.readFileSync(path.join(__dirname, 'public', f))).join('')).digest('hex').slice(0, 10);

function createServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const rooms = new Map();
  app.use(express.static(path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  for (const f of ['cinzel', 'eb-garamond']) {
    app.use(`/fonts/${f}`, express.static(path.dirname(require.resolve(`@fontsource/${f}/package.json`)), { maxAge: '30d' }));
  }

  // Tables shown on the home screen: anything someone is still sitting at.
  const listing = () => [...rooms.values()].filter((g) => g.players.some((p) => p.connected)).map((g) => g.summary())
    .sort((a, b) => (a.phase === 'lobby' ? 0 : 1) - (b.phase === 'lobby' ? 0 : 1));
  let listQueued = false;
  const pushList = () => {
    if (listQueued) return;
    listQueued = true;
    setTimeout(() => { listQueued = false; io.to('home').emit('rooms', listing()); }, 150);
  };

  // Coalesce state pushes: one personalised snapshot per player per tick.
  const dirty = new Set();
  const push = (g) => {
    pushList();
    if (dirty.has(g)) return;
    dirty.add(g);
    setImmediate(() => {
      dirty.delete(g);
      for (const p of g.players) if (p.socketId) io.to(p.socketId).emit('state', g.stateFor(p));
    });
  };

  const newCode = () => {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    let c;
    do c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join(''); while (rooms.has(c));
    return c;
  };

  const tidy = (g) => {
    if (!g.players.length) rooms.delete(g.code);
    pushList();
  };

  io.on('connection', (socket) => {
    socket.emit('build', BUILD);
    let game = null; let player = null;
    const detach = () => {
      if (!player) return;
      const g = game; const p = player;
      game = null; player = null;
      if (p.socketId === socket.id) g.leave(p);
      tidy(g);
    };
    const bind = (g, p, cb) => {
      if (player && player !== p) detach();
      if (p.socketId && p.socketId !== socket.id) io.sockets.sockets.get(p.socketId)?.disconnect(true);
      socket.leave('home');
      game = g; player = p; p.connected = true; p.socketId = socket.id;
      if (!g.byId(g.hostId)?.connected) g.hostId = g.byId(g.hostId) ? g.hostId : p.id;
      cb?.({ ok: true, code: g.code, token: p.token });
      g.changed();
    };
    const guard = (fn) => (args = {}, cb) => { try { fn(args || {}, cb); } catch (e) { cb?.({ error: e.message }); } };

    socket.on('home', guard((args, cb) => { socket.join('home'); cb?.({ ok: true }); socket.emit('rooms', listing()); }));
    socket.on('create', guard(({ name }, cb) => {
      const g = new Game(newCode(), push);
      const p = g.addPlayer(name);
      rooms.set(g.code, g);
      bind(g, p, cb);
    }));
    socket.on('join', guard(({ code, name }, cb) => {
      const g = rooms.get(String(code || '').trim().toUpperCase());
      if (!g) throw new Error('No table with that code');
      bind(g, g.addPlayer(name), cb);
    }));
    socket.on('resume', guard(({ code, token }, cb) => {
      const g = rooms.get(code); const p = g?.byToken(token);
      if (!p) throw new Error('That game has ended');
      bind(g, p, cb);
    }));
    socket.on('leave', guard((args, cb) => { detach(); socket.join('home'); cb?.({ ok: true }); socket.emit('rooms', listing()); }));
    // Host closes the table for everyone; all phones go back to the home screen.
    socket.on('close', guard((args, cb) => {
      if (!game) throw new Error('Not at a table');
      if (player.id !== game.hostId) throw new Error('Only the host can close the table');
      const g = game; const by = player.name;
      for (const p of g.players) if (p.socketId) io.to(p.socketId).emit('closed', { code: g.code, by });
      g.dispose();
      rooms.delete(g.code);
      game = null; player = null;
      pushList();
      cb?.({ ok: true });
    }));
    socket.on('action', guard(({ type, ...args }, cb) => {
      if (game?.closed) { game = null; player = null; }
      if (!game) throw new Error('Not at a table');
      game.handle(player.id, type, args);
      cb?.({ ok: true });
    }));
    socket.on('disconnect', () => {
      if (!player || player.socketId !== socket.id) return;
      const g = game; const p = player;
      p.connected = false; p.socketId = null; g.changed();
      // A host whose phone died for a minute hands the host role on.
      setTimeout(() => { if (g.hostId === p.id && !p.connected) { g.passHost(); g.changed(); } }, 60000).unref();
    });
  });

  // Drop abandoned rooms after about 12h with nobody connected.
  setInterval(() => {
    for (const [code, g] of rooms) {
      if (!g.players.some((p) => p.connected)) { g.idle = (g.idle || 0) + 1; if (g.idle > 72) rooms.delete(code); } else g.idle = 0;
    }
    pushList();
  }, 10 * 60 * 1000).unref();

  return { server, rooms };
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().server.listen(port, () => console.log(`BotC storyteller on http://localhost:${port}`));
}

module.exports = { createServer };
