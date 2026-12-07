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

/** Sichtweite der Bots in Zellen. */
const SIGHT_RANGE = 24;
/** Ab diesem Winkelunterschied wird nicht gefeuert (Radiant). */
const AIM_TOLERANCE = 0.13;
/** Drehgeschwindigkeit der Bots (Radiant/Sekunde). */
const TURN_RATE = 6.5;
/** Abstand, den Bots zum Ziel halten wollen. */
const NEAR_DISTANCE = 4.5;
const FAR_DISTANCE = 11;

/** Neuer Denkzustand für einen frisch erzeugten Bot. */
function createBotBrain() {
  return {
    waypoint: null,
    strafeDir: Math.random() < 0.5 ? -1 : 1,
    nextStrafeAt: 0,
    nextThinkAt: 0,
    targetId: 0,
    acquiredAt: 0,
  };
}

/** Freien Punkt zum Anlaufen suchen. */
function pickWaypoint() {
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

/** Waffe passend zur Entfernung wählen (mit Munitionsprüfung). */
function chooseWeapon(bot, distance) {
  const wanted = distance < 6 && bot.mags[2] + bot.reserves[2] > 0
    ? 2
    : distance > 9 && bot.mags[1] + bot.reserves[1] > 0
      ? 1
      : 0;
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

    // Waffe nach Entfernung, dann feuern – mit kurzer Reaktionszeit.
    chooseWeapon(bot, found.distance);
    const weapon = WEAPONS[bot.weapon];
    const hasAmmo = bot.mags[bot.weapon] > 0 || weapon.infinite;
    if (hasAmmo && off < AIM_TOLERANCE && now - brain.acquiredAt > 220) {
      input.fire = true;
    } else if (!hasAmmo && bot.mags[bot.weapon] === 0 && bot.reserves[bot.weapon] <= 0) {
      bot.weapon = 0; // Pistole hat unendlich Munition
      bot.reloadUntil = 0;
      bot.reloadWeapon = -1;
    }
    return;
  }

  // Keine Sicht: patrouillieren.
  brain.targetId = 0;
  if (!brain.waypoint) brain.waypoint = pickWaypoint();
  const dx = brain.waypoint.x - bot.x;
  const dz = brain.waypoint.z - bot.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.7) {
    brain.waypoint = pickWaypoint();
    return;
  }

  turnTowards(bot, Math.atan2(dz, dx), dt);
  input.forward = dist > 2 ? 0.85 : 0.5;
  // Ab und zu hüpft die Richtung leicht, damit Bots nicht wie Roboter laufen.
  if (now >= brain.nextStrafeAt) {
    brain.nextStrafeAt = now + 900 + Math.random() * 1400;
    brain.strafeDir = Math.random() < 0.5 ? -1 : 1;
  }
  input.strafe = brain.strafeDir * 0.25;
  chooseWeapon(bot, 12); // unterwegs das Sturmgewehr bereit halten
}

module.exports = { createBotBrain, updateBot, SIGHT_RANGE };
