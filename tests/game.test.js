'use strict';
/**
 * tests/game.test.js
 * Simuliert die autoritative Spiellogik ohne Netzwerk: Bewegung, Wände,
 * Waffen, Munition, Treffer, Tod, Respawn und Munitionskisten.
 *
 * Die Uhr wird injiziert (`now`), damit Respawn-Zeiten und Feuerraten ohne
 * echtes Warten getestet werden können.
 */

const test = require('node:test');
const assert = require('node:assert');

const CONFIG = require('../shared/config.js');
const { Game } = require('../server/game.js');
const { WEAPONS } = require('../shared/weapons.js');

/** Baut ein Spiel mit steuerbarer Uhr und sammelt alle Nachrichten ein. */
function createHarness() {
  const clock = { now: 100000 };
  const sent = []; // {to, msg}
  const broadcasted = [];

  const game = new Game({
    now: () => clock.now,
    send: (to, msg) => sent.push({ to, msg }),
    broadcast: (msg) => broadcasted.push(msg),
  });

  return {
    game,
    clock,
    sent,
    broadcasted,
    advance(ms) {
      clock.now += ms;
    },
    /** Führt n Ticks mit 1/60 s aus und schiebt die Uhr entsprechend weiter. */
    ticks(n = 1, dt = 1 / 60) {
      for (let i = 0; i < n; i++) {
        clock.now += dt * 1000;
        game.tick(dt);
      }
    },
    messagesOf(type, playerId) {
      return sent.filter(
        (e) => e.msg.t === type && (playerId === undefined || e.to === playerId)
      );
    },
  };
}

/** Setzt einen Spieler exakt an eine Position (statt zufälligem Spawn). */
function placePlayer(player, x, z, yaw) {
  player.x = x;
  player.z = z;
  player.yaw = yaw;
  player.input.yaw = yaw;
  player.history.length = 0;
  player.history.push({ t: 0, x, z });
}

test('Spieler wird mit vollem Leben, Pistole und gültigem Spawn erzeugt', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Testheld');

  assert.ok(p);
  assert.strictEqual(p.hp, CONFIG.PLAYER.maxHealth);
  assert.strictEqual(p.weapon, 0);
  assert.strictEqual(p.alive, true);
  assert.deepStrictEqual(p.mags, WEAPONS.map((w) => w.magSize));
  assert.strictEqual(p.reserves[0], Infinity, 'Pistole hat unbegrenzt Munition');
  assert.strictEqual(h.game.map.circleBlocked(p.x, p.z, CONFIG.PLAYER.radius), false);
});

test('Server meldet "voll", wenn MAX_PLAYERS erreicht ist', () => {
  const h = createHarness();
  for (let i = 0; i < CONFIG.MAX_PLAYERS; i++) {
    assert.ok(h.game.addPlayer(`P${i}`), `Spieler ${i} konnte nicht beitreten`);
  }
  assert.strictEqual(h.game.addPlayer('Zuviel'), null);
  assert.strictEqual(h.game.playerCount, CONFIG.MAX_PLAYERS);
});

test('Namen werden bereinigt und begrenzt', () => {
  const h = createHarness();
  const p = h.game.addPlayer('  Böser\u0000Hacker mit sehr langem Namen  ');
  assert.strictEqual(p.name.length <= CONFIG.PLAYER.maxNameLength, true);
  assert.ok(!p.name.includes('\u0000'));
  assert.strictEqual(h.game.addPlayer('   ').name, 'Spieler');
});

test('Vorwärtsbewegung verschiebt den Spieler in Blickrichtung', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Läufer');
  placePlayer(p, 1.5, 1.5, 0); // yaw 0 = +x, Gang nach Osten ist offen

  h.game.handleInput(p, { seq: 1, forward: 1, strafe: 0, yaw: 0 });
  h.ticks(30); // 0,5 s

  assert.ok(p.x > 2.0, `x sollte gewachsen sein, war ${p.x}`);
  assert.ok(Math.abs(p.z - 1.5) < 0.05, `z sollte konstant bleiben, war ${p.z}`);
});

