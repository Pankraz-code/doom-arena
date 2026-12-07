'use strict';
/**
 * server/index.js
 * -----------------------------------------------------------------------------
 * Spielserver: liefert den Client über HTTP aus und betreibt danach den
 * autoritativen Spielzustand über WebSockets (`ws`).
 *
 * Start:  npm start   (bzw. `node server/index.js`)
 * Aufruf:  http://<IP-des-Servers>:3000
 *
 * Ein Prozess, ein Port: Der HTTP-Server liefert die Dateien aus /client und
 * /shared, der gleiche Server trägt die WebSocket-Verbindung unter /ws.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const CONFIG = require('../shared/config.js');
const { Game } = require('./game.js');

const ROOT_DIR = path.join(__dirname, '..');
const CLIENT_DIR = path.join(ROOT_DIR, 'client');
const SHARED_DIR = path.join(ROOT_DIR, 'shared');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// Fuer den Health-Check (/health) von Hosting-Anbietern wie Render.
// Wird in createGameServer() mit den echten Werten gefuellt.
const STARTED_AT = Date.now();
let healthInfo = () => ({ players: 0, maxPlayers: CONFIG.MAX_PLAYERS });

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---------------------------------------------------------------------------
// Statische Dateien
// ---------------------------------------------------------------------------

/**
 * Bildet eine URL auf eine Datei ab. Gibt null zurück, wenn der Pfad versucht,
 * aus den erlaubten Verzeichnissen auszubrechen (Path Traversal).
 */
function resolveStaticPath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null; // kaputtes Prozent-Encoding
  }

  const isShared = decoded.startsWith('/shared/');
  const base = isShared ? SHARED_DIR : CLIENT_DIR;
  const rel = decoded === '/' ? 'index.html' : decoded.slice(isShared ? '/shared/'.length : 1);

  const abs = path.resolve(base, rel);
  // Nur Dateien innerhalb des Basisverzeichnisses ausliefern.
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

function handleStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Methode nicht erlaubt');
    return;
  }

  // Health-Check: antwortet immer sofort, auch wenn gerade niemand spielt.
  if ((req.url || '').split('?')[0] === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(
      JSON.stringify(
        Object.assign(
          {
            ok: true,
            version: CONFIG.PROTOCOL_VERSION,
            uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
          },
          healthInfo()
        )
      )
    );
    return;
  }

  const abs = resolveStaticPath(req.url || '/');
  if (!abs) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Zugriff verweigert');
    return;
  }

  fs.stat(abs, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Nicht gefunden');
      return;
    }
    const type = MIME_TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stats.size,
      // Kein Caching: so sehen Mitspieler nach einem Server-Update sofort die
      // neue Version, ohne den Browser-Cache zu leeren.
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(abs);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

// ---------------------------------------------------------------------------
// Server-Aufbau
// ---------------------------------------------------------------------------

/**
 * Erzeugt HTTP- und WebSocket-Server (ohne zu lauschen, damit Tests einen
 * zufälligen Port verwenden können).
 */
