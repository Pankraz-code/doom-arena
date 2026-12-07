'use strict';
/**
 * server/bots.js
 * -----------------------------------------------------------------------------
 * Einfache Server-KI für Bots.
 *
 * Bots sind normale Spieler im Spielzustand (`isBot: true`) – sie haben
 * dieselbe Bewegung, dieselben Waffen, Munition, HP und Punkte wie Menschen.
 * Sie werden nur nicht über WebSockets gesteuert, sondern hier: Das Modul
 * schreibt ihre Eingaben (`forward`, `strafe`, `yaw`, `fire`, `weapon`) so, wie
 * es ein Client tun würde. Damit bleibt der Server autoritativ und die Bots
 * laufen durch exakt denselben Code wie Menschen.
 *
 * Verhalten:
 *   - Gegner in Sichtweite (Raycast, keine Wand dazwischen) → anvisieren,
 *     seitlich ausweichen, auf Abstand bleiben und feuern
 *   - keine Sicht → einen zufälligen, freien Punkt anlaufen (Patrouille)
 *   - Waffenwahl nach Entfernung: Schrotflinte nah, Sturmgewehr mittel,
 *     Pistole als Reserve (unendlich Munition)
 */

const CONFIG = require('../shared/config.js');
const MAP = require('../shared/map.js');
const { normalizeAngle } = require('../shared/movement.js');
const { WEAPONS } = require('../shared/weapons.js');

const PLAYER_CFG = CONFIG.PLAYER;

/** Schwierigkeit kommt aus shared/config.js, damit sie leicht änderbar ist. */
const AI = CONFIG.BOT_AI || {};

/** Sichtweite der Bots in Zellen. */
const SIGHT_RANGE = AI.SIGHT_RANGE != null ? AI.SIGHT_RANGE : 15;
/** Ab diesem Winkelunterschied wird nicht gefeuert (Radiant). */
const AIM_TOLERANCE = AI.AIM_TOLERANCE != null ? AI.AIM_TOLERANCE : 0.05;
/** Drehgeschwindigkeit der Bots (Radiant/Sekunde). */
const TURN_RATE = AI.TURN_RATE != null ? AI.TURN_RATE : 2.3;
/** Zusätzlicher Zielfehler pro Schuss (Radiant). */
const AIM_JITTER = AI.AIM_JITTER != null ? AI.AIM_JITTER : 0.075;
/** Reaktionszeit, bevor ein Bot das erste Mal feuert (ms). */
const REACTION_MS = AI.REACTION_MS != null ? AI.REACTION_MS : 750;
/** Länge eines Feuerstoßes und Pause danach (ms). */
const BURST_MS = AI.BURST_MS != null ? AI.BURST_MS : 260;
const PAUSE_MS = Array.isArray(AI.PAUSE_MS) ? AI.PAUSE_MS : [850, 1900];
/** Lauftempo im Vergleich zu Menschen. */
const SPEED_FACTOR = AI.SPEED_FACTOR != null ? AI.SPEED_FACTOR : 0.7;
/** Abstand, den Bots zum Ziel halten wollen. */
const NEAR_DISTANCE = 4.5;
const FAR_DISTANCE = 11;

/** Pause zwischen zwei Feuerstößen in Millisekunden. */
function burstPause() {
  const min = PAUSE_MS[0] || 0;
  const max = PAUSE_MS[1] || min;
  return min + Math.random() * Math.max(0, max - min);
}

/** Neuer Denkzustand für einen frisch erzeugten Bot. */
function createBotBrain() {
  return {
    waypoint: null,
    strafeDir: Math.random() < 0.5 ? -1 : 1,
    nextStrafeAt: 0,
    nextThinkAt: 0,
    targetId: 0,
    acquiredAt: 0,
    // Feuerstoß-Takt: Bots feuern in kurzen Salven mit Pausen dazwischen.
    burstUntil: 0,
    nextBurstAt: 0,
    // Für die Feststeck-Erkennung (Bot läuft gegen eine Säule o. Ä.)
    lastX: null,
    lastZ: null,
    nextStuckCheck: 0,
  };
}