test('Seitwärtsbewegung (Strafe) geht nach rechts zur Blickrichtung', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Strafing');
  placePlayer(p, 1.5, 1.5, 0); // Blick nach Osten, rechts = +z (Gang ist offen)
  h.game.handleInput(p, { seq: 1, forward: 0, strafe: 1, yaw: 0 });
  h.ticks(20);
  assert.ok(p.z > 1.7, `z sollte gewachsen sein, war ${p.z}`);
});

test('Wände stoppen die Bewegung (kein Durchlaufen)', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Wandläufer');
  placePlayer(p, 1.5, 1.5, Math.PI); // Blick nach Westen = in die Kartenwand
  h.game.handleInput(p, { seq: 1, forward: 1, strafe: 0, yaw: Math.PI });
  h.ticks(90);

  assert.ok(p.x >= 1 + CONFIG.PLAYER.radius - 0.001, `Spieler steckt in der Wand: x=${p.x}`);
  assert.ok(p.x <= 1.6, `Spieler ist durch die Wand gelaufen: x=${p.x}`);
});

test('Sprinten ist schneller als Laufen', () => {
  const h = createHarness();
  const slow = h.game.addPlayer('Langsam');
  const fast = h.game.addPlayer('Schnell');
  placePlayer(slow, 2.5, 1.5, 0);
  placePlayer(fast, 2.5, 2.5, 0);

  h.game.handleInput(slow, { seq: 1, forward: 1, strafe: 0, yaw: 0, sprint: false });
  h.game.handleInput(fast, { seq: 1, forward: 1, strafe: 0, yaw: 0, sprint: true });
  h.ticks(30);

  assert.ok(fast.x > slow.x, `Sprint (${fast.x}) sollte weiter sein als Laufen (${slow.x})`);
});

test('Waffenwechsel über Eingabe, ungültige Werte werden abgelehnt', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Wechsler');

  h.game.handleInput(p, { seq: 1, weapon: 2, yaw: 0 });
  assert.strictEqual(p.weapon, 2);
  h.game.handleInput(p, { seq: 2, weapon: 99, yaw: 0 });
  assert.strictEqual(p.weapon, 2, 'ungültiger Waffenindex darf nichts ändern');
  h.game.handleInput(p, { seq: 3, weapon: -1, yaw: 0 });
  assert.strictEqual(p.weapon, 2);
});

test('Feuerrate wird server-seitig begrenzt', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Dauerfeuer');
  placePlayer(p, 15.5, 1.5, 0);

  h.game.handleInput(p, { seq: 1, fire: true, yaw: 0 });
  h.game.tick(1 / 60); // Schuss 1
  h.game.tick(1 / 60); // sofort danach: Cooldown blockt
  h.game.tick(1 / 60);

  assert.strictEqual(p.mags[0], WEAPONS[0].magSize - 1, 'nur ein Schuss im Cooldown-Fenster');
});

test('Pistole hat unbegrenzte Munition, Magazin wird nachgeladen', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Pistolero');
  placePlayer(p, 15.5, 1.5, 0);
  p.mags[0] = 1;

  h.game.handleInput(p, { seq: 1, fire: true, yaw: 0 });
  h.game.tick(1 / 60);
  assert.strictEqual(p.mags[0], 0);

  // Nächster Schussversuch startet automatisch das Nachladen.
  h.advance(300);
  h.game.tick(1 / 60);
  assert.ok(p.reloadUntil > h.clock.now, 'Nachladen sollte laufen');

  // Feuern loslassen, sonst feuert der Server direkt nach dem Nachladen weiter.
  p.input.fire = false;
  h.advance(WEAPONS[0].reloadTime * 1000 + 50);
  h.game.tick(1 / 60);
  assert.strictEqual(p.mags[0], WEAPONS[0].magSize);
  assert.strictEqual(p.reserves[0], Infinity);
});

