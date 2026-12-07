/**
 * client/js/renderer.js
 * -----------------------------------------------------------------------------
 * Raycasting-Renderer (Wolfenstein/Doom-Technik) auf einem Canvas 2D, mit
 * mehreren Beleuchtungs- und Effektebenen:
 *
 *  1. **Lichtkarte**: Beim Start wird pro Kartenzelle eine RGB-Beleuchtung
 *     vorberechnet (Grundlicht, cyanfarbene Tech-Wände, warme Raumlampen).
 *     Wände, Boden, Decke und Figuren werden damit beleuchtet – dadurch wirken
 *     Räume unterschiedlich hell statt gleichmäßig grau.
 *  2. **Boden & Decke** werden texturiert ("floor casting"): pro Bildzeile ist
 *     der Abstand konstant, die Weltkoordinaten laufen mit – ein Texturzugriff
 *     pro Pixel.
 *  3. **Wände**: ein Raycast pro Bildschirmspalte (MAP.castRay), Texturprobe,
 *     Kantenabdunklung (AO) und Distanznebel.
 *  4. **Figuren, Kisten, Partikel** als Billboards, pro Spalte gegen den
 *     Z-Buffer geprüft (Verdeckung durch Wände).
 *  5. **Overlays** in voller Auflösung: Namensschilder, Waffe, Mündungsfeuer.
 *
 * Der Renderer kennt kein Netzwerk – er bekommt pro Frame ein `view`-Objekt.
 */
