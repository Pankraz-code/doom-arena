'use strict';
/**
 * server/game.js
 * -----------------------------------------------------------------------------
 * Autoritative Spielsimulation. Der Server besitzt den einzigen gültigen
 * Weltzustand: Er bewegt alle Spieler, prüft Treffer, verwaltet Munition,
 * Punkte, Respawn und Munitionskisten. Clients schicken nur Eingaben und
 * zeichnen, was der Server ihnen schickt.
 *
 * Die Klasse ist bewusst frei von Netzwerkcode (WebSocket, HTTP): Sie bekommt
 * `send`/`broadcast`-Callbacks injiziert. Dadurch lässt sie sich in Tests ohne
 * echten Server komplett durchsimulieren.
 */

const CONFIG = require('../shared/config.js');
const MAP = require('../shared/map.js');
const { WEAPONS, CRATE_TYPES, damageAtDistance } = require('../shared/weapons.js');
const { stepMovement, normalizeAngle } = require('../shared/movement.js');
const { createBotBrain, updateBot } = require('./bots.js');

const PLAYER_CFG = CONFIG.PLAYER;

/** Namen bereinigen: Steuerzeichen raus, Länge begrenzen. */
function sanitizeName(raw) {
  if (typeof raw !== 'string') return 'Spieler';
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PLAYER_CFG.maxNameLength);
  return cleaned.length > 0 ? cleaned : 'Spieler';
}

/** Zahl aus einer Client-Nachricht robust einlesen (NaN/Objekte abwehren). */
function finiteOr(value, fallback) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

class Game {
  /**
   * @param {{send?:Function, broadcast?:Function, now?:Function}} transport
   */
  constructor(transport = {}) {
    this.map = MAP;
    this.config = CONFIG;
    this.weapons = WEAPONS;

    this.send = transport.send || (() => {});
    this.broadcast = transport.broadcast || (() => {});
    this.clock = transport.now || (() => Date.now());

    /** @type {Map<number, object>} */
    this.players = new Map();
    this.nextId = 1;
    this.tickCount = 0;

    /** Munitionskisten mit Respawn-Zeitpunkt (0 = sofort verfügbar). */
    this.crates = MAP.CRATE_SPAWNS.map((c, i) => ({
      id: i,
      x: c.x,
      z: c.z,
      type: c.type,
      nextAt: 0,
    }));

    /**
     * Loot, das getötete Spieler und Bots fallen lassen. Jeder Eintrag ist
     * {id, x, z, kind, expireAt}; `kind` ist "medkit", "rifle" oder "shotgun".
     */
    this.loot = [];
    this.nextLootId = 1;

    /** Anzahl der aktuell laufenden Bots (nur zur Anzeige/Statistik). */
    this.botCount = 0;
  }

  // ---------------------------------------------------------------- Spieler --
  get playerCount() {
    return this.players.size;
  }

  isFull() {
    return this.players.size >= CONFIG.MAX_PLAYERS;
  }