test('Sturmgewehr verbraucht Vorrat und ist danach leer', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Schießer');
  placePlayer(p, 15.5, 1.5, 0);
  p.weapon = 1;
  p.mags[1] = 1;
  p.reserves[1] = 10;

  h.game.handleInput(p, { seq: 1, fire: true, yaw: 0, weapon: 1 });
  h.game.tick(1 / 60);
  assert.strictEqual(p.mags[1], 0);

  h.game.handleReload(p);
  p.input.fire = false; // sonst feuert der Server direkt nach dem Nachladen weiter
  h.advance(WEAPONS[1].reloadTime * 1000 + 50);
  h.game.tick(1 / 60);
  assert.strictEqual(p.mags[1], 10, 'Magazin wird aus dem Vorrat gefüllt');
  assert.strictEqual(p.reserves[1], 0);

  // Ohne Vorrat kein Nachladen mehr.
  p.mags[1] = 0;
  h.game.handleReload(p);
  assert.strictEqual(p.reloadUntil, 0);
});

test('Treffer: Gegner in der Schusslinie verliert Leben, Schütze bekommt Feedback', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Schütze');
  const victim = h.game.addPlayer('Ziel');
  placePlayer(shooter, 1.5, 1.5, Math.PI / 2); // Blick nach +z
  placePlayer(victim, 1.5, 4.5, -Math.PI / 2); // 3 Zellen entfernt
  victim.history = [{ t: 0, x: 1.5, z: 4.5 }];

  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: Math.PI / 2 });
  h.game.tick(1 / 60);

  assert.ok(victim.hp < CONFIG.PLAYER.maxHealth, `Ziel hatte noch ${victim.hp} HP`);
  const hits = h.messagesOf('hit', shooter.id);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].msg.target, victim.id);

  const damaged = h.messagesOf('damaged', victim.id);
  assert.strictEqual(damaged.length, 1);
  assert.ok(damaged[0].msg.dmg > 0);
});

test('Wände blockieren Schüsse', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Schütze');
  const victim = h.game.addPlayer('Hinter der Wand');
  // Zwischen beiden liegt die Ostmauer des Ziegelraums (Zelle x = 14, z = 5).
  placePlayer(shooter, 13.5, 5.5, 0);
  placePlayer(victim, 15.5, 5.5, Math.PI);
  victim.history = [{ t: 0, x: 15.5, z: 5.5 }];

  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: 0 });
  h.game.tick(1 / 60);

  assert.strictEqual(victim.hp, CONFIG.PLAYER.maxHealth, 'Schuss darf die Wand nicht durchdringen');
  assert.strictEqual(h.messagesOf('hit', shooter.id).length, 0);
});

test('Schrotflinte macht auf kurze Distanz deutlich mehr Schaden als die Pistole', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Schrot');
  const victim = h.game.addPlayer('Opfer');
  placePlayer(shooter, 1.5, 1.5, Math.PI / 2);
  placePlayer(victim, 1.5, 2.6, -Math.PI / 2); // 1,1 Zellen entfernt
  victim.history = [{ t: 0, x: 1.5, z: 2.6 }];
  shooter.weapon = 2;

  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: Math.PI / 2, weapon: 2 });
  h.game.tick(1 / 60);

  const dmg = CONFIG.PLAYER.maxHealth - victim.hp;
  assert.ok(dmg > 60, `Schrotflinte sollte auf 1 Zelle > 60 Schaden machen, war ${dmg}`);
  assert.ok(!victim.alive || dmg <= CONFIG.PLAYER.maxHealth, 'Schaden darf HP-Grenze nicht überschreiten');
});

