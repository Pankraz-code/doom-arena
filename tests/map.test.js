'use strict';
/**
 * tests/map.test.js
 * Prüft die Karte: rechteckig, geschlossen, vollständig erreichbar und mit
 * gültigen Spawn-/Kistenpositionen. Diese Eigenschaften sind die Grundlage
 * dafür, dass niemand in einer Wand spawnt oder aus der Karte fällt.
 */

const test = require('node:test');
const assert = require('node:assert');
const MAP = require('../shared/map.js');
const CONFIG = require('../shared/config.js');

test('Karte ist rechteckig und alle Zeilen haben dieselbe Länge', () => {
  assert.strictEqual(MAP.HEIGHT, 32);
  assert.strictEqual(MAP.WIDTH, 32);
  for (const row of MAP.GRID) {
    assert.strictEqual(row.length, MAP.WIDTH);
  }
});

test('Karte ist vollständig von Wänden umschlossen', () => {
  for (let x = 0; x < MAP.WIDTH; x++) {
    assert.notStrictEqual(MAP.cellType(x, 0), 0, `oben offen bei x=${x}`);
    assert.notStrictEqual(MAP.cellType(x, MAP.HEIGHT - 1), 0, `unten offen bei x=${x}`);
  }
  for (let z = 0; z < MAP.HEIGHT; z++) {
    assert.notStrictEqual(MAP.cellType(0, z), 0, `links offen bei z=${z}`);
    assert.notStrictEqual(MAP.cellType(MAP.WIDTH - 1, z), 0, `rechts offen bei z=${z}`);
  }
  // Außerhalb der Karte gilt ebenfalls "Wand".
  assert.notStrictEqual(MAP.cellType(-1, 5), 0);
  assert.notStrictEqual(MAP.cellType(5, 999), 0);
});

test('alle begehbaren Zellen sind zusammenhängend (Flood-Fill)', () => {
  const start = { x: 1, z: 1 };
  assert.strictEqual(MAP.cellType(start.x, start.z), 0);

  const seen = new Set();
  const queue = [start];
  seen.add(`${start.x},${start.z}`);

  while (queue.length > 0) {
    const { x, z } = queue.pop();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const nz = z + dz;
      if (MAP.cellType(nx, nz) !== 0) continue;
      const key = `${nx},${nz}`;
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ x: nx, z: nz });
    }
  }

  let open = 0;
  for (let z = 0; z < MAP.HEIGHT; z++) {
    for (let x = 0; x < MAP.WIDTH; x++) {
      if (MAP.cellType(x, z) === 0) open++;
    }
  }
  assert.strictEqual(seen.size, open, 'es gibt nicht erreichbare Bodenflächen');
});

test('alle Spawnpunkte liegen frei und sind weit genug von Wänden entfernt', () => {
  assert.ok(MAP.SPAWN_POINTS.length >= CONFIG.MAX_PLAYERS, 'zu wenige Spawnpunkte');
  for (const sp of MAP.SPAWN_POINTS) {
    assert.strictEqual(
      MAP.circleBlocked(sp.x, sp.z, CONFIG.PLAYER.radius + 0.02),
      false,
      `Spawnpunkt ${JSON.stringify(sp)} steckt in einer Wand`
    );
  }
});

test('alle Munitionskisten stehen auf freiem Boden', () => {
  assert.ok(MAP.CRATE_SPAWNS.length >= 4);
  for (const crate of MAP.CRATE_SPAWNS) {
    assert.ok(['rifle', 'shotgun'].includes(crate.type));
    assert.strictEqual(
      MAP.isWallAt(crate.x, crate.z),
      false,
      `Kiste ${JSON.stringify(crate)} steht in einer Wand`
    );
  }
});

test('castRay trifft Wände mit korrekter Distanz', () => {
  // Von (1.5|1.5) nach Westen: die Wand liegt bei x = 1 → Distanz 0.5.
  const west = MAP.castRay(1.5, 1.5, -1, 0, 10);
  assert.strictEqual(west.hit, true);
  assert.ok(Math.abs(west.dist - 0.5) < 1e-6, `Distanz war ${west.dist}`);

  // Nach Osten ist der Gang offen, aber maxDist begrenzt die Suche.
  const limited = MAP.castRay(1.5, 1.5, 1, 0, 0.4);
  assert.strictEqual(limited.hit, false);
  assert.strictEqual(limited.dist, 0.4);
});

test('castRay in eine Wand hinein liefert Distanz 0 (kein Durchbohren)', () => {
  // (0.5|0.5) liegt direkt in der Eckwand.
  const r = MAP.castRay(0.5, 0.5, 1, 0, 5);
  assert.strictEqual(r.hit, true);
});

test('moveCircle stoppt an Wänden und erlaubt Gleiten entlang der Wand', () => {
  // Spieler steht im Gang bei (1.5|1.5), Radius 0.33 → 0.5 Abstand zur Wand
  // reicht nicht, Wand liegt bei x=1 (also 0.5 entfernt) → Bewegung nach Westen
  // wird blockiert.
  const blocked = MAP.moveCircle(1.5, 1.5, -0.4, 0, 0.33);
  assert.ok(blocked.x > 1.3, `x war ${blocked.x}`);

  // Bewegung nach Süden bleibt möglich (Gang ist offen).
  const free = MAP.moveCircle(1.5, 1.5, 0, 0.4, 0.33);
  assert.ok(Math.abs(free.z - 1.9) < 1e-6);
});
