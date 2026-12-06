/**
 * shared/map.js
 * -----------------------------------------------------------------------------
 * Die Deathmatch-Karte: ein 32x32-Zellenraster (1 Zelle = 1 Welteinheit) mit
 * fünf Räumen, Verbindungsgängen, Säulen als Deckung und Spawn-/Kistenpositionen.
 *
 * Zeichen im Raster:
 *   '.'  begehbarer Boden
 *   '#'  Steinwand   (Typ 1)
 *   '='  Metallwand  (Typ 2)
 *   '+'  Tech-Wand   (Typ 3)
 *   'B'  Ziegelwand  (Typ 4)
 *
 * Koordinaten: x = Spalte, z = Zeile. yaw = 0 zeigt in +x-Richtung und dreht
 * im Uhrzeigersinn (Bildschirm-Rechtskurve), passend zu einem y-nach-unten-Raster.
 */
(function (root) {
  'use strict';

  const GRID = [
    '################################',
    '#..............................#',
    '#..............==..............#',
    '#..BBBBBBBBBB......==========..#',
    '#..B........B......=........=..#',
    '#..B.BB..BB.B......=.==...===..#',
    '#..B...........==...........=..#',
    '#..B........................=..#',
    '#..B.BB.....B......=.==.....=..#',
    '#..B........B..==..=........=..#',
    '#..BBBB..BBBB......====..====..#',
    '#..........#........#..........#',
    '#.....=..................=.....#',
    '#............++..++............#',
    '#............+....+............#',
    '#........=.....++.....=........#',
    '#..............++..............#',
    '#............+....+............#',
    '#............++..++............#',
    '#.....=..................=.....#',
    '#..........#........#..........#',
    '#..++++..++++......####..####..#',
    '#..+........+..=...#........#..#',
    '#..+.++...+.+......#.#....#.#..#',
    '#..+......+.+......#.#....#.#..#',
    '#..+...........=............#..#',
    '#..+.++..............##.....#..#',
    '#..+........+......#........#..#',
    '#..++++++++++......##########..#',
    '#..............==..............#',
    '#..............................#',
    '################################',
  ];

  const CHAR_TO_TYPE = { '.': 0, '#': 1, '=': 2, '+': 3, B: 4 };

  const WIDTH = GRID[0].length;
  const HEIGHT = GRID.length;

  // Vorberechnetes Typ-Array für schnelle Zugriffe im Renderer (Hot Path).
  const CELLS = new Uint8Array(WIDTH * HEIGHT);
  for (let z = 0; z < HEIGHT; z++) {
    for (let x = 0; x < WIDTH; x++) {
      CELLS[z * WIDTH + x] = CHAR_TO_TYPE[GRID[z][x]] || 0;
    }
  }

  /** Wandtyp an einer Rasterzelle (0 = frei). Außerhalb der Karte = Wand. */
  function cellType(cx, cz) {
    if (cx < 0 || cz < 0 || cx >= WIDTH || cz >= HEIGHT) return 1;
    return CELLS[cz * WIDTH + cx];
  }

  /** Ist die Zelle an dieser Weltposition solide? */
  function isWallAt(x, z) {
    return cellType(Math.floor(x), Math.floor(z)) !== 0;
  }

  /**
   * Kreis-gegen-Wand-Test: prüft alle Zellen, die der Kreis berührt.
   * Wird für Bewegung und Spawn-Validierung benutzt.
   */
  function circleBlocked(x, z, radius) {
    const minX = Math.floor(x - radius);
    const maxX = Math.floor(x + radius);
    const minZ = Math.floor(z - radius);
    const maxZ = Math.floor(z + radius);
    const r2 = radius * radius;
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        if (cellType(cx, cz) === 0) continue;
        // Nächster Punkt der Zelle zum Kreismittelpunkt (AABB vs. Kreis)
        const nx = Math.max(cx, Math.min(x, cx + 1));
        const nz = Math.max(cz, Math.min(z, cz + 1));
        const dx = x - nx;
        const dz = z - nz;
        if (dx * dx + dz * dz < r2) return true;
      }
    }
    return false;
  }

  /**
   * Bewegt einen Kreis um (mx, mz) und löst Wandkollisionen weich auf:
   * erst die volle Bewegung, sonst achsenweise (ergibt Gleiten an Wänden).
   */
  function moveCircle(x, z, mx, mz, radius) {
    if (!circleBlocked(x + mx, z + mz, radius)) return { x: x + mx, z: z + mz };
    let nx = x;
    let nz = z;
    if (!circleBlocked(x + mx, z, radius)) nx = x + mx;
    if (!circleBlocked(nx, z + mz, radius)) nz = z + mz;
    return { x: nx, z: nz };
  }

  /**
   * 2D-Raycast nach Art von Wolfenstein 3D (DDA durchs Raster).
   * Liefert die Distanz bis zur ersten Wand, den Wandtyp und die Position auf
   * der Wand (0..1) für die Texturierung. maxDist begrenzt die Suche.
   */
  function castRay(ox, oz, dx, dz, maxDist) {
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;

    let mapX = Math.floor(ox);
    let mapZ = Math.floor(oz);

    const deltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
    const deltaZ = dz === 0 ? Infinity : Math.abs(1 / dz);

    let stepX;
    let stepZ;
    let sideDistX;
    let sideDistZ;

    if (dx < 0) {
      stepX = -1;
      sideDistX = (ox - mapX) * deltaX;
    } else {
      stepX = 1;
      sideDistX = (mapX + 1 - ox) * deltaX;
    }
    if (dz < 0) {
      stepZ = -1;
      sideDistZ = (oz - mapZ) * deltaZ;
    } else {
      stepZ = 1;
      sideDistZ = (mapZ + 1 - oz) * deltaZ;
    }

    // Ein Treffer wird spätestens nach 256 Schritten erkannt; die Schleife ist
    // damit garantiert terminierend (auch wenn dx und dz beide 0 wären).
    for (let i = 0; i < 256; i++) {
      let side;
      let dist;
      if (sideDistX < sideDistZ) {
        dist = sideDistX;
        sideDistX += deltaX;
        mapX += stepX;
        side = 0;
      } else {
        dist = sideDistZ;
        sideDistZ += deltaZ;
        mapZ += stepZ;
        side = 1;
      }
      if (dist > maxDist) break;

      const type = cellType(mapX, mapZ);
      if (type !== 0) {
        const px = ox + dx * dist;
        const pz = oz + dz * dist;
        return {
          hit: true,
          dist,
          side,
          wallType: type,
          cellX: mapX,
          cellZ: mapZ,
          // Position auf der getroffenen Wandfläche (0..1) für die Textur
          wallX: (side === 0 ? pz : px) - Math.floor(side === 0 ? pz : px),
        };
      }
    }

    return { hit: false, dist: maxDist, side: 0, wallType: 0, cellX: mapX, cellZ: mapZ, wallX: 0 };
  }

  /** Spawnpunkte in Räumen und Gängen (Weltkoordinaten). */
  const SPAWN_POINTS = [
    { x: 6.5, z: 6.5 }, // Ziegelraum oben links
    { x: 9.5, z: 8.5 },
    { x: 23.5, z: 6.5 }, // Metallraum oben rechts
    { x: 25.5, z: 8.5 },
    { x: 8.5, z: 23.5 }, // Tech-Raum unten links
    { x: 8.5, z: 26.5 },
    { x: 23.5, z: 23.5 }, // Hof unten rechts
    { x: 26.5, z: 26.5 },
    { x: 14.5, z: 14.5 }, // Zentralbunker
    { x: 17.5, z: 17.5 },
    { x: 15.5, z: 11.5 }, // Nord-Süd-Gang
    { x: 15.5, z: 20.5 },
    { x: 6.5, z: 15.5 }, // West-Ost-Gang
    { x: 25.5, z: 15.5 },
    { x: 15.5, z: 1.5 }, // Kartenränder
    { x: 15.5, z: 30.5 },
  ];

  /** Munitionskisten. Position fest, Respawn wird vom Server getaktet. */
  const CRATE_SPAWNS = [
    { x: 8.5, z: 5.5, type: 'rifle' },
    { x: 24.5, z: 5.5, type: 'shotgun' },
    { x: 6.5, z: 27.5, type: 'shotgun' },
    { x: 27.5, z: 26.5, type: 'rifle' },
    { x: 15.5, z: 12.5, type: 'rifle' },
    { x: 16.5, z: 19.5, type: 'shotgun' },
  ];

  const MAP = {
    GRID,
    WIDTH,
    HEIGHT,
    cellType,
    isWallAt,
    circleBlocked,
    moveCircle,
    castRay,
    SPAWN_POINTS,
    CRATE_SPAWNS,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MAP;
  } else {
    (root.ARENA = root.ARENA || {}).MAP = MAP;
  }
})(typeof self !== 'undefined' ? self : this);