test('Tod: Punkt für den Schützen, Wiedereinstieg erst über das Menü', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Killer');
  const victim = h.game.addPlayer('Opfer');
  placePlayer(shooter, 1.5, 1.5, Math.PI / 2);
  placePlayer(victim, 1.5, 4.5, -Math.PI / 2);
  victim.history = [{ t: 0, x: 1.5, z: 4.5 }];
  victim.hp = 5;

  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: Math.PI / 2 });
  h.game.tick(1 / 60);

  assert.strictEqual(victim.alive, false);
  assert.strictEqual(victim.deaths, 1);
  assert.strictEqual(shooter.score, 1);
  assert.strictEqual(shooter.kills, 1);
  assert.ok(h.broadcasted.some((m) => m.t === 'kill' && m.victimId === victim.id));
  assert.strictEqual(h.game.loot.some((l) => l.kind === 'medkit'), true, 'Loot fällt beim Tod');

  // Menschen respawnen nicht mehr automatisch – sie sind im Namen-Menü.
  h.advance(CONFIG.RESPAWN_DELAY_MS + 500);
  h.game.tick(1 / 60);
  assert.strictEqual(victim.alive, false, 'ohne Menü-Klick bleibt der Spieler tot');

  // "WIEDER EINSTEIGEN" schickt "respawn" → gleicher Spieler, gleiche Punkte.
  victim.score = 7;
  assert.strictEqual(h.game.handleRespawn(victim), true);
  assert.strictEqual(victim.alive, true);
  assert.strictEqual(victim.hp, CONFIG.PLAYER.maxHealth);
  assert.strictEqual(victim.weapon, 0, 'Wiedereinstieg startet mit der Pistole');
  assert.strictEqual(victim.score, 7, 'Punkte bleiben erhalten');
  assert.strictEqual(victim.lastSeq, 0, 'Eingaben werden wieder ab Sequenz 1 angenommen');
  assert.strictEqual(h.game.map.circleBlocked(victim.x, victim.z, CONFIG.PLAYER.radius), false);
  assert.ok(h.messagesOf('respawned', victim.id).length >= 1);
});

test('Bots respawnen weiterhin von selbst', () => {
  const h = createHarness();
  h.game.startBots(1);
  const bot = [...h.game.players.values()][0];
  h.game.killPlayer(bot, null, 0, h.clock.now);
  assert.strictEqual(bot.alive, false);

  h.advance(CONFIG.RESPAWN_DELAY_MS + 100);
  h.ticks(1);
  assert.strictEqual(bot.alive, true, 'Bots brauchen kein Menü');
});

test('Tot im Menü: der Platz wird nach der Wartezeit frei', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Weggeher');
  h.game.killPlayer(p, null, 0, h.clock.now);
  assert.strictEqual(h.game.playerCount, 1);

  h.advance(CONFIG.DEAD_TIMEOUT_MS + 1000);
  h.ticks(1);
  assert.strictEqual(h.game.playerCount, 0, 'toter Spieler gibt den Platz frei');
});

test('Spawn-Schutz verhindert Schaden direkt nach dem Respawn', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Killer');
  const victim = h.game.addPlayer('Frisch');
  placePlayer(shooter, 1.5, 1.5, Math.PI / 2);
  placePlayer(victim, 1.5, 4.5, -Math.PI / 2);
  victim.history = [{ t: 0, x: 1.5, z: 4.5 }];
  victim.spawnProtectedUntil = h.clock.now + 500;

  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: Math.PI / 2 });
  h.game.tick(1 / 60);

  assert.strictEqual(victim.hp, CONFIG.PLAYER.maxHealth, 'Spawn-Schutz muss Schaden blocken');
});

test('Munitionskiste füllt den Vorrat und verschwindet für die Respawn-Zeit', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Sammler');
  const crate = h.game.crates.find((c) => c.type === 'rifle');
  placePlayer(p, crate.x, crate.z, 0);
  p.reserves[1] = 0;

  h.game.tick(1 / 60);
  assert.strictEqual(p.reserves[1], 35, 'Kiste sollte 35 Schuss geben');
  assert.ok(crate.nextAt > h.clock.now, 'Kiste muss danach auf Cooldown sein');
  assert.ok(h.messagesOf('pickup', p.id).length === 1);

  const snap = h.game.buildSnapshot(p.id);
  const crateSnap = snap.crates.find((c) => c.id === crate.id);
  assert.strictEqual(crateSnap.active, false);

  // Nach der Respawn-Zeit ist sie wieder da.
  h.advance(CONFIG.CRATE_RESPAWN_MS + 10);
  assert.strictEqual(h.game.buildSnapshot(p.id).crates.find((c) => c.id === crate.id).active, true);
});

