'use strict';
/**
 * tests/integration.test.js
 * Startet den echten Server (HTTP + WebSocket) auf einem freien Port und prüft
 * das Zusammenspiel: statische Auslieferung, Beitritt, Snapshots, Schüsse,
 * Treffer, Kill, Respawn, Versionsprüfung und "Server voll".
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const WebSocket = require('ws');

const CONFIG = require('../shared/config.js');
const { createGameServer } = require('../server/index.js');

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------

/** Server auf freiem Port starten (nur lokal erreichbar). */
async function startServer() {
  const app = createGameServer();
  const port = await app.listen(0, '127.0.0.1');
  return { app, port };
}

/** HTTP-Anfrage ohne Follow-up: liefert Status und Body. */
function request(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** WebSocket-Testclient mit Wartefunktion für bestimmte Nachrichten. */
function connectClient(port, name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const received = [];
  const waiters = new Set();
  const closed = { code: null };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    received.push(msg);
    for (const waiter of [...waiters]) {
      if (waiter.predicate(msg)) {
        waiters.delete(waiter);
        waiter.resolve(msg);
      }
    }
  });

  ws.on('close', (code) => {
    closed.code = code;
    for (const waiter of [...waiters]) {
      if (waiter.predicate({ t: '__close__', code })) {
        waiters.delete(waiter);
        waiter.resolve({ t: '__close__', code });
      }
    }
  });

  const client = {
    ws,
    received,
    closed,
    name,
    open: () =>
      new Promise((resolve, reject) => {
        if (ws.readyState === WebSocket.OPEN) return resolve();
        ws.once('open', resolve);
        ws.once('error', reject);
      }),
    send: (msg) => ws.send(JSON.stringify(msg)),
    /** Wartet auf die erste passende Nachricht (auch bereits empfangene). */
    waitFor(predicate, timeoutMs = 4000) {
      const existing = received.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve };
        waiters.add(waiter);
        const timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`Timeout: Nachricht nicht erhalten (${name})`));
        }, timeoutMs);
        const wrapped = waiter.resolve;
        waiter.resolve = (msg) => {
          clearTimeout(timer);
          wrapped(msg);
        };
      });
    },
    join: async (version = CONFIG.PROTOCOL_VERSION) => {
      await client.open();
      client.send({ t: 'join', name, version });
      return client.waitFor((m) => m.t === 'welcome' || m.t === 'error');
    },
    close: () =>
      new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once('close', resolve);
        ws.close();
      }),
  };
  return client;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('HTTP: liefert Client, geteilte Module und blockt Path Traversal', async (t) => {
  const { app, port } = await startServer();
  t.after(() => app.close());

  const index = await request(port, '/');
  assert.strictEqual(index.status, 200);
  assert.match(index.headers['content-type'], /text\/html/);
  assert.match(index.body, /Doom Arena/);

  const map = await request(port, '/shared/map.js');
  assert.strictEqual(map.status, 200);
  assert.match(map.headers['content-type'], /javascript/);
  assert.match(map.body, /SPAWN_POINTS/);

  const css = await request(port, '/css/style.css');
  assert.strictEqual(css.status, 200);

  const missing = await request(port, '/gibt-es-nicht.js');
  assert.strictEqual(missing.status, 404);

  const traversal = await request(port, '/../package.json');
  assert.strictEqual(traversal.status, 403, 'Path Traversal muss abgelehnt werden');

  const traversalShared = await request(port, '/shared/../package.json');
  assert.strictEqual(traversalShared.status, 403);
});

test('WebSocket: Beitritt, Snapshots und gegenseitige Sichtbarkeit', async (t) => {
  const { app, port } = await startServer();
  const a = connectClient(port, 'Anna');
  const b = connectClient(port, 'Bert');
  t.after(async () => {
    await a.close();
    await b.close();
    await app.close();
  });

  const welcomeA = await a.join();
  assert.strictEqual(welcomeA.t, 'welcome');
  assert.strictEqual(welcomeA.name, 'Anna');

  const welcomeB = await b.join();
  assert.notStrictEqual(welcomeA.id, welcomeB.id, 'jeder Spieler braucht eine eigene ID');

  // Beide müssen den anderen im Snapshot sehen.
  const snapA = await a.waitFor((m) => m.t === 'snap' && m.players.length === 2);
  const snapB = await b.waitFor((m) => m.t === 'snap' && m.players.length === 2);
  assert.deepStrictEqual(
    snapA.players.map((p) => p.name).sort(),
    ['Anna', 'Bert']
  );
  assert.strictEqual(snapB.you.id, welcomeB.id);
  assert.strictEqual(snapA.you.id, welcomeA.id);
  assert.ok(snapA.crates.length > 0, 'Snapshots enthalten die Munitionskisten');

  // Eingabe wird übernommen: der Server bewegt den Spieler.
  const startX = snapA.you.x;
  const startZ = snapA.you.z;
  a.send({ t: 'input', seq: 1, forward: 1, strafe: 0, yaw: 0, fire: false });
  await new Promise((r) => setTimeout(r, 600));
  const moved = await a.waitFor(
    (m) => m.t === 'snap' && Math.hypot(m.you.x - startX, m.you.z - startZ) > 0.3
  );
  assert.ok(moved, 'Spieler sollte sich bewegt haben');
});