/**
 * Nächsten Wegpunkt wählen.
 *
 * Ohne Pfadsuche wäre ein "irgendwohin"-Ziel oft hinter einer Wand – der Bot
 * würde dagegen laufen und stehen bleiben. Deshalb:
 *   - meistens ein Punkt in 3..10 Zellen Entfernung mit freier Sichtlinie,
 *   - gelegentlich ein Spawnpunkt am anderen Ende der Karte, damit die Bots
 *     über die ganze Karte streifen und aufeinandertreffen.
 */
function pickWaypoint(bot) {
  if (Math.random() < 0.4) {
    const sp = MAP.SPAWN_POINTS[(Math.random() * MAP.SPAWN_POINTS.length) | 0];
    if (!MAP.circleBlocked(sp.x, sp.z, PLAYER_CFG.radius + 0.1)) return { x: sp.x, z: sp.z };
  }

  for (let attempt = 0; attempt < 40; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 3 + Math.random() * 7;
    const x = bot.x + Math.cos(angle) * dist;
    const z = bot.z + Math.sin(angle) * dist;
    if (x < 1.2 || z < 1.2 || x > MAP.WIDTH - 1.2 || z > MAP.HEIGHT - 1.2) continue;
    if (MAP.circleBlocked(x, z, PLAYER_CFG.radius + 0.15)) continue;
    const hit = MAP.castRay(bot.x, bot.z, Math.cos(angle), Math.sin(angle), dist);
    if (hit.hit) continue; // Wand dazwischen → gar nicht erst hinlaufen
    return { x, z };
  }

  // Notfall: irgendein freier Punkt (Hauptsache in Bewegung bleiben).
  for (let attempt = 0; attempt < 40; attempt++) {
    const x = 1.5 + Math.random() * (MAP.WIDTH - 3);
    const z = 1.5 + Math.random() * (MAP.HEIGHT - 3);
    if (!MAP.circleBlocked(x, z, PLAYER_CFG.radius + 0.15)) return { x, z };
  }
  return { x: MAP.WIDTH / 2, z: MAP.HEIGHT / 2 };
}

/** Ist die Sichtlinie zwischen zwei Punkten frei? */
function hasLineOfSight(a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.001) return true;
  const hit = MAP.castRay(a.x, a.z, dx / dist, dz / dist, dist);
  return !hit.hit;
}

/**
 * Waffe passend zur Entfernung wählen (mit Munitionsprüfung).
 * Die Schrotflinte bleibt bewusst außen vor: neun Kugeln auf kurze Distanz
 * machen Bots auf Tuchfühlung unschlagbar – ohne sie sind sie fair schlagbar.
 */
function chooseWeapon(bot, distance) {
  const wanted = distance > 6 && bot.mags[1] + bot.reserves[1] > 0 ? 1 : 0;
  if (wanted === bot.weapon) return;
  bot.weapon = wanted;
  bot.reloadUntil = 0;
  bot.reloadWeapon = -1;
}

/** Nächsten lebenden Gegner suchen, den der Bot sehen kann. */
function findTarget(bot, game) {
  let best = null;
  let bestDist = SIGHT_RANGE;
  for (const other of game.players.values()) {
    if (other === bot || !other.alive) continue;
    const dist = Math.hypot(other.x - bot.x, other.z - bot.z);
    if (dist >= bestDist) continue;
    if (!hasLineOfSight(bot, other)) continue;
    best = other;
    bestDist = dist;
  }
  return best ? { player: best, distance: bestDist } : null;
}

/** Winkel des Bots weich in Richtung Ziel drehen. */
function turnTowards(bot, desiredYaw, dt) {
  let diff = normalizeAngle(desiredYaw - bot.yaw);
  const step = TURN_RATE * dt;
  if (Math.abs(diff) <= step) bot.yaw = normalizeAngle(bot.yaw + diff);
  else bot.yaw = normalizeAngle(bot.yaw + Math.sign(diff) * step);
  bot.input.yaw = bot.yaw;
  return Math.abs(diff);
}

/**
 * Ein Denkschritt für einen Bot.
 * @param {object} bot Spielerobjekt auf dem Server
 * @param {object} game Spielinstanz (für Gegnersuche)
 * @param {number} dt Sekunden seit dem letzten Tick
 * @param {number} now Zeitstempel in Millisekunden
 */
