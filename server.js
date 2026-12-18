'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Game } = require('./game');

function createServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const rooms = new Map();
  app.use(express.static(path.join(__dirname, 'public')));
  for (const f of ['cinzel', 'eb-garamond']) {
    app.use(`/fonts/${f}`, express.static(path.dirname(require.resolve(`@fontsource/${f}/package.json`)), { maxAge: '30d' }));
  }

  // Coalesce state pushes: one personalised snapshot per player per tick.
  const dirty = new Set();
  const push = (g) => {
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

  io.on('connection', (socket) => {
    let game = null; let player = null;
    const bind = (g, p, cb) => {
      if (p.socketId && p.socketId !== socket.id) io.sockets.sockets.get(p.socketId)?.disconnect(true);
      game = g; player = p; p.connected = true; p.socketId = socket.id;
      cb?.({ ok: true, code: g.code, token: p.token });
      g.changed();
    };
    const guard = (fn) => (args = {}, cb) => { try { fn(args, cb); } catch (e) { cb?.({ error: e.message }); } };

    socket.on('create', guard(({ name }, cb) => {
      const g = new Game(newCode(), push);
      const p = g.addPlayer(name);
      rooms.set(g.code, g);
      bind(g, p, cb);
    }));
    socket.on('join', guard(({ code, name }, cb) => {
      const g = rooms.get(String(code || '').trim().toUpperCase());
      if (!g) throw new Error('No room with that code');
      bind(g, g.addPlayer(name), cb);
    }));
    socket.on('resume', guard(({ code, token }, cb) => {
      const g = rooms.get(code); const p = g?.byToken(token);
      if (!p) throw new Error('Session expired');
      bind(g, p, cb);
    }));
    socket.on('action', guard(({ type, ...args }, cb) => {
      if (!game) throw new Error('Not in a game');
      game.handle(player.id, type, args);
      cb?.({ ok: true });
    }));
    socket.on('disconnect', () => {
      if (player && player.socketId === socket.id) { player.connected = false; player.socketId = null; game.changed(); }
    });
  });

  // Drop finished/abandoned rooms after 12h of inactivity.
  setInterval(() => {
    for (const [code, g] of rooms) {
      if (!g.players.some((p) => p.connected)) { g.idle = (g.idle || 0) + 1; if (g.idle > 72) rooms.delete(code); } else g.idle = 0;
    }
  }, 10 * 60 * 1000).unref();

  return { server, rooms };
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().server.listen(port, () => console.log(`BotC storyteller on http://localhost:${port}`));
}

module.exports = { createServer };