function createGameServer(options = {}) {
  const httpServer = http.createServer(handleStatic);

  /** @type {Map<import('ws').WebSocket, {player: object|null, count: number, windowStart: number, alive: boolean}>} */
  const connections = new Map();

  // Der Spiel-Loop wird erst gestartet, wenn `startLoop` gerufen wird.
  let loopTimer = null;
  let snapshotTimer = null;
  let running = false;

  const game = new Game({
    send(playerId, message) {
      for (const [ws, state] of connections) {
        if (state.player && state.player.id === playerId) {
          safeSend(ws, message);
          return;
        }
      }
    },
    broadcast(message) {
      for (const [ws, state] of connections) {
        if (state.player) safeSend(ws, message);
      }
    },
  });

  // Aktuelle Spielerzahl nach aussen sichtbar machen (Health-Check).
  healthInfo = () => ({
    players: game.players.size,
    bots: game.botCount,
    maxPlayers: CONFIG.MAX_PLAYERS,
  });

  // Bots fuellen das Feld, damit auch allein etwas los ist. Tests und
  // Werkzeuge rufen createGameServer() ohne Optionen auf und bleiben bot-frei.
  const botCount = Math.max(0, Math.floor(options.bots || 0));
  if (botCount > 0) game.startBots(botCount);

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: CONFIG.MAX_MESSAGE_BYTES,
    // `perMessageDeflate` ist bei kleinen, häufigen Nachrichten nur Overhead.
    perMessageDeflate: false,
  });

  function safeSend(ws, message) {
    if (ws.readyState !== ws.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // Senden kann bei gleichzeitigem Verbindungsabbruch scheitern – die
      // Verbindung wird ohnehin gleich aufgeräumt.
    }
  }

  // --- Simulationsschleife (fixer Takt, geklemmte Delta-Zeit) ---------------
  let lastTick = Date.now();
  function tickOnce() {
    const now = Date.now();
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;
    game.tick(dt);
  }

  function sendSnapshots() {
    const now = Date.now();
    for (const [ws, state] of connections) {
      if (!state.player) continue;
      safeSend(ws, game.buildSnapshot(state.player.id, now));
    }
  }

  function startLoop() {
    if (running) return;
    running = true;
    lastTick = Date.now();
    loopTimer = setInterval(tickOnce, 1000 / CONFIG.TICK_HZ);
    snapshotTimer = setInterval(sendSnapshots, 1000 / CONFIG.SNAPSHOT_HZ);
  }

  function stopLoop() {
    running = false;
    if (loopTimer) clearInterval(loopTimer);
    if (snapshotTimer) clearInterval(snapshotTimer);
    loopTimer = null;
    snapshotTimer = null;
  }

  // --- Verbindungs-Handling -------------------------------------------------
  wss.on('connection', (ws, req) => {
    const state = { player: null, count: 0, windowStart: Date.now(), alive: true, ip: req.socket.remoteAddress };
    connections.set(ws, state);

    // Ein Client, der nie "join" schickt, fliegt nach 10 s raus.
    const joinTimeout = setTimeout(() => {
      if (!state.player) {
        safeSend(ws, { t: 'error', code: 'join_timeout', message: 'Kein Beitritt gesendet.' });
        ws.close(4000, 'join timeout');
      }
    }, 10000);

    ws.on('pong', () => {
      state.alive = true;
    });

    ws.on('error', () => {
      // Fehler führt zum 'close'-Event; dort wird aufgeräumt.
    });

    ws.on('close', () => {
      clearTimeout(joinTimeout);
      if (state.player) {
        game.removePlayer(state.player.id);
        state.player = null;
      }
      connections.delete(ws);
    });

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;

      // Rate-Limit: schützt vor versehentlichen Endlosschleifen im Client und
      // vor simplen Flood-Angriffen.
      const now = Date.now();
      if (now - state.windowStart > 1000) {
        state.windowStart = now;
        state.count = 0;
      }
      if (++state.count > CONFIG.MAX_INPUT_RATE * 3) {
        safeSend(ws, { t: 'error', code: 'rate_limit', message: 'Zu viele Nachrichten.' });
        ws.close(4008, 'rate limit');
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        safeSend(ws, { t: 'error', code: 'bad_json', message: 'Ungültiges JSON.' });
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;

      try {
        handleMessage(ws, state, msg, joinTimeout);
      } catch (err) {
        console.error('[server] Fehler beim Verarbeiten einer Nachricht:', err);
        safeSend(ws, { t: 'error', code: 'internal', message: 'Serverfehler.' });
      }
    });
  });

  function handleMessage(ws, state, msg, joinTimeout) {
    // Vor dem Beitritt ist nur "join" erlaubt.
    if (!state.player) {
      if (msg.t === 'join') {
        if (Number(msg.version) !== CONFIG.PROTOCOL_VERSION) {
          safeSend(ws, {
            t: 'error',
            code: 'version',
            message: 'Client und Server haben unterschiedliche Versionen. Seite neu laden (Strg+F5).',
          });
          ws.close(4001, 'version mismatch');
          return;
        }
        if (game.isFull()) {
          safeSend(ws, {
            t: 'error',
            code: 'server_full',
            message: `Server voll (${CONFIG.MAX_PLAYERS} Spieler). Bitte später erneut versuchen.`,
          });
          ws.close(4002, 'server full');
          return;
        }
        const player = game.addPlayer(msg.name);
        if (!player) {
          safeSend(ws, { t: 'error', code: 'server_full', message: 'Server voll.' });
          ws.close(4002, 'server full');
          return;
        }
        state.player = player;
        clearTimeout(joinTimeout);
        safeSend(ws, {
          t: 'welcome',
          id: player.id,
          name: player.name,
          color: player.color,
          version: CONFIG.PROTOCOL_VERSION,
          serverTime: Date.now(),
          maxPlayers: CONFIG.MAX_PLAYERS,
        });
        console.log(`[server] ${player.name} (${state.ip}) ist beigetreten. Spieler: ${game.playerCount}`);
      }
      return;
    }

    const player = state.player;
    switch (msg.t) {
      case 'input':
        game.handleInput(player, msg);
        break;
      case 'reload':
        game.handleReload(player);
        break;
      case 'respawn':
        // Nach dem Tod aus dem Menü zurück ins Spiel (gleicher Spieler).
        game.handleRespawn(player);
        break;
      case 'rtt':
        // Vom Client gemessene Laufzeit – Basis für die Lag-Kompensation.
        player.rtt = Math.max(0, Math.min(400, Number(msg.rtt) || 0));
        break;
      case 'ping':
        safeSend(ws, { t: 'pong', ts: msg.ts });
        break;
      // Unbekannte Nachrichten werden still ignoriert (robust gegen
      // Fehlversionen und Tippfehler im Client).
      default:
        break;
    }
  }

  // --- Heartbeat: tote Verbindungen erkennen --------------------------------
  const heartbeat = setInterval(() => {
    for (const [ws, state] of connections) {
      if (!state.alive) {
        ws.terminate();
        continue;
      }
      state.alive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, CONFIG.HEARTBEAT_MS);

  return {
    httpServer,
    wss,
    game,
    startLoop,
    stopLoop,
    /** Startet das Lauschen und die Simulation. */
    listen(port = PORT, host = HOST) {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          httpServer.removeListener('error', reject);
          const actualPort = httpServer.address().port;
          startLoop();
          resolve(actualPort);
        });
      });
    },
    /** Beendet alles sauber (für Tests und Strg+C). */
    close() {
      return new Promise((resolve) => {
        stopLoop();
        clearInterval(heartbeat);
        for (const ws of connections.keys()) {
          try {
            ws.terminate();
          } catch {
            /* ignore */
          }
        }
        connections.clear();
        wss.close(() => {
          httpServer.close(() => resolve());
          // Falls keine Verbindungen mehr offen sind, schließt close() sofort.
          setTimeout(resolve, 200);
        });
      });
    },
  };
}

