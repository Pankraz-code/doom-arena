/**
 * shared/movement.js
 * -----------------------------------------------------------------------------
 * Die Spielerbewegung. Wichtig: Server (autoritativ) und Client (Vorhersage)
 * rufen exakt dieselbe Funktion auf, damit die Client-Vorhersage nicht von der
 * Serverposition wegdrifft.
 *
 * Eingabe-Format (wird 1:1 über WebSocket übertragen):
 *   forward  -1 .. 1  (W = +1, S = -1)
 *   strafe   -1 .. 1  (D = +1, A = -1)
 *   yaw      Radiant, absolute Blickrichtung
 *   sprint   bool
 */
(function (root) {
  'use strict';

  /**
   * Ein Schritt Bewegungsphysik.
   * @param {{x:number,z:number,vx:number,vz:number,yaw:number}} state wird verändert
   * @param {{forward:number,strafe:number,yaw:number,sprint:boolean}} input
   * @param {number} dt Sekunden
   * @param {object} map  Karte (moveCircle)
   * @param {object} cfg  CONFIG
   */
  function stepMovement(state, input, dt, map, cfg) {
    const P = cfg.PLAYER;

    // Blickrichtung (yaw 0 = +x) und rechte Achse dazu.
    const dirX = Math.cos(state.yaw);
    const dirZ = Math.sin(state.yaw);
    const rightX = -Math.sin(state.yaw);
    const rightZ = Math.cos(state.yaw);

    let wishX = dirX * input.forward + rightX * input.strafe;
    let wishZ = dirZ * input.forward + rightZ * input.strafe;

    // Diagonale darf nicht schneller sein als geradeaus.
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    // Beim Zielen wird langsamer gegangen (Sprint ist dann aus).
    const aiming = input.aim === true;
    const speed = aiming
      ? P.walkSpeed * (P.aimSpeedFactor == null ? 0.5 : P.aimSpeedFactor)
      : input.sprint
        ? P.sprintSpeed
        : P.walkSpeed;
    const targetVx = wishX * speed;
    const targetVz = wishZ * speed;

    // Geschwindigkeit weich an die Zielgeschwindigkeit annähern: das gibt dem
    // Spiel ein leichtes "Gewicht" statt Immediate-Stop.
    const blend = Math.min(1, (wishLen > 0.01 ? P.acceleration : P.friction) * dt);
    state.vx += (targetVx - state.vx) * blend;
    state.vz += (targetVz - state.vz) * blend;

    if (Math.abs(state.vx) < 0.001) state.vx = 0;
    if (Math.abs(state.vz) < 0.001) state.vz = 0;

    const moved = map.moveCircle(
      state.x,
      state.z,
      state.vx * dt,
      state.vz * dt,
      P.radius
    );

    // Tatsächliche Geschwindigkeit aus der Bewegung ableiten, damit das
    // Drücken gegen eine Wand die Geschwindigkeit auf 0 setzt (kein "Kleben").
    if (dt > 0) {
      state.vx = (moved.x - state.x) / dt;
      state.vz = (moved.z - state.z) / dt;
    }
    state.x = moved.x;
    state.z = moved.z;
    state.yaw = input.yaw;

    return state;
  }

  /** Blickwinkel auf (-PI, PI] normalisieren (verhindert Werte-Overflow). */
  function normalizeAngle(a) {
    if (!isFinite(a)) return 0;
    const twoPi = Math.PI * 2;
    a %= twoPi;
    if (a > Math.PI) a -= twoPi;
    if (a <= -Math.PI) a += twoPi;
    return a;
  }

  const api = { stepMovement, normalizeAngle };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    const ns = (root.ARENA = root.ARENA || {});
    ns.stepMovement = stepMovement;
    ns.normalizeAngle = normalizeAngle;
  }
})(typeof self !== 'undefined' ? self : this);