test('WebSocket: Schuss, Treffer, Kill und Respawn laufen über die Leitung', async (t) => {
  const { app, port } = await startServer();
  const a = connectClient(port, 'Schütze');
  const b = connectClient(port, 'Ziel');
  t.after(async () => {
    await a.close();
    await b.close();
    await app.close();
  });

  const welcomeA = await a.join();
  const welcomeB = await b.join();

  // Positionen serverseitig setzen (der Server ist autoritativ, es gibt keinen
  // "Position setzen"-Befehl – hier greift der Test direkt auf das Spiel zu).
  const shooter = app.game.players.get(welcomeA.id);
  const victim = app.game.players.get(welcomeB.id);
  Object.assign(shooter, { x: 1.5, z: 1.5, yaw: Math.PI / 2, hp: 100 });
  Object.assign(victim, { x: 1.5, z: 4.5, yaw: -Math.PI / 2, hp: 20 });
  const now = Date.now();
  shooter.history = [{ t: now, x: 1.5, z: 1.5 }];
  victim.history = [{ t: now, x: 1.5, z: 4.5 }];
  victim.spawnProtectedUntil = 0;

  a.send({ t: 'input', seq: 1, forward: 0, strafe: 0, yaw: Math.PI / 2, fire: true });

  const hit = await a.waitFor((m) => m.t === 'hit');
  assert.strictEqual(hit.target, welcomeB.id);
  assert.ok(hit.dmg > 0);

  const damaged = await b.waitFor((m) => m.t === 'damaged');
  assert.strictEqual(damaged.from, welcomeA.id);

  const kill = await a.waitFor((m) => m.t === 'kill');
  assert.strictEqual(kill.killerId, welcomeA.id);
  assert.strictEqual(kill.victimId, welcomeB.id);

  // Score steigt, Opfer ist tot
  const snap = await a.waitFor(
    (m) => m.t === 'snap' && m.players.some((p) => p.id === welcomeB.id && !p.alive)
  );
  const shooterState = snap.players.find((p) => p.id === welcomeA.id);
  assert.strictEqual(shooterState.score, 1);

  // Menschen bleiben tot, bis der Client "respawn" schickt (Menü-Klick).
  await new Promise((r) => setTimeout(r, CONFIG.RESPAWN_DELAY_MS + 300));
  const stillDead = await b.waitFor((m) => m.t === 'snap' && m.you && m.you.alive === false, 4000);
  assert.strictEqual(stillDead.you.alive, false, 'ohne Menü-Klick kein automatischer Respawn');

  b.send({ t: 'respawn' });
  const respawned = await b.waitFor((m) => m.t === 'respawned', 6000);
  assert.strictEqual(respawned.t, 'respawned');
  assert.strictEqual(respawned.score, 0, 'Punkte werden mitgeschickt');

  // Client darf danach nicht mehr feuern (Feuerrate/Schuss wird neu bewertet)
  a.send({ t: 'input', seq: 2, forward: 0, strafe: 0, yaw: Math.PI / 2, fire: false });
  await new Promise((r) => setTimeout(r, 200));
});

test('WebSocket: falsche Protokollversion wird klar abgelehnt', async (t) => {
  const { app, port } = await startServer();
  const client = connectClient(port, 'Alt');
  t.after(async () => {
    await client.close();
    await app.close();
  });

  const reply = await client.join(CONFIG.PROTOCOL_VERSION + 1);
  assert.strictEqual(reply.t, 'error');
  assert.strictEqual(reply.code, 'version');
});

test('WebSocket: voller Server meldet server_full statt still zu hängen', async (t) => {
  const { app, port } = await startServer();
  const clients = [];
  t.after(async () => {
    for (const c of clients) await c.close();
    await app.close();
  });

  for (let i = 0; i < CONFIG.MAX_PLAYERS; i++) {
    const c = connectClient(port, `P${i}`);
    clients.push(c);
    const reply = await c.join();
    assert.strictEqual(reply.t, 'welcome', `Spieler ${i} sollte beitreten können`);
  }

  const extra = connectClient(port, 'Zuviel');
  clients.push(extra);
  const reply = await extra.join();
  assert.strictEqual(reply.t, 'error');
  assert.strictEqual(reply.code, 'server_full');
});

test('WebSocket: ungültiges JSON und unbekannte Nachrichten stören das Spiel nicht', async (t) => {
  const { app, port } = await startServer();
  const client = connectClient(port, 'Robust');
  t.after(async () => {
    await client.close();
    await app.close();
  });

  await client.join();
  client.ws.send('{ das ist kein json');
  client.send({ t: 'unbekannt', foo: 1 });
  client.send({ t: 'input', seq: 1, forward: 'abc', yaw: null, weapon: 999 });

  // Der Server antwortet weiterhin mit Snapshots und bleibt stabil.
  const snap = await client.waitFor((m) => m.t === 'snap');
  assert.ok(snap.players.length === 1);
  assert.ok(Number.isFinite(snap.you.x) && Number.isFinite(snap.you.z));
});