test('Kiste wird nicht aufgenommen, wenn der Vorrat voll ist', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Voll');
  const crate = h.game.crates.find((c) => c.type === 'shotgun');
  placePlayer(p, crate.x, crate.z, 0);
  p.reserves[2] = WEAPONS[2].reserveMax;

  h.game.tick(1 / 60);
  assert.strictEqual(p.reserves[2], WEAPONS[2].reserveMax);
  assert.strictEqual(crate.nextAt, 0, 'Kiste bleibt verfügbar');
});

test('Lag-Kompensation: positionAt interpoliert den Verlauf', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Geist');
  placePlayer(p, 1.5, 1.5, 0);
  p.history = [
    { t: 1000, x: 1.0, z: 1.0 },
    { t: 1100, x: 2.0, z: 1.0 },
    { t: 1200, x: 3.0, z: 1.0 },
  ];

  const mid = h.game.positionAt(p, 1050);
  assert.ok(Math.abs(mid.x - 1.5) < 1e-6, `x war ${mid.x}`);
  assert.ok(Math.abs(h.game.positionAt(p, 900).x - 1.0) < 1e-6, 'vor dem Verlauf → ältester Wert');
  assert.ok(Math.abs(h.game.positionAt(p, 5000).x - 3.0) < 1e-6, 'nach dem Verlauf → neuester Wert');
});

test('Snapshot enthält alle Spieler und den eigenen Zustand', () => {
  const h = createHarness();
  const a = h.game.addPlayer('A');
  const b = h.game.addPlayer('B');
  placePlayer(a, 1.5, 1.5, 0);
  placePlayer(b, 5.5, 5.5, 0);

  const snap = h.game.buildSnapshot(a.id);
  assert.strictEqual(snap.t, 'snap');
  assert.strictEqual(snap.players.length, 2);
  assert.strictEqual(snap.you.id, a.id);
  assert.strictEqual(snap.you.mags.length, 3);
  assert.strictEqual(snap.you.reserves[0], -1, 'unendliche Munition wird als -1 übertragen');
  assert.strictEqual(snap.crates.length, h.game.crates.length);
});

test('removePlayer entfernt den Spieler und meldet das Ereignis', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Geher');
  h.game.removePlayer(p.id);
  assert.strictEqual(h.game.playerCount, 0);
  assert.ok(h.broadcasted.some((m) => m.t === 'leave' && m.id === p.id));
});

test('Manipulierte Eingaben (NaN, Unendlich) werden abgefangen', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Hacker');
  placePlayer(p, 1.5, 1.5, 0);

  h.game.handleInput(p, { seq: 1, forward: NaN, strafe: Infinity, yaw: NaN, weapon: 'x' });
  assert.ok(Number.isFinite(p.input.forward));
  assert.ok(Number.isFinite(p.input.strafe));
  assert.ok(Number.isFinite(p.yaw));

  h.ticks(10);
  assert.ok(Number.isFinite(p.x) && Number.isFinite(p.z), 'Position muss endlich bleiben');
  assert.ok(p.x > 0 && p.x < 32 && p.z > 0 && p.z < 32, 'Spieler bleibt auf der Karte');
});

// ---------------------------------------------------------------------------
// Bots und Loot-Drops
// ---------------------------------------------------------------------------

const MAP = require('../shared/map.js');
const { updateBot } = require('../server/bots.js');

test('Bots füllen das Spiel und sind im Snapshot als Bots markiert', () => {
  const h = createHarness();
  assert.strictEqual(h.game.startBots(3), 3);
  assert.strictEqual(h.game.playerCount, 3);
  for (const p of h.game.players.values()) assert.strictEqual(p.isBot, true);

  const snap = h.game.buildSnapshot([...h.game.players.keys()][0]);
  assert.strictEqual(snap.players.length, 3);
  assert.ok(snap.players.every((p) => p.bot === true), 'jeder Bot ist als bot markiert');
});

test('Ein voller Server schickt einen Bot weg, statt Menschen abzuweisen', () => {
  const h = createHarness();
  h.game.startBots(CONFIG.MAX_PLAYERS);
  assert.strictEqual(h.game.playerCount, CONFIG.MAX_PLAYERS);

  const human = h.game.addPlayer('Mensch');
  assert.ok(human, 'Mensch muss Platz bekommen');
  assert.strictEqual(human.isBot, false);
  assert.strictEqual(h.game.playerCount, CONFIG.MAX_PLAYERS);
  assert.strictEqual(h.game.botCount, CONFIG.MAX_PLAYERS - 1);
});

