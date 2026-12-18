# Clocktower Auto-Storyteller: Trouble Brewing

A web app that runs Blood on the Clocktower (Trouble Brewing) with no human Storyteller.
Everyone joins on their phone and claims a seat. The server builds a random legal setup, runs every
night in the official order (vibrating each player awake when it's their turn), and enforces the day rules.

## Run it

```bash
npm install
npm start            # http://localhost:3000
npm test             # plays 44 full bot games (5–15 players) over real sockets
```

Testing alone? Open several tabs with `?p=1`, `?p=2`… on the end of the URL. Each tab keeps its own seat.

```bash
```

Phones on the same Wi-Fi can open `http://<your-computer-ip>:3000`. For the best experience deploy it
behind **HTTPS** (Render, Fly.io, Railway, or a tunnel such as `cloudflared`), because the Screen Wake Lock
API only works on secure origins. Without it, phones may sleep and drop the connection overnight.

## How a game runs

| Phase | What happens |
|---|---|
| Home | Create a table, join by code, pick from the live list of open tables, or rejoin one of your games. **Leave** in the header returns here. The host can **Close table** at any time, which sends everyone home and removes the table. Mid-game you keep your seat, and if the host leaves the host role passes to the next player. |
| Lobby | Host creates a room (4-letter code), sets 5–15 seats. Players join and tap a seat. |
| Setup | The official TB distribution is drawn (Baron +2 Outsiders, the Drunk is given a fake Townsfolk). The server also picks 3 demon bluffs (Townsfolk not in play) and a good red herring for the Fortune Teller. Everyone reads their character and presses **I'm ready**. Night 1 starts when all are ready, or when the host presses **Start the night now**. |
| Night | The server walks the first-night or other-night order. The woken player's phone vibrates and shows a prompt: choose a target (if any), read the info, then tap **Done**. |
| Day | The circle is the main view. Tap a player to note their claim, nominate them, or make a public Slayer shot. Players raise hands in the app, then the host presses **Start the count**: every phone shows 3, 2, 1 and the clock hand sweeps clockwise from the player after the nominee, ending on the nominee. Each vote locks as the hand passes. The host's other job is **End the day**. |
| Over | All characters are revealed, along with the complete storyteller log. |

### Night pacing
Only characters that actually wake take time. There is a random **5–10 s** pause before the first wake,
between each wake, and before dawn, so nobody can count steps from the gaps. Change it in `game.js` (`T.gapMin`/`T.gapMax`).

### Automated storyteller decisions
- **Evil bluffs:** every evil player confirms the good character they're claiming each night: at Minion/Demon info on night 1, then at a short "Your bluff" wake. In games of 7 or more players, they also see their teammates' bluffs.
- **Drunk / poisoned** players get false info that usually (`FIT_BLUFFS`, 80%) backs the evil team. The Washerwoman and Librarian are shown an evil player as the character they're bluffing. The Investigator is pointed at two good players. The Undertaker and Ravenkeeper learn an evil player's bluff. The Fortune Teller is steered away from the Demon. The rest of the time the false info is random. The Empath and Chef get a believable wrong number: one step from the truth (0 becomes 1, 1 becomes 0, 2 becomes 1), and never more than the table could produce.
- **Spy:** registers as good about 85% of the time. It uses the Spy's confirmed bluff, or, if they're undecided, a consistent alias picked at setup: a Townsfolk not in play, or the Saint or Drunk. About 10% of the time it registers as a different Minion, and otherwise as itself. A sober Spy sets off the Virgin about 95% of the time.
- **Recluse:** registers as evil (a Minion or the Imp) on 35% of checks.
- **Mayor** bounces 50% of the time (`MAYOR_BOUNCE`), to a random alive player.
- **Imp star-pass:** the Scarlet Woman takes it if she is alive, otherwise a random Minion. The new Imp gets a private message at dawn.
- No minion/demon info in 5–6 player games, as in the official rules.

### Rules enforced automatically
Virgin (on a Townsfolk nominator, after which the day ends at once, including a Spy that registers as one), Slayer (anyone can *claim* a
shot publicly, but only a sober real Slayer's shot works), Saint, Mayor's 3-alive win, Scarlet Woman
(5+ alive), Soldier, Monk, poisoning that lasts the night and next day, Undertaker (only woken after an
execution), Ravenkeeper (only woken if the Demon killed them), ghost votes, and one nomination per
nominator and per nominee each day. The block needs at least half of living players and goes to the
highest vote; ties clear it.

The **Butler** vote restriction works on trust. Enforcing it in the app would reveal who the real Butler is.

### Privacy
The server sends each phone a personalised snapshot (`Game.stateFor`). Nobody's device ever receives another
player's character, claim notes, or night info until the game ends. Claim notes are private, survive reloads, and
can only be a script character, with no free-text annotations.

## Files
- `roles.js`: script data, distribution table, night orders
- `game.js`: the storyteller (setup, night engine, abilities, day rules, win checks)
- `server.js`: Express + Socket.IO rooms, reconnect by token
- `public/`: phone client (circle view, claim sheet, night overlay)
- `test/sim.js`: bot simulation

## Known limits / next steps
1. **iPhone vibration:** iOS Safari ignores `navigator.vibrate`, so iPhones only get the on-screen wake. The native-app
   step fixes this: wrap `public/` with **Capacitor**, use `@capacitor/haptics`, and add local/push notifications so
   the phone can be woken from standby.
2. Rooms live in memory. A server restart ends games. Add Redis/SQLite persistence if you host it.
3. There's no host hand-off if the host's phone dies. Any reconnect restores them, but a "transfer host" button would help.
4. Optional extras: a vote countdown timer, a nomination clock-hand animation, Travellers, and the other scripts (Bad Moon Rising and Sects & Violets slot into `roles.js` with handlers in `game.js`).