(function (root) {
  'use strict';

  const ARENA = root.ARENA || (root.ARENA = {});
  const MAP = ARENA.MAP;
  const CONFIG = ARENA.CONFIG;

  // Nebelfarbe: entfernte Flächen laufen in diesen (leicht bläulichen) Ton.
  const FOG_R = 31;
  const FOG_G = 37;
  const FOG_B = 52;

  // Höhe einer Wand in Welteinheiten (1 = Deckenhöhe)
  const WALL_HEIGHT = 1;
  // Figurenhöhe als Anteil der Wandhöhe
  const PLAYER_HEIGHT = 0.82;
  // Kistenhöhe
  const CRATE_HEIGHT = 0.34;

  /** Farbkanal auf 0..255 begrenzen (bleibt ganzzahlig für die Bit-Packung). */
  function clamp255(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });

      // Offscreen-Puffer in niedriger Auflösung
      this.off = document.createElement('canvas');
      this.offCtx = this.off.getContext('2d', { alpha: false, willReadFrequently: false });

      this.cols = 0;
      this.rows = 0;
      this.image = null;
      this.buf = null;
      this.zbuf = null;

      this.dpr = 1;
      this.cssWidth = 0;
      this.cssHeight = 0;

      this.walls = root.Textures.buildWalls();
      this.floorTex = root.Textures.buildFloor();
      this.ceilingTex = root.Textures.buildCeiling();
      this.playerSprites = new Map();
      this.crateSprites = null;

      this.planeLen = Math.tan(((CONFIG.FOV_DEG || 78) * Math.PI) / 360);
      this.quality = 1; // 1 = volle Auflösung, 0.7 = Handy

      // Kantenabdunklung (Ambient Occlusion) als Nachschlagetabelle
      this.aoLut = new Float32Array(128);
      for (let i = 0; i < 128; i++) {
        const t = i / 127; // 0 = Wandmitte, 1 = Wandkante (Boden/Decke)
        this.aoLut[i] = 1 - 0.34 * Math.pow(t, 2.4);
      }

      this.lightmap = this.buildLightmap();

      this.resize();
    }

    // ------------------------------------------------------------- Beleuchtung

    /**
     * Berechnet die Beleuchtung aller Kartenzellen.
     * Grundlicht ist kühl; Tech-Wände strahlen cyan aus, dazu kommen ein paar
     * warme Deckenlampen in den Räumen (rein optisch, ohne Spielwirkung).
     */
    buildLightmap() {
      const W = MAP.WIDTH;
      const H = MAP.HEIGHT;
      const N = W * H;
      const lr = new Float32Array(N);
      const lg = new Float32Array(N);
      const lb = new Float32Array(N);

      // Grundlicht: neutral-helles Raumlicht mit leicht kühlem Hauch
      for (let i = 0; i < N; i++) {
        lr[i] = 0.66;
        lg[i] = 0.68;
        lb[i] = 0.74;
      }

      const addLight = (cx, cz, radius, color, intensity) => {
        const minX = Math.max(0, Math.floor(cx - radius));
        const maxX = Math.min(W - 1, Math.ceil(cx + radius));
        const minZ = Math.max(0, Math.floor(cz - radius));
        const maxZ = Math.min(H - 1, Math.ceil(cz + radius));
        const r2 = radius * radius;
        for (let z = minZ; z <= maxZ; z++) {
          for (let x = minX; x <= maxX; x++) {
            const dx = x + 0.5 - cx;
            const dz = z + 0.5 - cz;
            const d2 = dx * dx + dz * dz;
            if (d2 > r2) continue;
            // weicher Abfall zum Rand
            const f = Math.pow(1 - Math.sqrt(d2) / radius, 1.7) * intensity;
            const i = z * W + x;
            lr[i] += color[0] * f;
            lg[i] += color[1] * f;
            lb[i] += color[2] * f;
          }
        }
      };

      // Tech-Wände leuchten (passend zu den Cyan-Streifen der Textur)
      for (let z = 0; z < H; z++) {
        for (let x = 0; x < W; x++) {
          if (MAP.cellType(x, z) === 3) {
            addLight(x + 0.5, z + 0.5, 4.8, [0.10, 0.34, 0.32], 1.0);
          }
        }
      }

      // Warme Lampen in den vier Räumen und im Zentralbunker
      const lamps = [
        { x: 8.5, z: 8.5, c: [0.72, 0.44, 0.18], r: 7.5, i: 1.25 }, // Ziegelraum NW
        { x: 38.5, z: 8.5, c: [0.42, 0.52, 0.68], r: 7.5, i: 1.05 }, // Metallraum NO
        { x: 8.5, z: 38.5, c: [0.68, 0.42, 0.18], r: 7.5, i: 1.2 }, // Tech-Raum SW
        { x: 38.5, z: 38.5, c: [0.70, 0.50, 0.24], r: 7.5, i: 1.15 }, // Hof SO
        { x: 23.5, z: 8.0, c: [0.44, 0.56, 0.70], r: 7.0, i: 1.05 }, // Nordhalle
        { x: 23.5, z: 39.0, c: [0.44, 0.56, 0.70], r: 7.0, i: 1.05 }, // Südhalle
        { x: 23.5, z: 23.5, c: [0.44, 0.52, 0.66], r: 7.5, i: 1.15 }, // Bunker
        { x: 23.5, z: 2.5, c: [0.30, 0.34, 0.44], r: 8.0, i: 0.75 }, // Nordring
        { x: 23.5, z: 45.5, c: [0.30, 0.34, 0.44], r: 8.0, i: 0.75 }, // Südring
        { x: 2.5, z: 23.5, c: [0.32, 0.36, 0.46], r: 8.0, i: 0.75 }, // Westring
        { x: 45.5, z: 24.0, c: [0.32, 0.36, 0.46], r: 8.0, i: 0.75 }, // Ostring
        { x: 13.5, z: 23.5, c: [0.34, 0.38, 0.48], r: 7.0, i: 0.7 }, // Westgang
        { x: 34.5, z: 23.5, c: [0.34, 0.38, 0.48], r: 7.0, i: 0.7 }, // Ostgang
      ];
      for (const lamp of lamps) addLight(lamp.x, lamp.z, lamp.r, lamp.c, lamp.i);

      // Minimal- und Maximalwerte begrenzen, damit nichts ausbrennt
      for (let i = 0; i < N; i++) {
        lr[i] = Math.min(1.45, Math.max(0.34, lr[i]));
        lg[i] = Math.min(1.45, Math.max(0.36, lg[i]));
        lb[i] = Math.min(1.50, Math.max(0.40, lb[i]));
      }

      return { lr, lg, lb, W, H };
    }

    /** Licht einer Zelle holen (Index einmal berechnen, wenn möglich). */
    lightIndex(x, z) {
      const cx = x < 0 ? 0 : x >= this.lightmap.W ? this.lightmap.W - 1 : x;
      const cz = z < 0 ? 0 : z >= this.lightmap.H ? this.lightmap.H - 1 : z;
      return cz * this.lightmap.W + cx;
    }

    // ------------------------------------------------------------------ Puffer

    /** Wählt die interne Renderbreite passend zur Geräteleistung. */
    targetColumns() {
      const base = (CONFIG.RENDER_COLUMNS || 620) * this.quality;
      return Math.max(200, Math.round(base));
    }

    /** Canvas-Größe an Fenster/Gerätepixel anpassen und Puffer neu anlegen. */
    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const cssW = Math.max(1, Math.round(rect.width || this.canvas.clientWidth || 800));
      const cssH = Math.max(1, Math.round(rect.height || this.canvas.clientHeight || 450));
      this.cssWidth = cssW;
      this.cssHeight = cssH;

      const dpr = Math.min(2, root.devicePixelRatio || 1);
      this.dpr = dpr;
      const pixelW = Math.round(cssW * dpr);
      const pixelH = Math.round(cssH * dpr);
      if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
        this.canvas.width = pixelW;
        this.canvas.height = pixelH;
      }

      const cols = Math.min(this.targetColumns(), pixelW);
      const rows = Math.max(48, Math.round((cols * pixelH) / pixelW));
      if (cols === this.cols && rows === this.rows) return;

      this.cols = cols;
      this.rows = rows;
      this.off.width = cols;
      this.off.height = rows;
      this.image = this.offCtx.createImageData(cols, rows);
      this.buf = new Uint32Array(this.image.data.buffer);
      this.zbuf = new Float32Array(cols);
    }

    /** Ändert die Renderqualität (0.4 … 1.5). */
    setQuality(q) {
      this.quality = Math.max(0.4, Math.min(1.5, q));
      this.cols = 0; // erzwingt Neuaufbau im resize()
      this.resize();
    }

    /**
     * Passt die Qualität an die gemessene Bildrate an (mit Hysterese).
     * @param {number} avgFrameMs durchschnittliche Bildzeit
     */
    autoAdjustQuality(avgFrameMs) {
      if (avgFrameMs > 23 && this.quality > 0.45) {
        this.setQuality(this.quality - 0.08);
        return -1;
      }
      if (avgFrameMs < 13 && this.quality < 1) {
        this.setQuality(this.quality + 0.06);
        return 1;
      }
      return 0;
    }

    // ------------------------------------------------------------------ Sprites

    getPlayerSprite(color, frame, weapon) {
      const key = `${color}|${frame}|${weapon}`;
      let sprite = this.playerSprites.get(key);
      if (!sprite) {
        sprite = root.Textures.bakePlayerSprite(color, frame, weapon);
        this.playerSprites.set(key, sprite);
      }
      return sprite;
    }

    getCrateSprite(type) {
      if (!this.crateSprites) {
        this.crateSprites = {
          rifle: root.Textures.bakeCrateSprite('rifle'),
          shotgun: root.Textures.bakeCrateSprite('shotgun'),
        };
      }
      return this.crateSprites[type] || this.crateSprites.rifle;
    }

    /** Sprite für einen Loot-Drop (zwischengespeichert). */
    getLootSprite(kind) {
      if (!this.lootSprites) this.lootSprites = {};
      const key = kind === 'medkit' ? 'medkit' : kind === 'shotgun' ? 'shotgun' : 'rifle';
      if (!this.lootSprites[key]) {
        this.lootSprites[key] = root.Textures.bakeLootSprite(key);
      }
      return this.lootSprites[key];
    }

    // --------------------------------------------------------------- Rendern --

    /**
     * Zeichnet ein Frame.
     * @param {object} view
     *   camera:    {x, z, yaw, pitch, bob}
     *   players:   [{id, x, z, color, name, hp, alive, weapon, moving}]
     *   crates:    [{x, z, type, active}]
     *   particles: Partikelliste (client/js/particles.js)
     *   weapon:    Waffenindex
     *   flash:     0..1 Mündungsfeuer
     *   recoil:    Rückstoß in CSS-Pixeln
     *   slide:     0..1 Verschluss-/Pumpbewegung
     *   shake:     {x, y} Bildschirmwackeln (Weltkoordinaten bzw. Zeilen)
     *   walkPhase: Phase für das Waffen-Wippen
     *   selfId:    eigene Spieler-ID
     */
    render(view) {
      const cam = view.camera;
      const cols = this.cols;
      const rows = this.rows;
      const buf = this.buf;
      const zbuf = this.zbuf;

      // Bildschirmwackeln (x/z in Welteinheiten, y in Bildzeilen)
      const shake = view.shake || { x: 0, z: 0, y: 0 };
      const px = cam.x + (shake.x || 0);
      const pz = cam.z + (shake.z || 0);
      const camera = { x: px, z: pz, yaw: cam.yaw, pitch: cam.pitch };

      const dirX = Math.cos(cam.yaw);
      const dirZ = Math.sin(cam.yaw);
      // Zielen zoomt heran: kleineres Sichtfeld = längere Bildebene.
      const zoom = view.aim ? CONFIG.AIM.FOV_FACTOR : 1;
      const planeLen = this.planeLen * zoom;
      const planeX = -Math.sin(cam.yaw) * planeLen;
      const planeZ = Math.cos(cam.yaw) * planeLen;

      // Horizont verschiebt sich mit Blickneigung, Lauf-Wippen und Wackeln.
      // positive Blickneigung = nach oben schauen: der Horizont wandert nach unten.
      const horizon = rows / 2 + cam.pitch * rows * 0.85 + (cam.bob || 0) * rows + shake.y * rows;
      const maxView = CONFIG.MAX_VIEW_DISTANCE || 26;

      this.drawFloorCeiling(buf, cols, rows, camera, dirX, dirZ, planeX, planeZ, horizon);
      this.castWalls(buf, zbuf, cols, rows, camera, dirX, dirZ, planeX, planeZ, horizon, maxView);
      this.drawEntities(buf, zbuf, cols, rows, view, camera, dirX, dirZ, planeX, planeZ, horizon);
      this.drawParticles(buf, zbuf, cols, rows, view, camera, dirX, dirZ, planeX, planeZ, horizon);
      this.drawTracers(buf, zbuf, cols, rows, view, camera, dirX, dirZ, planeX, planeZ, horizon);

      // Puffer hochskaliert auf den Bildschirm (nearest neighbour = Pixel-Look).
      this.offCtx.putImageData(this.image, 0, 0);
      const ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.off, 0, 0, this.canvas.width, this.canvas.height);
      ctx.imageSmoothingEnabled = true;

      // Overlays in CSS-Pixeln
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawNameTags(ctx, view, camera, dirX, dirZ, planeX, planeZ, horizon);
      this.drawWeapon(ctx, view);
    }

    /**
     * Boden und Decke texturiert zeichnen ("floor casting").
     * Pro Bildzeile ist der Abstand konstant, die Weltkoordinate läuft mit;
     * pro Pixel wird die Boden-/Deckentextur abgetastet und mit der Lichtkarte
     * der jeweiligen Zelle multipliziert.
     */
    drawFloorCeiling(buf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const EYE = 0.5; // Augenhöhe (halbe Raumhöhe)
      const rx0 = dirX - planeX;
      const rz0 = dirZ - planeZ;
      const rx1 = dirX + planeX;
      const rz1 = dirZ + planeZ;

      const floorPix = this.floorTex.pixels;
      const ceilPix = this.ceilingTex.pixels;
      const texMask = this.floorTex.size - 1; // 64 → 63 (Potenz von zwei)
      const texScale = this.floorTex.size; // Weltkoordinate 0..1 → Texel
      const texSize = this.floorTex.size;
      const lm = this.lightmap;
      const lr = lm.lr;
      const lg = lm.lg;
      const lb = lm.lb;
      const lmW = lm.W;
      const lmH = lm.H;

      for (let y = 0; y < rows; y++) {
        const p = y - horizon;
        const isFloor = p >= 0;
        // Abstand dieser Zeile zur Kamera
        const dist = (EYE * rows) / Math.max(0.75, Math.abs(p));

        const stepX = (dist * (rx1 - rx0)) / cols;
        const stepZ = (dist * (rz1 - rz0)) / cols;
        let wx = cam.x + dist * rx0;
        let wz = cam.z + dist * rz0;

        const distFade = 1.95 / (1 + dist * 0.042);
        const fog = Math.min(0.92, Math.max(0, (dist - 10) / 24));
        const tex = isFloor ? floorPix : ceilPix;
        const rowStart = y * cols;

        for (let x = 0; x < cols; x++) {
          let cx = wx | 0;
          let cz = wz | 0;
          if (cx < 0) cx = 0;
          else if (cx >= lmW) cx = lmW - 1;
          if (cz < 0) cz = 0;
          else if (cz >= lmH) cz = lmH - 1;

          // Eine Texturkachel pro Kartenzelle
          const texX = ((wx - cx) * texScale) & texMask;
          const texY = ((wz - cz) * texScale) & texMask;
          const c = tex[texY * texSize + texX];

          const li = cz * lmW + cx;
          let r = clamp255((c & 255) * lr[li] * distFade);
          let g = clamp255(((c >> 8) & 255) * lg[li] * distFade);
          let b = clamp255(((c >> 16) & 255) * lb[li] * distFade);

          if (fog > 0) {
            r = clamp255(r + (FOG_R - r) * fog);
            g = clamp255(g + (FOG_G - g) * fog);
            b = clamp255(b + (FOG_B - b) * fog);
          }
          buf[rowStart + x] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);

          wx += stepX;
          wz += stepZ;
        }
      }
    }

    /** Wandpass: ein Raycast pro Bildschirmspalte, mit Lichtkarte und AO. */
    castWalls(buf, zbuf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon, maxView) {
      const texSize = root.Textures.TEXTURE_SIZE;
      const texMask = texSize - 1;
      const lm = this.lightmap;
      const lr = lm.lr;
      const lg = lm.lg;
      const lb = lm.lb;
      const lmW = lm.W;
      const lmH = lm.H;
      const ao = this.aoLut;

      for (let col = 0; col < cols; col++) {
        const cameraX = (2 * col) / cols - 1;
        const rdx = dirX + planeX * cameraX;
        const rdz = dirZ + planeZ * cameraX;
        const rayLen = Math.hypot(rdx, rdz) || 1;

        const hit = MAP.castRay(cam.x, cam.z, rdx, rdz, maxView);
        if (!hit.hit) {
          zbuf[col] = Infinity;
          continue;
        }

        const perp = Math.max(0.02, hit.dist / rayLen);
        zbuf[col] = perp;

        const lineH = (rows * WALL_HEIGHT) / perp;
        const top = horizon - lineH / 2;
        const bottom = horizon + lineH / 2;

        const tex = this.walls[hit.wallType] || this.walls[1];
        let texX = Math.floor(hit.wallX * texSize);
        if (texX < 0) texX = 0;
        else if (texX > texMask) texX = texMask;

        // Licht der Zelle direkt vor der Wand (dort steht der Betrachter im Raum)
        const lx = cam.x + rdx * (hit.dist / rayLen) * 0.94;
        const lz = cam.z + rdz * (hit.dist / rayLen) * 0.94;
        let cx = lx | 0;
        let cz = lz | 0;
        if (cx < 0) cx = 0;
        else if (cx >= lmW) cx = lmW - 1;
        if (cz < 0) cz = 0;
        else if (cz >= lmH) cz = lmH - 1;
        const li = cz * lmW + cx;

        let distFade = 1.8 / (1 + perp * 0.05);
        if (hit.side === 1) distFade *= 0.86; // Seitenflächen leicht abdunkeln
        const lrCol = lr[li] * distFade;
        const lgCol = lg[li] * distFade;
        const lbCol = lb[li] * distFade;
        const fog = Math.min(0.88, Math.max(0, (perp - 11) / 22));

        const yStart = Math.max(0, Math.floor(top));
        const yEnd = Math.min(rows, Math.ceil(bottom));
        const texStep = texSize / lineH;
        // AO-Nachschlagetabelle: 0 = Wandmitte, 127 = Kante
        const aoScale = 127 / Math.max(1, lineH);

        let texY = (yStart - top) * texStep;
        let aoIndex = (yStart - top) * aoScale;

        for (let y = yStart; y < yEnd; y++) {
          let ty = texY | 0;
          if (ty < 0) ty = 0;
          else if (ty > texMask) ty = texMask;
          texY += texStep;

          // Abstand von der Wandmitte in 0..1 (für die Kantenabdunklung)
          let a = aoIndex | 0;
          aoIndex += aoScale;
          if (a < 0) a = 0;
          else if (a > 127) a = 127;
          const edge = a > 63 ? a - 64 : 63 - a; // 0..63
          const aoFactor = ao[edge << 1];

          const c = tex.pixels[ty * texSize + texX];
          let r = clamp255((c & 255) * lrCol * aoFactor);
          let g = clamp255(((c >> 8) & 255) * lgCol * aoFactor);
          let b = clamp255(((c >> 16) & 255) * lbCol * aoFactor);

          if (fog > 0) {
            r = clamp255(r + (FOG_R - r) * fog);
            g = clamp255(g + (FOG_G - g) * fog);
            b = clamp255(b + (FOG_B - b) * fog);
          }
          buf[y * cols + col] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
        }
      }
    }

    /**
     * Billboards (Gegner, Kisten) mit Z-Buffer-Verdeckung zeichnen.
     * Figuren animieren anhand von Position und Zeit, Kisten werfen einen
     * kleinen Schatten auf den Boden.
     */
    drawEntities(buf, zbuf, cols, rows, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const list = [];
      const time = view.time || 0;

      for (const p of view.players || []) {
        if (!p.alive || p.id === view.selfId) continue;
        // Lauf-Animation: Frame aus Zeit und Bewegung
        const frame = p.moving ? 1 + (Math.floor(time * 6) % 2) : 0;
        list.push({
          kind: 'player',
          x: p.x,
          z: p.z,
          color: p.color,
          sprite: this.getPlayerSprite(p.color || '#ff5a4d', frame, p.weapon | 0),
          height: PLAYER_HEIGHT,
          lift: 0,
          shadow: 0.34,
        });
      }

      for (const c of view.crates || []) {
        if (!c.active) continue;
        list.push({
          kind: 'crate',
          x: c.x,
          z: c.z,
          sprite: this.getCrateSprite(c.type),
          height: CRATE_HEIGHT,
          lift: 0.02,
          shadow: 0.26,
        });
      }

      // Loot-Drops (Medkit/Munition): pulsieren leicht, damit sie auffallen.
      for (const item of view.loot || []) {
        if (!item || item.x == null || item.z == null) continue;
        const kind = item.kind || 'medkit';
        const pulse = kind === 'medkit' ? 1 + Math.sin(time * 4 + (item.id || 0) * 1.7) * 0.08 : 1;
        list.push({
          kind: 'loot',
          x: item.x,
          z: item.z,
          sprite: this.getLootSprite(kind),
          height: (kind === 'medkit' ? 0.3 : 0.24) * pulse,
          lift: 0.012,
          shadow: 0.2,
        });
      }

      const invDet = 1 / (planeX * dirZ - dirX * planeZ);
      const drawable = [];
      for (const item of list) {
        const relX = item.x - cam.x;
        const relZ = item.z - cam.z;
        item.transformX = invDet * (dirZ * relX - dirX * relZ);
        item.transformZ = invDet * (-planeZ * relX + planeX * relZ);
        if (item.transformZ <= 0.15) continue; // hinter der Kamera
        drawable.push(item);
      }
      drawable.sort((a, b) => b.transformZ - a.transformZ);

      const lm = this.lightmap;

      for (const item of drawable) {
        const depth = item.transformZ;
        const sprite = item.sprite;
        const screenH = (rows * item.height) / depth;
        const screenW = screenH * (sprite.width / sprite.height);
        const centerX = (cols / 2) * (1 + item.transformX / depth);
        const bottom = horizon + rows / (2 * depth) - (rows * item.lift) / depth;
        const top = bottom - screenH;

        // Bodenschatten (weiche Ellipse) – gibt der Figur Standfestigkeit
        if (item.shadow) {
          const sCol = Math.round(centerX);
          if (sCol >= 0 && sCol < cols && depth < zbuf[sCol] + 0.6) {
            const shadowW = Math.max(2, Math.round((screenW * item.shadow) | 0));
            const shadowRows = Math.max(1, Math.round(screenH * 0.045));
            for (let dy = 0; dy < shadowRows; dy++) {
              const y = Math.round(bottom) + dy;
              if (y < 0 || y >= rows) continue;
              const falloff = 1 - dy / shadowRows;
              for (let dx = -shadowW; dx <= shadowW; dx++) {
                const cx2 = sCol + dx;
                if (cx2 < 0 || cx2 >= cols) continue;
                const t = 1 - Math.abs(dx) / (shadowW + 1);
                const a = 0.42 * falloff * t * (1 - Math.min(1, depth / 14));
                if (a <= 0.01) continue;
                const idx = y * cols + cx2;
                const c = buf[idx];
                const r = (c & 255) * (1 - a);
                const g = ((c >> 8) & 255) * (1 - a);
                const b = ((c >> 16) & 255) * (1 - a);
                buf[idx] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
              }
            }
          }
        }

        // Licht der Zelle, in der die Figur steht
        const li = this.lightIndex(item.x | 0, item.z | 0);
        const distFade = 1.75 / (1 + depth * 0.05);
        const lrS = lm.lr[li] * distFade;
        const lgS = lm.lg[li] * distFade;
        const lbS = lm.lb[li] * distFade;
        const fog = Math.min(0.86, Math.max(0, (depth - 11) / 23));

        const x0 = centerX - screenW / 2;
        const colStart = Math.max(0, Math.floor(x0));
        const colEnd = Math.min(cols - 1, Math.ceil(x0 + screenW));
        const texStepX = sprite.width / screenW;
        const texStepY = sprite.height / screenH;
        const yStart = Math.max(0, Math.floor(top));
        const yEnd = Math.min(rows, Math.ceil(bottom));

        for (let col = colStart; col <= colEnd; col++) {
          if (depth >= zbuf[col]) continue; // von einer Wand verdeckt
          const texX = ((col - x0) * texStepX) | 0;
          if (texX < 0 || texX >= sprite.width) continue;

          let texY = (yStart - top) * texStepY;
          for (let y = yStart; y < yEnd; y++) {
            const ty = texY | 0;
            texY += texStepY;
            if (ty < 0 || ty >= sprite.height) continue;
            const c = sprite.pixels[ty * sprite.width + texX];
            if ((c >>> 24) < 40) continue; // transparent

            let r = clamp255((c & 255) * lrS);
            let g = clamp255(((c >> 8) & 255) * lgS);
            let b = clamp255(((c >> 16) & 255) * lbS);
            if (fog > 0) {
              r = clamp255(r + (FOG_R - r) * fog);
              g = clamp255(g + (FOG_G - g) * fog);
              b = clamp255(b + (FOG_B - b) * fog);
            }
            buf[y * cols + col] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
          }
        }
      }
    }

    /**
     * Partikel als kleine Kreise mit Tiefentest. Funken und Mündungsfeuer
     * werden additiv gemischt (leuchten), Rauch und Blut normal.
     */
    drawParticles(buf, zbuf, cols, rows, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const items = view.particles;
      if (!items || items.length === 0) return;

      const invDet = 1 / (planeX * dirZ - dirX * planeZ);

      for (const pt of items) {
        const relX = pt.x - cam.x;
        const relZ = pt.z - cam.z;
        const tx = invDet * (dirZ * relX - dirX * relZ);
        const tz = invDet * (-planeZ * relX + planeX * relZ);
        if (tz <= 0.12) continue;

        const centerX = (cols / 2) * (1 + tx / tz);
        // Höhe 0..1 in Bildzeilen umrechnen (Bodenlinie − Höhe)
        const floorY = horizon + rows / (2 * tz);
        const centerY = floorY - (rows * pt.y) / tz;
        const radius = Math.max(0.6, ((rows * pt.size) / tz) * 0.5);

        const lifeRatio = Math.max(0, Math.min(1, pt.life / pt.maxLife));
        const alpha = pt.kind === 'smoke' ? 0.42 * lifeRatio : Math.min(1, lifeRatio * 1.4);
        if (alpha <= 0.01) continue;

        const colStart = Math.max(0, Math.floor(centerX - radius));
        const colEnd = Math.min(cols - 1, Math.ceil(centerX + radius));
        const rowStartY = Math.max(0, Math.floor(centerY - radius));
        const rowEndY = Math.min(rows - 1, Math.ceil(centerY + radius));
        const r2 = radius * radius;
        const cr = pt.color[0];
        const cg = pt.color[1];
        const cb = pt.color[2];

        for (let col = colStart; col <= colEnd; col++) {
          if (tz >= zbuf[col]) continue; // hinter einer Wand
          const dx = col - centerX;
          const dx2 = dx * dx;
          if (dx2 > r2) continue;
          for (let y = rowStartY; y <= rowEndY; y++) {
            const dy = y - centerY;
            const d2 = dx2 + dy * dy;
            if (d2 > r2) continue;
            // weicher Rand
            const edge = 1 - Math.sqrt(d2) / radius;
            const a = alpha * Math.min(1, edge * 1.8);
            if (a <= 0.01) continue;

            const idx = y * cols + col;
            const c = buf[idx];
            const br = c & 255;
            const bg = (c >> 8) & 255;
            const bb = (c >> 16) & 255;

            let r;
            let g;
            let b;
            if (pt.additive) {
              r = br + cr * a;
              g = bg + cg * a;
              b = bb + cb * a;
            } else {
              r = br + (cr - br) * a;
              g = bg + (cg - bg) * a;
              b = bb + (cb - bb) * a;
            }
            buf[idx] =
              (255 << 24) | ((clamp255(b) | 0) << 16) | ((clamp255(g) | 0) << 8) | (clamp255(r) | 0);
          }
        }
      }
    }

    /**
     * Namensschilder über den Figuren – in voller Auflösung, damit sie auch auf
     * kleinen Bildschirmen lesbar bleiben. Wände verdecken sie.
     */
    drawNameTags(ctx, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const scale = this.canvas.width / this.cols;
      const dpr = this.dpr;
      const invDet = 1 / (planeX * dirZ - dirX * planeZ);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const fontSize = Math.round(13 * dpr);
      ctx.font = `600 ${fontSize}px system-ui, sans-serif`;

      for (const p of view.players || []) {
        if (!p.alive || p.id === view.selfId) continue;

        const relX = p.x - cam.x;
        const relZ = p.z - cam.z;
        const tx = invDet * (dirZ * relX - dirX * relZ);
        const tz = invDet * (-planeZ * relX + planeX * relZ);
        if (tz <= 0.4) continue;

        const centerCol = (this.cols / 2) * (1 + tx / tz);
        const colIndex = Math.round(centerCol);
        if (colIndex < 0 || colIndex >= this.cols) continue;
        if (tz >= this.zbuf[colIndex] + 0.4) continue;

        const bottomBuf = horizon + this.rows / (2 * tz);
        const topBuf = bottomBuf - (this.rows * PLAYER_HEIGHT) / tz;

        const screenX = (centerCol * scale) / dpr;
        const screenY = (topBuf * scale) / dpr;

        // Bots werden markiert, sobald man nah genug heran ist.
        const isBot = p.bot === true;
        const nearBot = isBot && tz <= (CONFIG.BOT_MARK_RANGE || 9);

        const label = p.name || 'Gegner';
        const nameFont = ctx.font;
        const badgeFont = `700 ${Math.round(10 * dpr)}px system-ui, sans-serif`;
        // Badge: "BOT" bei nahen Bots, "SCHUTZ" bei Spawn-Schutz
        const badgeText = nearBot ? 'BOT' : p.protected ? 'SCHUTZ' : '';
        ctx.font = badgeFont;
        const badgeW = badgeText ? ctx.measureText(badgeText).width + 8 * dpr : 0;
        ctx.font = nameFont;

        const textW = ctx.measureText(label).width;
        const padX = 7 * dpr;
        const boxW = textW + padX * 2 + badgeW;
        const boxH = fontSize + 6 * dpr;
        const boxX = screenX - boxW / 2;
        const boxY = screenY - boxH - 9 * dpr;
        const radius = Math.min(6 * dpr, boxH / 2);

        // Hintergrund mit abgerundeten Ecken (nahe Bots orange, Schutz cyan)
        ctx.fillStyle = nearBot
          ? 'rgba(38,20,6,0.88)'
          : p.protected
            ? 'rgba(6,26,34,0.88)'
            : 'rgba(6,9,13,0.78)';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(boxX, boxY, boxW, boxH, radius);
        else ctx.rect(boxX, boxY, boxW, boxH);
        ctx.fill();
        ctx.strokeStyle = nearBot
          ? 'rgba(255,154,77,0.95)'
          : p.protected
            ? 'rgba(90,200,255,0.9)'
            : 'rgba(255,255,255,0.14)';
        ctx.lineWidth = nearBot || p.protected ? dpr * 1.6 : dpr;
        ctx.stroke();

        // Badge (BOT / SCHUTZ) und Pfeil über dem Kopf bei nahen Bots
        if (nearBot) {
          const pulse = 0.65 + 0.35 * Math.sin((view.time || 0) * 6);
          ctx.fillStyle = `rgba(255,154,77,${0.95 * pulse})`;
          ctx.beginPath();
          ctx.moveTo(screenX - 6 * dpr, boxY - 9 * dpr);
          ctx.lineTo(screenX + 6 * dpr, boxY - 9 * dpr);
          ctx.lineTo(screenX, boxY - 2 * dpr);
          ctx.closePath();
          ctx.fill();
        }

        ctx.textAlign = 'left';
        if (badgeText) {
          ctx.font = badgeFont;
          ctx.fillStyle = nearBot ? '#ffb066' : '#7fd4ff';
          ctx.fillText(badgeText, boxX + padX, boxY + boxH / 2 + dpr * 0.5);
        }

        // Lebensbalken (Bots haben nur 50 HP, deshalb eigener Maximalwert)
        const maxHp = p.maxHp || 200;
        const hpRatio = Math.max(0, Math.min(1, (p.hp || 0) / maxHp));
        const barH = Math.max(2, Math.round(3 * dpr));
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(boxX, boxY + boxH, boxW, barH);
        ctx.fillStyle = hpRatio > 0.5 ? '#5bd66a' : hpRatio > 0.22 ? '#e8c14a' : '#e04b3a';
        ctx.fillRect(boxX, boxY + boxH, boxW * hpRatio, barH);

        ctx.font = nameFont;
        ctx.fillStyle = p.color || '#ffffff';
        ctx.fillText(label, boxX + padX + badgeW, boxY + boxH / 2 + dpr * 0.5);
        ctx.textAlign = 'center';
      }
      ctx.globalAlpha = 1;
    }

    // ---------------------------------------------------------------- Waffe --

    /**
     * Leuchtspuren (Tracer) fremder Schüsse: helle Linie von der Waffe des
     * Schützen bis zum Einschlag, additiv gemischt und mit Z-Buffer-Test,
     * damit Wände die Spur korrekt verdecken.
     */
    drawTracers(buf, zbuf, cols, rows, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const list = view.tracers;
      if (!list || list.length === 0) return;

      const invDet = 1 / (planeX * dirZ - dirX * planeZ);
      const lift = 0.42; // Waffenhöhe als Anteil der Raumhöhe
      const NEAR = 0.22; // nahe Kameralebene (kleiner = näher dran)

      /** Weltpunkt in Kamerakoordinaten (tx = seitlich, depth = nach vorn). */
      const toCamera = (x, z) => {
        const relX = x - cam.x;
        const relZ = z - cam.z;
        return {
          tx: invDet * (dirZ * relX - dirX * relZ),
          depth: invDet * (-planeZ * relX + planeX * relZ),
        };
      };

      for (const tr of list) {
        const life = Math.max(0, Math.min(1, tr.life == null ? 1 : tr.life));
        if (life <= 0.02) continue;

        let a = toCamera(tr.ax, tr.az);
        let b = toCamera(tr.bx, tr.bz);

        // Segment an der nahen Ebene abschneiden: Schüsse, die dicht am Spieler
        // vorbeigehen, sollen trotzdem als Spur zu sehen sein.
        if (a.depth < NEAR && b.depth < NEAR) continue;
        if (a.depth < NEAR) {
          const f = (NEAR - a.depth) / (b.depth - a.depth);
          a = { tx: a.tx + (b.tx - a.tx) * f, depth: NEAR };
        } else if (b.depth < NEAR) {
          const f = (NEAR - b.depth) / (a.depth - b.depth);
          b = { tx: b.tx + (a.tx - b.tx) * f, depth: NEAR };
        }

        const ax0 = (cols / 2) * (1 + a.tx / a.depth);
        const ay0 = horizon + rows / (2 * a.depth) - (rows * lift) / a.depth;
        const bx0 = (cols / 2) * (1 + b.tx / b.depth);
        const by0 = horizon + rows / (2 * b.depth) - (rows * lift) / b.depth;

        const span = Math.hypot(bx0 - ax0, by0 - ay0);
        const steps = Math.max(10, Math.min(180, Math.round(span * 0.8)));

        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const col = Math.round(ax0 + (bx0 - ax0) * t);
          const row = Math.round(ay0 + (by0 - ay0) * t);
          if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
          const depth = a.depth + (b.depth - a.depth) * t;
          if (depth >= zbuf[col]) continue; // hinter einer Wand

          // Vorne (nahe der Mündung) hell, zum Einschlag hin ausblendend
          const strength = life * (0.95 - t * 0.5);
          for (let d = -1; d <= 1; d++) {
            const px = col + d;
            if (px < 0 || px >= cols) continue;
            if (depth >= zbuf[px]) continue;
            const w = strength * (d === 0 ? 1 : 0.4);
            if (w <= 0.02) continue;
            const idx = row * cols + px;
            const c = buf[idx];
            const r0 = c & 255;
            const g0 = (c >> 8) & 255;
            const b0 = (c >> 16) & 255;
            const r = Math.min(255, r0 + (255 - r0) * w);
            const g = Math.min(255, g0 + (240 - g0) * w);
            const b = Math.min(255, b0 + (165 - b0) * w);
            buf[idx] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
          }
        }
      }
    }

    drawWeapon(ctx, view) {
      const w = this.cssWidth;
      const h = this.cssHeight;
      const weapon = view.weapon | 0;
      const bob = view.walkPhase || 0;
      const bobX = Math.sin(bob) * 6;
      const bobY = Math.abs(Math.cos(bob)) * 5;
      const recoil = view.recoil || 0;
      const slide = Math.max(0, Math.min(1, view.slide || 0));

      // Beim Zielen wandert die Waffe in die Bildmitte und wird aufgerichtet.
      const aim = view.aim === true;
      const rot = ((aim ? -4 : -20) * Math.PI) / 180;
      const scale = (Math.min(w, h) / (view.touchMode ? 520 : 500)) * (aim ? 1.06 : 1);
      const restX = view.touchMode ? w * 0.6 : w * 0.74;
      const baseX = (aim ? w * 0.5 - 4 : restX) + bobX * (aim ? 0.4 : 1) - recoil * 0.2;
      const baseY =
        h + 12 + bobY + recoil * 1.1 - (view.touchMode ? h * 0.09 : 0) - (aim ? h * 0.07 : 0);

      ctx.save();
      ctx.translate(baseX, baseY);
      ctx.rotate(rot);
      ctx.scale(scale, scale);
      ctx.shadowColor = 'rgba(0,0,0,0.5)';
      ctx.shadowBlur = 14 * scale;
      ctx.lineJoin = 'round';

      if (weapon === 1) this.drawRifle(ctx, slide);
      else if (weapon === 2) this.drawShotgun(ctx, slide);
      else this.drawPistol(ctx, slide);

      ctx.shadowBlur = 0;
      ctx.restore();

      // Muendungsfeuer: lokale Muendungsposition mit derselben Transformation
      if (view.flash > 0.01) {
        const muzzle = weapon === 2
          ? { x: 0, y: -186, size: 78 }
          : weapon === 1
            ? { x: 0, y: -182, size: 58 }
            : { x: 0, y: -126, size: 46 };
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const mx = baseX + (muzzle.x * cos - muzzle.y * sin) * scale;
        const my = baseY + (muzzle.x * sin + muzzle.y * cos) * scale;
        const size = muzzle.size * scale * (0.7 + view.flash * 0.8);

        const grad = ctx.createRadialGradient(mx, my, 0, mx, my, size);
        grad.addColorStop(0, 'rgba(255,255,240,' + (0.95 * view.flash) + ')');
        grad.addColorStop(0.3, 'rgba(255,224,130,' + (0.85 * view.flash) + ')');
        grad.addColorStop(0.65, 'rgba(255,140,50,' + (0.4 * view.flash) + ')');
        grad.addColorStop(1, 'rgba(255,90,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(mx, my, size, 0, Math.PI * 2);
        ctx.fill();

        // Flammenzacken
        ctx.fillStyle = 'rgba(255,236,175,' + (0.9 * view.flash) + ')';
        ctx.beginPath();
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2 + (view.time || 0) * 14;
          const r = size * (i % 2 === 0 ? 1.2 : 0.4);
          const px = mx + Math.cos(a) * r;
          const py = my + Math.sin(a) * r * 0.85;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }

    /** Handschuh am Griff (von allen Waffen benutzt). */
    drawHand(ctx, x, y, w, h, angle = 0) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const grad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
      grad.addColorStop(0, '#4b5665');
      grad.addColorStop(1, '#2a313b');
      ctx.fillStyle = grad;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(7, h / 2));
      else ctx.rect(-w / 2, -h / 2, w, h);
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,11,15,0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      // Fingerandeutung
      ctx.strokeStyle = 'rgba(10,14,19,0.55)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 3; i++) {
        const fy = -h / 2 + (h / 4) * (i + 1);
        ctx.beginPath();
        ctx.moveTo(-w / 2 + 2, fy);
        ctx.lineTo(w / 2 - 2, fy);
        ctx.stroke();
      }
      ctx.restore();
    }

    /** Pistole: breiter Schlitten, Rahmen, Griff mit Hand. */
    drawPistol(ctx, slide) {
      const back = slide * 16;

      // Unterarm
      ctx.fillStyle = '#232a34';
      ctx.beginPath();
      ctx.moveTo(-34, 44);
      ctx.lineTo(34, 44);
      ctx.lineTo(44, 180);
      ctx.lineTo(-44, 180);
      ctx.closePath();
      ctx.fill();

      // Griff
      const grip = ctx.createLinearGradient(-14, -60, 26, 30);
      grip.addColorStop(0, '#4a5564');
      grip.addColorStop(1, '#2b323d');
      ctx.fillStyle = grip;
      ctx.beginPath();
      ctx.moveTo(-14, -62);
      ctx.lineTo(20, -62);
      ctx.lineTo(32, 22);
      ctx.lineTo(-4, 22);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      for (let i = 0; i < 4; i++) ctx.fillRect(-10 + i * 2, -50 + i * 16, 26, 6);

      // Rahmen und Abzugsbuegel
      ctx.fillStyle = '#39424f';
      ctx.beginPath();
      ctx.moveTo(-22, -84);
      ctx.lineTo(26, -84);
      ctx.lineTo(24, -58);
      ctx.lineTo(-20, -58);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(10,14,19,0.8)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(2, -60, 12, 0, Math.PI);
      ctx.stroke();

      // Schlitten
      const slideGrad = ctx.createLinearGradient(-26, -124, 26, -70);
      slideGrad.addColorStop(0, '#78859a');
      slideGrad.addColorStop(0.5, '#525d6b');
      slideGrad.addColorStop(1, '#333b46');
      ctx.fillStyle = slideGrad;
      ctx.beginPath();
      ctx.moveTo(-24, -122 + back);
      ctx.lineTo(26, -122 + back);
      ctx.lineTo(26, -80 + back);
      ctx.lineTo(-24, -80 + back);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,11,15,0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Laufoeffnung, Kimme, Auswurf
      ctx.fillStyle = '#0a0d11';
      ctx.fillRect(-8, -128 + back, 16, 9);
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(-24, -118 + back, 50, 3);
      ctx.fillStyle = '#20262f';
      ctx.fillRect(-14, -126 + back, 5, 6);
      ctx.fillRect(10, -126 + back, 5, 6);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(12, -112 + back, 12, 14);

      // Hand am Griff
      this.drawHand(ctx, 8, -36, 26, 34, 0.4);
    }

    /** Sturmgewehr: Gehaeuse, Lauf mit Kuehlrippen, Magazin, zwei Haende. */
    drawRifle(ctx, slide) {
      const back = slide * 12;

      // Unterarm
      ctx.fillStyle = '#232a34';
      ctx.beginPath();
      ctx.moveTo(-30, 40);
      ctx.lineTo(40, 40);
      ctx.lineTo(50, 180);
      ctx.lineTo(-40, 180);
      ctx.closePath();
      ctx.fill();

      // Schulterstuetzung
      const stock = ctx.createLinearGradient(-44, -20, 10, 40);
      stock.addColorStop(0, '#3d4756');
      stock.addColorStop(1, '#252c36');
      ctx.fillStyle = stock;
      ctx.beginPath();
      ctx.moveTo(-46, -18);
      ctx.lineTo(2, -18);
      ctx.lineTo(8, 40);
      ctx.lineTo(-38, 44);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.07)';
      ctx.fillRect(-42, -12, 44, 5);

      // Gehaeuse
      const body = ctx.createLinearGradient(-34, -130, 34, -20);
      body.addColorStop(0, '#6a7788');
      body.addColorStop(0.45, '#46515f');
      body.addColorStop(1, '#2b333d');
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.moveTo(-32, -20);
      ctx.lineTo(30, -20);
      ctx.lineTo(27, -124 - back);
      ctx.lineTo(-26, -124 - back);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,11,15,0.8)';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Lauf mit Kuehlrippen
      ctx.fillStyle = '#1d242c';
      ctx.fillRect(-12, -176 - back, 24, 54);
      ctx.fillStyle = 'rgba(190,215,240,0.14)';
      for (let i = 0; i < 4; i++) ctx.fillRect(-12, -168 - back + i * 11, 24, 4);
      ctx.fillStyle = '#0a0d11';
      ctx.fillRect(-7, -184 - back, 14, 10);
      ctx.fillStyle = '#20262f';
      ctx.fillRect(-3, -192 - back, 6, 9); // Korn

      // Details: Staubschutzklappe, Schiene, Kontrollleuchte
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fillRect(10, -104 - back, 16, 20);
      ctx.fillStyle = 'rgba(255,255,255,0.13)';
      ctx.fillRect(-30, -116 - back, 56, 3);
      ctx.fillStyle = 'rgba(90,210,255,0.6)';
      ctx.fillRect(-24, -100 - back, 14, 3);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      for (let i = 0; i < 5; i++) ctx.fillRect(-30, -92 - back + i * 14, 58, 3);

      // Magazin
      const mag = ctx.createLinearGradient(-18, -40, 18, 52);
      mag.addColorStop(0, '#4a5564');
      mag.addColorStop(1, '#242b34');
      ctx.fillStyle = mag;
      ctx.beginPath();
      ctx.moveTo(-16, -34);
      ctx.lineTo(16, -34);
      ctx.lineTo(24, 52);
      ctx.lineTo(-8, 52);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,11,15,0.8)';
      ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(-14, -22, 30, 4);
      ctx.fillRect(-12, 2, 32, 4);

      // Haende: Abzughand und Vorderschaft
      this.drawHand(ctx, 14, -26, 26, 34, 0.3);
      this.drawHand(ctx, -8, -104 - back, 30, 26, -0.2);
    }

    /** Schrotflinte: Doppellaeufe, hoelzerner Vorderschaft, Pumpe bewegt sich. */
    drawShotgun(ctx, slide) {
      const pump = slide * 18;

      // Unterarm
      ctx.fillStyle = '#232a34';
      ctx.beginPath();
      ctx.moveTo(-34, 44);
      ctx.lineTo(36, 44);
      ctx.lineTo(48, 180);
      ctx.lineTo(-42, 180);
      ctx.closePath();
      ctx.fill();

      // Kolben (Holz)
      const wood = ctx.createLinearGradient(-44, -20, 26, 50);
      wood.addColorStop(0, '#96693c');
      wood.addColorStop(0.5, '#74502c');
      wood.addColorStop(1, '#472e18');
      ctx.fillStyle = wood;
      ctx.beginPath();
      ctx.moveTo(-44, -18);
      ctx.lineTo(4, -18);
      ctx.lineTo(12, 48);
      ctx.lineTo(-34, 50);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(-40, -12, 40, 5);

      // Systemkasten
      ctx.fillStyle = '#39424f';
      ctx.fillRect(-30, -104, 58, 86);
      ctx.strokeStyle = 'rgba(8,11,15,0.85)';
      ctx.lineWidth = 3;
      ctx.strokeRect(-30, -104, 58, 86);
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(-24, -86, 46, 7);

      // Doppellaeufe
      const barrel = ctx.createLinearGradient(-26, -186, 26, -100);
      barrel.addColorStop(0, '#66727f');
      barrel.addColorStop(0.45, '#39434f');
      barrel.addColorStop(1, '#20262e');
      ctx.fillStyle = barrel;
      ctx.fillRect(-26, -192, 23, 92);
      ctx.fillRect(3, -192, 23, 92);
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(-25, -188, 4, 84);
      ctx.fillRect(4, -188, 4, 84);
      ctx.fillStyle = '#070a0d';
      ctx.fillRect(-23, -196, 17, 9);
      ctx.fillRect(6, -196, 17, 9);

      // Vorderschaft (Pumpe)
      const pumpGrad = ctx.createLinearGradient(-34, -150, 34, -96);
      pumpGrad.addColorStop(0, '#a87945');
      pumpGrad.addColorStop(1, '#5b3f22');
      ctx.fillStyle = pumpGrad;
      ctx.beginPath();
      ctx.moveTo(-34, -132 + pump);
      ctx.lineTo(34, -132 + pump);
      ctx.lineTo(31, -96 + pump);
      ctx.lineTo(-31, -96 + pump);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(8,11,15,0.75)';
      ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,0.32)';
      for (let i = 0; i < 5; i++) ctx.fillRect(-30, -126 + pump + i * 6, 60, 2);

      // Haende
      this.drawHand(ctx, 12, -32, 26, 34, 0.3);
      this.drawHand(ctx, -6, -118 + pump, 34, 28, -0.15);
    }
  }

  root.Renderer = Renderer;
})(typeof self !== 'undefined' ? self : this);