test('Bots streifen über die Karte und bleiben nicht an Wänden hängen', () => {
  const h = createHarness();
  h.game.startBots(3);
  const bots = [...h.game.players.values()];
  const spans = new Map(bots.map((b) => [b.id, { minX: b.x, maxX: b.x, minZ: b.z, maxZ: b.z }]));

  // 20 Sekunden simulieren und dabei die zurückgelegte Strecke verfolgen.
  for (let step = 0; step < 20 * 60; step++) {
    h.ticks(1);
    for (const b of bots) {
      const sp = spans.get(b.id);
      sp.minX = Math.min(sp.minX, b.x);
      sp.maxX = Math.max(sp.maxX, b.x);
      sp.minZ = Math.min(sp.minZ, b.z);
      sp.maxZ = Math.max(sp.maxZ, b.z);
    }
  }

  for (const b of bots) {
    const sp = spans.get(b.id);
    const span = Math.hypot(sp.maxX - sp.minX, sp.maxZ - sp.minZ);
    assert.ok(
      span > 2,
      `${b.name} muss über die Karte laufen, war aber nur ${span.toFixed(2)} Zellen unterwegs`
    );
    assert.ok(b.x > 0 && b.x < MAP.WIDTH && b.z > 0 && b.z < MAP.HEIGHT, 'Bot bleibt auf der Karte');
  }
});

test('Bot visiert einen sichtbaren Gegner an und feuert', () => {
  const h = createHarness();
  const bot = h.game.addPlayer('Bot', { isBot: true });
  const target = h.game.addPlayer('Ziel');

  const spawn = MAP.SPAWN_POINTS[0];
  placePlayer(bot, spawn.x, spawn.z, 0);

  // Richtung mit freier Sichtlinie suchen und das Ziel dort hinstellen.
  let placed = false;
  for (let i = 0; i < 32 && !placed; i++) {
    const angle = (i / 32) * Math.PI * 2;
    const hit = MAP.castRay(spawn.x, spawn.z, Math.cos(angle), Math.sin(angle), 5);
    if (hit.hit) continue;
    placePlayer(target, spawn.x + Math.cos(angle) * 4, spawn.z + Math.sin(angle) * 4, 0);
    placed = true;
  }
  assert.ok(placed, 'freie Sichtlinie gefunden');

  let fired = false;
  for (let step = 0; step < 40 && !fired; step++) {
    h.advance(50);
    updateBot(bot, h.game, 0.05, h.clock.now);
    if (bot.input.fire) fired = true;
  }
  assert.ok(fired, 'Bot muss auf einen sichtbaren Gegner schießen');
});

test('Beim Tod fällt ein Medkit und steht im Snapshot', () => {
  const h = createHarness();
  const victim = h.game.addPlayer('Opfer');
  const killer = h.game.addPlayer('Schütze');
  placePlayer(victim, 5.5, 5.5, 0);

  h.game.killPlayer(victim, killer, 0, h.clock.now);

  const medkit = h.game.loot.find((l) => l.kind === 'medkit');
  assert.ok(medkit, 'Medkit wurde fallen gelassen');
  assert.ok(Math.abs(medkit.x - 5.5) < 1e-6 && Math.abs(medkit.z - 5.5) < 1e-6);

  const snap = h.game.buildSnapshot(killer.id);
  assert.ok(snap.loot.some((l) => l.kind === 'medkit'), 'Loot steht im Snapshot');
  assert.ok(snap.loot.every((l) => typeof l.ttl === 'number'));
});

test('Medkit heilt beim Aufsammeln und verschwindet', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Verletzter');
  placePlayer(p, 5.5, 5.5, 0);
  p.hp = 40;

  const item = h.game.spawnLoot(p.x, p.z, 'medkit');
  h.ticks(1);

  assert.strictEqual(p.hp, 40 + CONFIG.LOOT.MEDKIT_HEAL);
  assert.strictEqual(h.game.loot.some((l) => l.id === item.id), false, 'Drop wurde aufgesammelt');
  const pickup = h.messagesOf('pickup', p.id).find((e) => e.msg.kind === 'medkit');
  assert.ok(pickup, 'Pickup-Nachricht mit kind=medkit');
  assert.strictEqual(pickup.msg.hp, p.hp);
});