  /**
   * Neuen Spieler anlegen und an einen freien Spawnpunkt setzen.
   * @returns {object|null} Spieler oder null, wenn der Server voll ist
   */
  addPlayer(rawName, options = {}) {
    const isBot = options.isBot === true;
    // Menschen haben Vorrang: ist der Server voll, weicht ein Bot.
    if (this.isFull()) {
      if (isBot || !this.removeBot()) return null;
    }

    const id = this.nextId++;
    const colorIndex = (id - 1) % CONFIG.COLORS.length;
    const player = {
      id,
      name: sanitizeName(rawName),
      color: CONFIG.COLORS[colorIndex],
      isBot,
      brain: isBot ? createBotBrain() : null,

      // Position & Bewegung
      x: 0,
      z: 0,
      vx: 0,
      vz: 0,
      yaw: 0,
      pitch: 0,

      // Kampfzustand
      // Bots haben weniger Leben als Menschen (CONFIG.BOT_HEALTH).
      maxHp: isBot ? CONFIG.BOT_HEALTH : PLAYER_CFG.maxHealth,
      hp: isBot ? CONFIG.BOT_HEALTH : PLAYER_CFG.maxHealth,
      alive: true,
      respawnAt: 0,
      spawnProtectedUntil: 0,
      weapon: 0,
      mags: WEAPONS.map((w) => w.magSize),
      reserves: WEAPONS.map((w) => w.reserveStart),
      reloadUntil: 0,
      reloadWeapon: -1,
      lastFireAt: 0,

      // Punkte
      score: 0,
      kills: 0,
      deaths: 0,

      // Netzwerk
      input: { forward: 0, strafe: 0, yaw: 0, sprint: false, fire: false, aim: false, weapon: 0 },
      lastSeq: 0,
      rtt: 0,

      // Verlauf für Lag-Kompensation ({t, x, z})
      history: [],
    };

    const spawn = this.chooseSpawn(player);
    player.x = spawn.x;
    player.z = spawn.z;
    player.yaw = this.angleTowardsCenter(spawn);

    this.players.set(id, player);
    if (isBot) this.botCount++;
    this.recordHistory(player);

    this.broadcast({ t: 'join', id: player.id, name: player.name, color: player.color, bot: isBot });
    return player;
  }

  removePlayer(id) {
    const player = this.players.get(id);
    if (!player) return null;
    this.players.delete(id);
    if (player.isBot) this.botCount = Math.max(0, this.botCount - 1);
    this.broadcast({ t: 'leave', id, name: player.name, bot: player.isBot === true });
    return player;
  }

  /**
   * Bots ins Spiel setzen (beim Serverstart). Sie füllen das Feld auf und
   * weichen automatisch, sobald echte Spieler den Platz brauchen.
   */
  startBots(count) {
    const names = CONFIG.BOT_NAMES;
    for (let i = 0; i < count; i++) {
      if (this.isFull()) break;
      const name = names[(this.botCount + i) % names.length];
      this.addPlayer(name, { isBot: true });
    }
    return this.botCount;
  }

  /** Einen Bot entfernen (Platz für einen Menschen schaffen). @returns {boolean} */
  removeBot() {
    for (const player of this.players.values()) {
      if (player.isBot) {
        this.removePlayer(player.id);
        return true;
      }
    }
    return false;
  }

  /** Spawnpunkt mit maximalem Abstand zu lebenden Gegnern wählen. */
  chooseSpawn(player) {
    const others = [...this.players.values()].filter((p) => p.alive && p !== player);
    let best = null;
    let bestScore = -Infinity;
    for (const sp of this.map.SPAWN_POINTS) {
      if (this.map.circleBlocked(sp.x, sp.z, PLAYER_CFG.radius + 0.02)) continue;
      let minDist = 60;
      for (const o of others) {
        minDist = Math.min(minDist, Math.hypot(o.x - sp.x, o.z - sp.z));
      }
      // Kleiner Zufallsanteil, damit Respawns nicht deterministisch sind.
      const score = minDist + Math.random() * 2.5;
      if (score > bestScore) {
        bestScore = score;
        best = sp;
      }
    }
    return best || this.map.SPAWN_POINTS[0];
  }

  /** Blickrichtung, die in Richtung Kartenmitte zeigt (nicht in die Wand). */
  angleTowardsCenter(pos) {
    return Math.atan2(this.map.HEIGHT / 2 - pos.z, this.map.WIDTH / 2 - pos.x);
  }