function updateBot(bot, game, dt, now) {
  const brain = bot.brain || (bot.brain = createBotBrain());
  const input = bot.input;

  // Standard: stehen bleiben, nicht feuern. Wird unten überschrieben.
  input.forward = 0;
  input.strafe = 0;
  input.sprint = false;
  input.fire = false;

  const found = findTarget(bot, game);
  if (found) {
    const target = found.player;
    if (brain.targetId !== target.id) {
      brain.targetId = target.id;
      brain.acquiredAt = now;
    }

    const desiredYaw = Math.atan2(target.z - bot.z, target.x - bot.x);
    const off = turnTowards(bot, desiredYaw, dt);

    // Bewegung: Abstand halten, dazu seitlich ausweichen.
    if (found.distance > FAR_DISTANCE) input.forward = 1;
    else if (found.distance < NEAR_DISTANCE) input.forward = -0.8;

    if (now >= brain.nextStrafeAt) {
      brain.nextStrafeAt = now + 700 + Math.random() * 900;
      brain.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }
    input.strafe = brain.strafeDir * (found.distance < FAR_DISTANCE ? 0.85 : 0.35);

    // Waffe nach Entfernung, dann feuern – träge, in Salven und mit
    // Zielfehler. Genau das macht die Bots schlagbar.
    chooseWeapon(bot, found.distance);
    const weapon = WEAPONS[bot.weapon];
    const hasAmmo = bot.mags[bot.weapon] > 0 || weapon.infinite;
    if (hasAmmo && off < AIM_TOLERANCE && now - brain.acquiredAt > REACTION_MS) {
      if (now < brain.burstUntil) {
        input.fire = true;
      } else if (now >= brain.nextBurstAt) {
        brain.burstUntil = now + BURST_MS;
        brain.nextBurstAt = brain.burstUntil + burstPause();
        input.fire = true;
      }
      if (input.fire) {
        // Zielfehler: Die Streuung rechnet der Server, hier kommt der grobe
        // Fehler dazu – auf Distanz geht dadurch viel daneben.
        bot.yaw = normalizeAngle(bot.yaw + (Math.random() - 0.5) * 2 * AIM_JITTER);
        bot.input.yaw = bot.yaw;
      }
    } else if (!hasAmmo && bot.mags[bot.weapon] === 0 && bot.reserves[bot.weapon] <= 0) {
      bot.weapon = 0; // Pistole hat unendlich Munition
      bot.reloadUntil = 0;
      bot.reloadWeapon = -1;
    }
    // Bots laufen etwas gemächlicher als Menschen.
    input.forward *= SPEED_FACTOR;
    input.strafe *= SPEED_FACTOR;
    return;
  }

  // Festgefahren (z. B. an einer Säule)? Dann neuen Wegpunkt suchen.
  if (brain.lastX == null) {
    brain.lastX = bot.x;
    brain.lastZ = bot.z;
  }
  if (now >= brain.nextStuckCheck) {
    brain.nextStuckCheck = now + 1200;
    const moved = Math.hypot(bot.x - brain.lastX, bot.z - brain.lastZ);
    if (moved < 0.3) {
      brain.waypoint = pickWaypoint(bot);
      brain.strafeDir = -brain.strafeDir;
    }
    brain.lastX = bot.x;
    brain.lastZ = bot.z;
  }

  // Keine Sicht: patrouillieren.
  brain.targetId = 0;
  if (!brain.waypoint) brain.waypoint = pickWaypoint(bot);
  const dx = brain.waypoint.x - bot.x;
  const dz = brain.waypoint.z - bot.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.9) {
    brain.waypoint = pickWaypoint(bot);
    return;
  }

  turnTowards(bot, Math.atan2(dz, dx), dt);
  input.forward = (dist > 2 ? 0.85 : 0.5) * SPEED_FACTOR;
  // Ab und zu hüpft die Richtung leicht, damit Bots nicht wie Roboter laufen.
  if (now >= brain.nextStrafeAt) {
    brain.nextStrafeAt = now + 900 + Math.random() * 1400;
    brain.strafeDir = Math.random() < 0.5 ? -1 : 1;
  }
  input.strafe = brain.strafeDir * 0.25;
  chooseWeapon(bot, 12); // unterwegs das Sturmgewehr bereit halten
}

module.exports = { createBotBrain, updateBot, SIGHT_RANGE };