test('Loot verschwindet nach seiner Lebenszeit', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Sammler');
  placePlayer(p, 1.5, 1.5, 0);
  h.game.spawnLoot(20.5, 20.5, 'medkit');

  h.advance(CONFIG.LOOT.LIFETIME_MS + 500);
  h.ticks(1);
  assert.strictEqual(h.game.loot.length, 0, 'abgelaufener Loot wird entfernt');
});

test('Zielen bremst die Bewegung', () => {
  const h = createHarness();
  const fast = h.game.addPlayer('Schnell');
  const aimed = h.game.addPlayer('Zielend');
  // Freie Strecke am Nordrand entlang (x wächst, kein Hindernis bis x = 46)
  placePlayer(fast, 5.5, 1.5, 0);
  placePlayer(aimed, 5.5, 1.5, 0);

  h.game.handleInput(fast, { seq: 1, forward: 1, yaw: 0, aim: false });
  h.game.handleInput(aimed, { seq: 1, forward: 1, yaw: 0, aim: true });
  h.ticks(30);

  const dFast = Math.hypot(fast.x - 5.5, fast.z - 1.5);
  const dAimed = Math.hypot(aimed.x - 5.5, aimed.z - 1.5);
  assert.strictEqual(aimed.input.aim, true, 'Server merkt sich das Zielen');
  assert.ok(dFast > 0.6, `Kontrolle: ohne Zielen muss der Spieler laufen (${dFast.toFixed(2)})`);
  assert.ok(
    dAimed < dFast * 0.75,
    `Zielen muss bremsen (${dAimed.toFixed(2)} vs ${dFast.toFixed(2)} Zellen)`
  );
});

test('200 Leben und Ziel-Konstanten sind gesetzt', () => {
  assert.strictEqual(CONFIG.PLAYER.maxHealth, 200);
  assert.ok(CONFIG.AIM.SPREAD_FACTOR > 0 && CONFIG.AIM.SPREAD_FACTOR < 1, 'Streuung sinkt beim Zielen');
  assert.ok(CONFIG.AIM.FOV_FACTOR > 0 && CONFIG.AIM.FOV_FACTOR < 1, 'Sichtfeld wird enger');
  assert.ok(CONFIG.PLAYER.aimSpeedFactor > 0 && CONFIG.PLAYER.aimSpeedFactor < 1, 'Zielen bremst');
});

test('Bots haben 50 Leben, Menschen 200 – im Snapshot mit maxHp', () => {
  const h = createHarness();
  const human = h.game.addPlayer('Mensch');
  h.game.startBots(1);
  const bot = [...h.game.players.values()].find((p) => p.isBot);

  assert.strictEqual(human.hp, CONFIG.PLAYER.maxHealth);
  assert.strictEqual(bot.hp, CONFIG.BOT_HEALTH);
  assert.strictEqual(bot.maxHp, CONFIG.BOT_HEALTH);
  assert.ok(CONFIG.BOT_HEALTH < CONFIG.PLAYER.maxHealth);

  const snap = h.game.buildSnapshot(human.id);
  const botSnap = snap.players.find((p) => p.id === bot.id);
  assert.strictEqual(botSnap.maxHp, CONFIG.BOT_HEALTH);
  assert.strictEqual(botSnap.bot, true);
  assert.strictEqual(snap.players.find((p) => p.id === human.id).maxHp, CONFIG.PLAYER.maxHealth);
});