  // --------------------------------------------------------------- Eingaben --
  /**
   * Verarbeitet eine Input-Nachricht des Clients.
   * Alle Werte werden geklemmt/geprüft, damit ein manipulierter Client weder
   * durch die Wand fliegen noch ungültige Waffen erzeugen kann.
   */
  handleInput(player, msg) {
    const seq = Math.floor(finiteOr(msg.seq, 0));
    if (seq > 0 && seq <= player.lastSeq) return; // veraltete Pakete verwerfen
    if (seq > 0) player.lastSeq = seq;

    player.input.forward = clamp(finiteOr(msg.forward, 0), -1, 1);
    player.input.strafe = clamp(finiteOr(msg.strafe, 0), -1, 1);
    player.input.sprint = msg.sprint === true;
    player.input.fire = msg.fire === true;
    // Zielen (Rechtsklick/Maus oder Touch-Zielknopf) – reduziert die Streuung.
    player.input.aim = msg.aim === true;

    const yaw = finiteOr(msg.yaw, player.yaw);
    player.input.yaw = normalizeAngle(yaw);
    player.pitch = clamp(finiteOr(msg.pitch, 0), -PLAYER_CFG.maxPitch, PLAYER_CFG.maxPitch);

    // Waffenwechsel: nur gültige Indizes, Nachladen wird dabei abgebrochen.
    const weapon = Math.floor(finiteOr(msg.weapon, player.weapon));
    if (weapon >= 0 && weapon < this.weapons.length && weapon !== player.weapon) {
      player.weapon = weapon;
      player.reloadUntil = 0;
      player.reloadWeapon = -1;
    }
  }

  /**
   * Wunsch des Clients, nach dem Tod wieder einzusteigen. Der Spieler behält
   * Name, Punkte und Statistik – nur Leben, Waffe und Munition werden neu
   * gesetzt. @returns {boolean} true, wenn der Spieler wieder im Spiel ist
   */
  handleRespawn(player) {
    if (!player || player.isBot || player.alive) return false;
    const now = this.clock();
    // Die Wartezeit gilt auch für Clients, die sich nicht an den Countdown halten.
    if (now < player.respawnAt) return false;
    this.respawn(player, now);
    return true;
  }

  /** Nachladen starten (Wunsch des Clients, geprüft und getimt vom Server). */
  handleReload(player) {
    this.startReload(player, this.clock());
  }

  startReload(player, now) {
    const weapon = this.weapons[player.weapon];
    if (!player.alive) return;
    if (player.reloadUntil > now) return; // läuft schon
    if (player.mags[player.weapon] >= weapon.magSize) return; // Magazin voll
    const reserve = player.reserves[player.weapon];
    if (!weapon.infinite && reserve <= 0) return; // keine Munition übrig
    player.reloadUntil = now + weapon.reloadTime * 1000;
    player.reloadWeapon = player.weapon;
  }

  finishReload(player) {
    const wIndex = player.reloadWeapon;
    player.reloadUntil = 0;
    player.reloadWeapon = -1;
    if (wIndex < 0) return;
    const weapon = this.weapons[wIndex];
    const needed = weapon.magSize - player.mags[wIndex];
    if (needed <= 0) return;
    if (weapon.infinite) {
      player.mags[wIndex] = weapon.magSize;
    } else {
      const take = Math.min(needed, player.reserves[wIndex]);
      player.mags[wIndex] += take;
      player.reserves[wIndex] -= take;
    }
  }