/** Alle IPv4-Adressen im LAN ausgeben, damit Mitspieler wissen, wohin sie verbinden. */
function localAddresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        result.push({ name, address: net.address });
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Direktstart (`node server/index.js`)
// ---------------------------------------------------------------------------
if (require.main === module) {
  // BOTS=0 beim Start deaktiviert die Server-Bots (z. B. fuer Turniere).
  const bots = process.env.BOTS === undefined ? CONFIG.BOTS : Number(process.env.BOTS) || 0;
  const app = createGameServer({ bots });

  app
    .listen()
    .then((port) => {
      console.log('');
      console.log('  ╔══════════════════════════════════════════════════════╗');
      console.log('  ║   DOOM ARENA – Deathmatch-Server läuft                ║');
      console.log('  ╚══════════════════════════════════════════════════════╝');
      console.log('');
      console.log(`  Lokal:      http://localhost:${port}`);
      console.log(`  Bots:       ${app.game.botCount} (mit BOTS=0 abschaltbar)`);
      const addrs = localAddresses();
      if (addrs.length === 0) {
        console.log('  Netzwerk:   (keine LAN-Adresse gefunden)');
      }
      for (const a of addrs) {
        console.log(`  Netzwerk:   http://${a.address}:${port}   (${a.name})`);
      }
      console.log('');
      console.log('  Mitspieler öffnen die Netzwerk-Adresse im Browser.');
      console.log(`  Max. Spieler: ${CONFIG.MAX_PLAYERS} · Strg+C beendet den Server.`);
      console.log('');
    })
    .catch((err) => {
      if (err && err.code === 'EADDRINUSE') {
        console.error(`\n  Port ${PORT} ist bereits belegt. Anderen Port wählen:  PORT=3001 npm start\n`);
      } else {
        console.error('\n  Server konnte nicht starten:', err);
      }
      process.exit(1);
    });

  const shutdown = () => {
    console.log('\n[server] Wird beendet …');
    app.close().then(() => process.exit(0));
    // Notausstieg, falls eine Verbindung das Schließen blockiert.
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createGameServer, resolveStaticPath };
