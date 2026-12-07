/**
 * client/js/particles.js
 * -----------------------------------------------------------------------------
 * Kleines Partikelsystem für Welt-Effekte: Einschläge an Wänden, Blut bei
 * Treffern, Rauch und Mündungsfeuer. Rein clientseitig – der Server weiß davon
 * nichts, es beeinflusst das Spiel nicht.
 *
 * Partikel leben in Weltkoordinaten (x, z) plus Höhe y (0 = Boden, 1 = Decke)
 * und werden vom Renderer als kleine Billboards mit Tiefentest gezeichnet.
 */
(function (root) {
  'use strict';

  const ARENA = root.ARENA || (root.ARENA = {});
  const MAP = ARENA.MAP;

  const MAX_PARTICLES = 420;
  const GRAVITY = 2.6; // Welteinheiten/s²

  class Particles {
    constructor() {
      /** @type {Array<object>} */
      this.items = [];
      /** Zählt hoch, damit der Renderer neue Partikel nicht doppelt zeichnet. */
      this.spawnCount = 0;
    }

    reset() {
      this.items.length = 0;
    }

    /** Fügt einen Partikel hinzu (mit Obergrenze, älteste fliegen raus). */
    add(particle) {
      if (this.items.length >= MAX_PARTICLES) this.items.shift();
      this.items.push(particle);
      this.spawnCount++;
    }

    /**
     * Einschlag an einer Wand: helle Funken in Gegenrichtung plus Rauchwolke.
     * @param {number} x Trefferpunkt
     * @param {number} z Trefferpunkt
     * @param {number} y Höhe (0..1)
     * @param {number} nx Normale (x) – grob die Gegenrichtung des Schusses
     * @param {number} nz Normale (z)
     */
    spawnImpact(x, z, y, nx, nz) {
      const sparks = 7 + Math.floor(Math.random() * 4);
      for (let i = 0; i < sparks; i++) {
        const spread = 0.55;
        this.add({
          kind: 'spark',
          x,
          z,
          y,
          vx: nx * (0.7 + Math.random() * 1.6) + (Math.random() - 0.5) * spread,
          vz: nz * (0.7 + Math.random() * 1.6) + (Math.random() - 0.5) * spread,
          vy: 0.4 + Math.random() * 1.3,
          life: 0.16 + Math.random() * 0.22,
          maxLife: 0.38,
          size: 0.018 + Math.random() * 0.022,
          color: [255, 226 - Math.random() * 60, 120],
          additive: true,
        });
      }
      // Rauchwölkchen
      this.add({
        kind: 'smoke',
        x,
        z,
        y: y + 0.01,
        vx: nx * 0.18,
        vz: nz * 0.18,
        vy: 0.25,
        life: 0.5 + Math.random() * 0.3,
        maxLife: 0.8,
        size: 0.09,
        grow: 0.22,
        color: [150, 150, 150],
        additive: false,
      });
    }

    /** Blutwolke bei einem Treffer auf einer Figur. */
    spawnBlood(x, z, y, amount = 1) {
      const count = Math.round(6 * amount);
      for (let i = 0; i < count; i++) {
        this.add({
          kind: 'blood',
          x: x + (Math.random() - 0.5) * 0.15,
          z: z + (Math.random() - 0.5) * 0.15,
          y,
          vx: (Math.random() - 0.5) * 1.5,
          vz: (Math.random() - 0.5) * 1.5,
          vy: 0.5 + Math.random() * 1.1,
          life: 0.3 + Math.random() * 0.3,
          maxLife: 0.6,
          size: 0.022 + Math.random() * 0.03,
          color: [170, 24, 24],
          additive: false,
        });
      }
    }

    /** Mündungsfeuer eines Mitspielers (kurz, hell). */
    spawnMuzzle(x, z, y) {
      this.add({
        kind: 'flash',
        x,
        z,
        y,
        vx: 0,
        vz: 0,
        vy: 0,
        life: 0.07,
        maxLife: 0.07,
        size: 0.16,
        color: [255, 225, 150],
        additive: true,
      });
    }

    /** Aufgesammelte Munition: farbige Funken nach oben. */
    spawnPickup(x, z, y, color = [255, 220, 120]) {
      for (let i = 0; i < 10; i++) {
        const a = Math.random() * Math.PI * 2;
        this.add({
          kind: 'spark',
          x,
          z,
          y,
          vx: Math.cos(a) * 0.5,
          vz: Math.sin(a) * 0.5,
          vy: 0.9 + Math.random() * 0.7,
          life: 0.35 + Math.random() * 0.2,
          maxLife: 0.55,
          size: 0.02,
          color,
          additive: true,
        });
      }
    }

    /** Simulation fortschreiben. */
    update(dt) {
      const items = this.items;
      for (let i = items.length - 1; i >= 0; i--) {
        const p = items[i];
        p.life -= dt;
        if (p.life <= 0) {
          items.splice(i, 1);
          continue;
        }

        p.x += p.vx * dt;
        p.z += p.vz * dt;
        p.y += p.vy * dt;

        if (p.kind === 'smoke') {
          // Rauch steigt, bremst und wird größer
          p.vx *= 1 - Math.min(1, dt * 2);
          p.vz *= 1 - Math.min(1, dt * 2);
          p.vy += dt * 0.15;
          if (p.grow) p.size += p.grow * dt;
        } else {
          p.vy -= GRAVITY * dt;
        }

        // Boden
        if (p.y <= 0.005) {
          p.y = 0.005;
          if (p.kind === 'spark') {
            p.vy *= -0.35;
            p.vx *= 0.6;
            p.vz *= 0.6;
          } else {
            p.vy = 0;
            p.vx *= 0.85;
            p.vz *= 0.85;
          }
        }
        // Decke
        if (p.y > 0.99) {
          p.y = 0.99;
          p.vy = -Math.abs(p.vy) * 0.4;
        }
        // Wände: Partikel verschwindet beim Aufprall
        if (MAP.isWallAt(p.x, p.z)) {
          items.splice(i, 1);
        }
      }
    }
  }

  // Der Spielkern greift über den ARENA-Namespace zu (wie bei den geteilten
  // Modulen); root.Particles bleibt für direkte Nutzung/ Debugging erhalten.
  ARENA.Particles = Particles;
  root.Particles = Particles;
})(typeof self !== 'undefined' ? self : this);