  // ------------------------------------------------------------------ Tick --
  /**
   * Ein Simulationsschritt.
   * @param {number} dt Sekunden seit dem letzten Tick (wird geklemmt)
   */
  tick(dt) {
    const now = this.clock();
    dt = clamp(dt, 0.001, 0.1);
    this.tickCount++;

    for (const player of this.players.values()) {
      // Nachladen abschließen
      if (player.reloadUntil > 0 && now >= player.reloadUntil) {
        this.finishReload(player);
      }

      if (!player.alive) {
        // Bots finden von selbst zurück ins Spiel. Menschen kommen über das
        // Menü (Nachricht "respawn") – wer das nicht tut, gibt den Platz frei.
        if (player.isBot) {
          if (now >= player.respawnAt) this.respawn(player, now);
        } else if (CONFIG.RESPAWN_AUTO && now >= player.respawnAt) {
          this.respawn(player, now);
        } else if (player.diedAt && now - player.diedAt > CONFIG.DEAD_TIMEOUT_MS) {
          this.removePlayer(player.id);
        }
        continue;
      }

      // Bots treffen ihre Entscheidungen selbst – gleiche Physik wie Menschen.
      if (player.isBot) updateBot(player, this, dt, now);

      // Bewegung (identische Funktion wie die Client-Vorhersage)
      stepMovement(player, player.input, dt, this.map, CONFIG);

      // Feuern: der Server prüft Feuerrate, Munition und Nachladezeiten selbst.
      if (player.input.fire) this.tryFire(player, now);

      this.recordHistory(player);
    }

    this.updateCrates(now);
    this.updateLoot(now);
  }

  /** Positionsverlauf für die Lag-Kompensation (max. 1,5 s). */
  recordHistory(player) {
    const now = this.clock();
    player.history.push({ t: now, x: player.x, z: player.z });
    const cutoff = now - 1500;
    while (player.history.length > 2 && player.history[0].t < cutoff) player.history.shift();
  }