test('Bots respawnen mit 50 Leben, Medkits heilen nicht darüber hinaus', () => {
  const h = createHarness();
  h.game.startBots(1);
  const bot = [...h.game.players.values()][0];

  h.game.killPlayer(bot, null, 0, h.clock.now);
  h.advance(CONFIG.RESPAWN_DELAY_MS + 100);
  h.ticks(1);
  assert.strictEqual(bot.alive, true);
  assert.strictEqual(bot.hp, CONFIG.BOT_HEALTH, 'Bot startet wieder mit 50 HP');

  bot.hp = 30;
  h.game.loot.length = 0;
  placePlayer(bot, 23.5, 2.5, 0);
  h.game.spawnLoot(bot.x, bot.z, 'medkit');
  h.ticks(1);
  assert.strictEqual(bot.hp, CONFIG.BOT_HEALTH, 'Medkit heilt höchstens bis zum Bot-Maximum');
});

test('Spawnzeiten: 15 s Wartezeit, 15 s Schutz, Bots warten kürzer', () => {
  assert.strictEqual(CONFIG.RESPAWN_DELAY_MS, 15000);
  assert.strictEqual(CONFIG.SPAWN_PROTECTION_MS, 15000);
  assert.ok(CONFIG.BOT_RESPAWN_MS < CONFIG.RESPAWN_DELAY_MS, 'Bots warten nicht 15 s');
});

test('Wartezeit nach dem Tod gilt auch serverseitig', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Ungeduldig');

  h.game.killPlayer(p, null, 0, h.clock.now);
  assert.strictEqual(h.game.handleRespawn(p), false, 'vor Ablauf der 15 s kein Wiedereinstieg');

  h.advance(CONFIG.RESPAWN_DELAY_MS - 200);
  assert.strictEqual(h.game.handleRespawn(p), false);

  h.advance(300);
  assert.strictEqual(h.game.handleRespawn(p), true);
  assert.strictEqual(p.alive, true);
});

test('Nach dem Wiedereinstieg 15 Sekunden Spawn-Schutz', () => {
  const h = createHarness();
  const shooter = h.game.addPlayer('Killer');
  const victim = h.game.addPlayer('Frisch');

  h.game.killPlayer(victim, null, 0, h.clock.now);
  h.advance(CONFIG.RESPAWN_DELAY_MS + 100);
  assert.strictEqual(h.game.handleRespawn(victim), true);
  assert.strictEqual(
    victim.spawnProtectedUntil - h.clock.now,
    CONFIG.SPAWN_PROTECTION_MS,
    'Schutz dauert 15 s'
  );

  // Schuss direkt nach dem Einsteigen prallt ab (freie Sicht am Nordrand)
  placePlayer(shooter, 5.5, 1.5, 0);
  placePlayer(victim, 8.5, 1.5, Math.PI);
  victim.history = [{ t: h.clock.now, x: 8.5, z: 1.5 }];
  h.game.handleInput(shooter, { seq: 1, fire: true, yaw: 0 });
  h.ticks(1);
  assert.strictEqual(victim.hp, CONFIG.PLAYER.maxHealth, 'Schutz blockt den Schuss');

  // Nach Ablauf des Schutzes zählt der Treffer
  h.advance(CONFIG.SPAWN_PROTECTION_MS + 100);
  victim.history = [{ t: h.clock.now, x: 8.5, z: 1.5 }];
  h.game.handleInput(shooter, { seq: 2, fire: true, yaw: 0 });
  h.ticks(1);
  assert.ok(victim.hp < CONFIG.PLAYER.maxHealth, 'danach nimmt der Spieler Schaden');
});

test('Der eigene Snapshot meldet den Spawn-Schutz (HUD-Chip)', () => {
  const h = createHarness();
  const p = h.game.addPlayer('Neu');
  h.game.killPlayer(p, null, 0, h.clock.now);
  h.advance(CONFIG.RESPAWN_DELAY_MS + 100);
  assert.strictEqual(h.game.handleRespawn(p), true);

  const snap = h.game.buildSnapshot(p.id);
  assert.strictEqual(snap.you.protected, true, 'Schutz aktiv direkt nach dem Einsteigen');
  assert.ok(snap.you.protectedIn > CONFIG.SPAWN_PROTECTION_MS - 1000);

  h.advance(CONFIG.SPAWN_PROTECTION_MS + 100);
  const later = h.game.buildSnapshot(p.id);
  assert.strictEqual(later.you.protected, false, 'nach 15 s ist der Schutz vorbei');
});