  /**
   * Position eines Spielers zu einem Zeitpunkt in der Vergangenheit.
   * Grundlage der Lag-Kompensation: Der Schütze hat den Gegner ja auch um die
   * Interpolationsverzögerung "verspätet" gesehen.
   */
  positionAt(player, t) {
    const h = player.history;
    if (h.length === 0) return { x: player.x, z: player.z };
    if (t >= h[h.length - 1].t) return { x: h[h.length - 1].x, z: h[h.length - 1].z };
    if (t <= h[0].t) return { x: h[0].x, z: h[0].z };
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1];
      const b = h[i];
      if (t >= a.t && t <= b.t) {
        const f = (t - a.t) / (b.t - a.t || 1);
        return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f };
      }
    }
    return { x: player.x, z: player.z };
  }

  /** Wie weit die Welt für diesen Schützen zurückgespult wird (ms). */
  rewindFor(player) {
    const lag = Math.min(player.rtt / 2, 150);
    return Math.min(CONFIG.MAX_REWIND_MS, CONFIG.INTERPOLATION_DELAY_MS + lag);
  }

  // ----------------------------------------------------------------- Waffen --
  /**
   * Ein Schuss (bzw. eine Schrotgarbe). Server prüft Feuerrate und Munition,
   * castet pro Kugel einen Strahl, berücksichtigt Wände und wendet Schaden an.
   */
  tryFire(player, now) {
    const weapon = this.weapons[player.weapon];
    if (now - player.lastFireAt < weapon.cooldown * 1000) return;

    if (player.mags[player.weapon] <= 0) {
      this.startReload(player, now);
      return;
    }
    if (player.reloadUntil > 0) return;

    player.mags[player.weapon] -= 1;
    player.lastFireAt = now;

    this.broadcast({
      t: 'shot',
      id: player.id,
      weapon: player.weapon,
      x: Math.round(player.x * 100) / 100,
      z: Math.round(player.z * 100) / 100,
      yaw: Math.round(player.yaw * 1000) / 1000,
    });

    const rewindT = now - this.rewindFor(player);
    const targets = [];
    for (const other of this.players.values()) {
      if (other === player || !other.alive) continue;
      const pos = this.positionAt(other, rewindT);
      targets.push({ player: other, x: pos.x, z: pos.z });
    }

    /** Schaden pro getroffenem Spieler sammeln (Schrot = ein Trefferbericht). */
    const damageByTarget = new Map();

    // Beim Zielen streut die Waffe deutlich weniger.
    const spreadScale = player.input.aim ? CONFIG.AIM.SPREAD_FACTOR : 1;

    for (let pellet = 0; pellet < weapon.pellets; pellet++) {
      const spread = (Math.random() - 0.5) * 2 * weapon.spread * spreadScale;
      const angle = player.yaw + spread;
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);

      // Wand im Weg? Dann ist hinter der Wand kein Treffer möglich.
      const wall = this.map.castRay(player.x, player.z, dx, dz, weapon.range);
      const maxDist = wall.hit ? Math.min(wall.dist, weapon.range) : weapon.range;

      let best = null;
      let bestDist = maxDist;

      for (const target of targets) {
        const relX = target.x - player.x;
        const relZ = target.z - player.z;
        const along = relX * dx + relZ * dz; // Distanz entlang des Strahls
        if (along <= 0.1 || along >= bestDist) continue;
        // Senkrechter Abstand des Gegners vom Strahl (2D-Kreistest)
        const perp = Math.abs(relX * dz - relZ * dx);
        if (perp <= PLAYER_CFG.radius + 0.12) {
          best = target.player;
          bestDist = along;
        }
      }

      if (!best) continue;
      const dmg = damageAtDistance(weapon, bestDist);
      const entry = damageByTarget.get(best.id) || { player: best, dmg: 0 };
      entry.dmg += dmg;
      damageByTarget.set(best.id, entry);
    }

    for (const { player: target, dmg } of damageByTarget.values()) {
      // Bots teilen weniger aus als Menschen (CONFIG.BOT_AI.DAMAGE_FACTOR).
      const scale = player.isBot ? (CONFIG.BOT_AI ? CONFIG.BOT_AI.DAMAGE_FACTOR : 1) : 1;
      const applied = this.applyDamage(target, player, dmg * scale, player.weapon, now);
      if (applied > 0) {
        this.send(player.id, {
          t: 'hit',
          target: target.id,
          dmg: Math.round(applied),
          killed: !target.alive,
        });
      }
    }
  }

  /**
   * Schaden anwenden. Respektiert Spawn-Schutz und löst ggf. den Tod aus.
   * @returns {number} tatsächlich zugefügter Schaden
   */
  applyDamage(target, attacker, amount, weaponIndex, now) {
    if (!target.alive || amount <= 0) return 0;
    if (now < target.spawnProtectedUntil) return 0;

    const dealt = Math.min(target.hp, amount);
    target.hp -= amount;

    this.send(target.id, {
      t: 'damaged',
      from: attacker.id,
      fromName: attacker.name,
      dmg: Math.round(dealt),
      hp: Math.max(0, Math.round(target.hp)),
    });

    if (target.hp <= 0) {
      target.hp = 0;
      this.killPlayer(target, attacker, weaponIndex, now);
    }
    return dealt;
  }

  killPlayer(target, attacker, weaponIndex, now) {
    target.alive = false;
    target.diedAt = now;
    // Bots kommen schneller zurück als Menschen (die warten im Menü).
    target.respawnAt = now + (target.isBot ? CONFIG.BOT_RESPAWN_MS : CONFIG.RESPAWN_DELAY_MS);
    target.deaths++;
    target.vx = 0;
    target.vz = 0;
    target.input.fire = false;

    if (attacker && attacker !== target) {
      attacker.score++;
      attacker.kills++;
    }

    this.dropLoot(target);

    this.broadcast({
      t: 'kill',
      killerId: attacker ? attacker.id : 0,
      killer: attacker ? attacker.name : '',
      victimId: target.id,
      victim: target.name,
      weapon: weaponIndex,
    });
  }

  /** Respawn nach Ablauf der Wartezeit: volle HP, Pistole, volle Munition. */
  respawn(player, now) {
    const spawn = this.chooseSpawn(player);
    player.x = spawn.x;
    player.z = spawn.z;
    player.vx = 0;
    player.vz = 0;
    player.yaw = this.angleTowardsCenter(spawn);
    player.hp = player.maxHp || PLAYER_CFG.maxHealth;
    player.alive = true;
    player.respawnAt = 0;
    player.spawnProtectedUntil = now + CONFIG.SPAWN_PROTECTION_MS;
    player.weapon = 0;
    player.reloadUntil = 0;
    player.reloadWeapon = -1;
    player.lastFireAt = 0;
    player.mags = this.weapons.map((w) => w.magSize);
    player.reserves = this.weapons.map((w) => w.reserveStart);
    player.history.length = 0;
    player.diedAt = 0;
    // Neue Client-Sitzung nach dem Menü: Eingaben wieder ab Sequenz 1 annehmen.
    player.lastSeq = 0;
    this.recordHistory(player);

    this.send(player.id, { t: 'respawned', score: player.score, kills: player.kills, deaths: player.deaths });
  }

  // ------------------------------------------------------------- Munition ---
  updateCrates(now) {
    for (const crate of this.crates) {
      if (now < crate.nextAt) continue;
      const info = CRATE_TYPES[crate.type];
      if (!info) continue;
      for (const player of this.players.values()) {
        if (!player.alive) continue;
        const dist = Math.hypot(player.x - crate.x, player.z - crate.z);
        if (dist > CONFIG.CRATE_PICKUP_RADIUS) continue;

        const weapon = this.weapons[info.weapon];
        if (player.reserves[info.weapon] >= weapon.reserveMax) continue; // schon voll
        player.reserves[info.weapon] = Math.min(
          weapon.reserveMax,
          player.reserves[info.weapon] + info.amount
        );
        crate.nextAt = now + CONFIG.CRATE_RESPAWN_MS;
        this.send(player.id, {
          t: 'pickup',
          weapon: info.weapon,
          amount: info.amount,
          crate: crate.id,
        });
        break; // eine Kiste bedient nur einen Spieler
      }
    }
  }

  // ------------------------------------------------------------------ Loot ---
  /**
   * Loot an einer Position ablegen. Medkits heilen, Munition füllt den Vorrat.
   * @param {number} x
   * @param {number} z
   * @param {'medkit'|'rifle'|'shotgun'} kind
   */
  spawnLoot(x, z, kind) {
    const cfg = CONFIG.LOOT;
    // Obergrenze: ältestes Stück zuerst aufräumen, damit der Zustand klein bleibt.
    if (this.loot.length >= cfg.MAX) this.loot.shift();
    const item = {
      id: this.nextLootId++,
      x,
      z,
      kind,
      expireAt: this.clock() + cfg.LIFETIME_MS,
    };
    this.loot.push(item);
    return item;
  }

  /**
   * Beim Tod fallen lassen: immer ein Medkit, meistens zusätzlich Munition.
   * Der Drop liegt dort, wo der Spieler gestorben ist.
   */
  dropLoot(victim) {
    const cfg = CONFIG.LOOT;
    this.spawnLoot(victim.x, victim.z, 'medkit');
    if (Math.random() < cfg.AMMO_CHANCE) {
      const kind = Math.random() < 0.5 ? 'rifle' : 'shotgun';
      const angle = Math.random() * Math.PI * 2;
      // leicht versetzt, damit beide Drops sichtbar nebeneinander liegen
      this.spawnLoot(victim.x + Math.cos(angle) * 0.38, victim.z + Math.sin(angle) * 0.38, kind);
    }
  }

  /** Loot aufsammeln und abgelaufene Drops entfernen. */
  updateLoot(now) {
    const cfg = CONFIG.LOOT;
    for (let i = this.loot.length - 1; i >= 0; i--) {
      const item = this.loot[i];
      if (now >= item.expireAt) {
        this.loot.splice(i, 1);
        continue;
      }

      for (const player of this.players.values()) {
        if (!player.alive) continue;
        if (Math.hypot(player.x - item.x, player.z - item.z) > cfg.PICKUP_RADIUS) continue;

        const maxHp = player.maxHp || PLAYER_CFG.maxHealth;
        if (item.kind === 'medkit') {
          if (player.hp >= maxHp) continue; // schon voll geheilt
          const heal = Math.min(cfg.MEDKIT_HEAL, maxHp - player.hp);
          player.hp += heal;
          this.send(player.id, {
            t: 'pickup',
            kind: 'medkit',
            amount: Math.round(heal),
            hp: Math.round(player.hp),
            loot: item.id,
            x: item.x,
            z: item.z,
          });
        } else {
          const info = CRATE_TYPES[item.kind];
          if (!info) continue;
          const weapon = this.weapons[info.weapon];
          if (player.reserves[info.weapon] >= weapon.reserveMax) continue; // Vorrat voll
          const amount = Math.min(info.amount, weapon.reserveMax - player.reserves[info.weapon]);
          player.reserves[info.weapon] += amount;
          this.send(player.id, {
            t: 'pickup',
            kind: 'ammo',
            weapon: info.weapon,
            amount,
            loot: item.id,
            x: item.x,
            z: item.z,
          });
        }

        this.loot.splice(i, 1);
        break; // ein Drop bedient genau einen Spieler
      }
    }
  }

  // ------------------------------------------------------------- Snapshot ---
  /** Vollständiger Weltzustand für einen bestimmten Empfänger. */
  buildSnapshot(recipientId, now = this.clock()) {
    const players = [];
    for (const p of this.players.values()) {
      players.push({
        id: p.id,
        name: p.name,
        color: p.color,
        x: Math.round(p.x * 1000) / 1000,
        z: Math.round(p.z * 1000) / 1000,
        yaw: Math.round(p.yaw * 1000) / 1000,
        pitch: Math.round(p.pitch * 1000) / 1000,
        hp: Math.round(p.hp),
        maxHp: Math.round(p.maxHp || PLAYER_CFG.maxHealth),
        score: p.score,
        kills: p.kills,
        deaths: p.deaths,
        weapon: p.weapon,
        alive: p.alive,
        respawnIn: p.alive ? 0 : Math.max(0, p.respawnAt - now),
        bot: p.isBot === true,
        protected: now < p.spawnProtectedUntil,
        rtt: Math.round(p.rtt),
      });
    }

    const snapshot = {
      t: 'snap',
      ts: now,
      players,
      loot: this.loot.map((l) => ({
        id: l.id,
        x: Math.round(l.x * 100) / 100,
        z: Math.round(l.z * 100) / 100,
        kind: l.kind,
        ttl: Math.max(0, Math.round(l.expireAt - now)),
      })),
      crates: this.crates.map((c) => ({
        id: c.id,
        x: c.x,
        z: c.z,
        type: c.type,
        active: now >= c.nextAt,
        respawnIn: Math.max(0, Math.round(c.nextAt - now)),
      })),
    };

    const self = this.players.get(recipientId);
    if (self) {
      snapshot.you = {
        ack: self.lastSeq,
        id: self.id,
        x: Math.round(self.x * 1000) / 1000,
        z: Math.round(self.z * 1000) / 1000,
        yaw: Math.round(self.yaw * 1000) / 1000,
        hp: Math.round(self.hp),
        alive: self.alive,
        weapon: self.weapon,
        mags: self.mags.map((m) => (Number.isFinite(m) ? m : -1)),
        reserves: self.reserves.map((r) => (Number.isFinite(r) ? r : -1)),
        reloadIn: Math.max(0, Math.round(self.reloadUntil - now)),
        reloadWeapon: self.reloadWeapon,
        respawnIn: self.alive ? 0 : Math.max(0, Math.round(self.respawnAt - now)),
        protected: now < self.spawnProtectedUntil,
        protectedIn: Math.max(0, Math.round(self.spawnProtectedUntil - now)),
        score: self.score,
        kills: self.kills,
        deaths: self.deaths,
      };
    }
    return snapshot;
  }
}

module.exports = { Game, sanitizeName };
