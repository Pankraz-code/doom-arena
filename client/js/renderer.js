/**
 * client/js/renderer.js
 * -----------------------------------------------------------------------------
 * Raycasting-Renderer (Wolfenstein/Doom-Technik) auf einem Canvas 2D:
 *
 *  1. Die Welt wird in eine kleine Pixelpuffer-Auflösung gerendert
 *     (z. B. 480x270). Das ist auf Smartphones schnell genug.
 *  2. Pro Bildschirmspalte wird ein Strahl durch das Zellenraster geschickt
 *     (MAP.castRay), die Wand texturiert und der Abstand in einem Z-Buffer
 *     gespeichert.
 *  3. Gegner und Munitionskisten werden als Billboards gezeichnet und pro
 *     Spalte gegen den Z-Buffer geprüft (Verdeckung durch Wände).
 *  4. Der Puffer wird hochskaliert auf den Bildschirm gezeichnet (Retro-Look),
 *     danach kommen Waffe, Mündungsfeuer und Fadenkreuz in voller Auflösung.
 *
 * Der Renderer kennt kein Netzwerk und keinen Spielzustand – er bekommt pro
 * Frame ein "view"-Objekt und zeichnet es.
 */
(function (root) {
  'use strict';

  const ARENA = root.ARENA || (root.ARENA = {});
  const MAP = ARENA.MAP;
  const CONFIG = ARENA.CONFIG;

  // Nebelfarbe: entfernte Wände laufen in diesen Ton.
  const FOG_R = 16;
  const FOG_G = 20;
  const FOG_B = 28;

  /** Farbkanal auf 0..255 begrenzen (bleibt ganzzahlig für die Bit-Packung). */
  function clamp255(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  // Höhe einer Wand in Welteinheiten (1 = Deckenhöhe)
  const WALL_HEIGHT = 1;
  // Figurenhöhe als Anteil der Wandhöhe (Spieler wirken etwas kleiner als Räume)
  const PLAYER_HEIGHT = 0.82;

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
      this.playerSprites = new Map();
      this.crateSprites = null;

      this.planeLen = Math.tan(((CONFIG.FOV_DEG || 78) * Math.PI) / 360);
      this.quality = 1; // wird vom Spiel je nach Gerät gesetzt (0.7 = Handy)

      this.resize();
    }

    /** Wählt die interne Renderbreite passend zur Geräteleistung. */
    targetColumns() {
      const base = (CONFIG.RENDER_COLUMNS || 480) * this.quality;
      return Math.max(220, Math.round(base));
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

      // Interne Auflösung: feste Spaltenzahl, Seitenverhältnis beibehalten.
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

    /** Ändert die Renderqualität (0.5 … 1.5). */
    setQuality(q) {
      this.quality = Math.max(0.4, Math.min(1.5, q));
      this.cols = 0; // erzwingt Neuaufbau im resize()
      this.resize();
    }

    getPlayerSprite(color) {
      let sprite = this.playerSprites.get(color);
      if (!sprite) {
        sprite = root.Textures.bakePlayerSprite(color);
        this.playerSprites.set(color, sprite);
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

    // --------------------------------------------------------------- Rendern --

    /**
     * Zeichnet ein Frame.
     * @param {object} view
     *   camera:   {x, z, yaw, pitch, bob}
     *   players:  [{id, x, z, color, name, hp, alive}]
     *   crates:   [{x, z, type, active}]
     *   weapon:   Index der aktuellen Waffe
     *   flash:    0..1 Mündungsfeuer
     *   recoil:   Rückstoß in CSS-Pixeln
     *   selfId:   eigene Spieler-ID
     *   walkPhase:Phase für Waffen-Wippen
     */
    render(view) {
      const cam = view.camera;
      const cols = this.cols;
      const rows = this.rows;
      const buf = this.buf;
      const zbuf = this.zbuf;

      const dirX = Math.cos(cam.yaw);
      const dirZ = Math.sin(cam.yaw);
      const planeX = -Math.sin(cam.yaw) * this.planeLen;
      const planeZ = Math.cos(cam.yaw) * this.planeLen;

      // Horizont verschiebt sich mit Blickneigung und Lauf-Wippen.
      const horizon = rows / 2 - cam.pitch * rows * 0.85 + (cam.bob || 0) * rows;
      const maxView = CONFIG.MAX_VIEW_DISTANCE || 26;

      this.drawFloorCeiling(buf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon);
      this.castWalls(buf, zbuf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon, maxView);
      this.drawEntities(buf, zbuf, cols, rows, view, cam, dirX, dirZ, planeX, planeZ, horizon);

      // Puffer auf den Bildschirm zeichnen (nearest neighbour = Retro-Pixel).
      this.offCtx.putImageData(this.image, 0, 0);
      const ctx = this.ctx;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.off, 0, 0, this.canvas.width, this.canvas.height);
      ctx.imageSmoothingEnabled = true;

      // Overlays in CSS-Pixeln
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.drawNameTags(ctx, view, cam, dirX, dirZ, planeX, planeZ, horizon);
      this.drawWeapon(ctx, view);
    }

    /**
     * Boden und Decke perspektivisch als Kachelmuster zeichnen ("floor
     * casting"). Für jede Bildzeile ist der Abstand konstant, deshalb werden
     * die Weltkoordinaten pro Zeile einmal berechnet und dann pro Spalte
     * fortgeschrieben – das ist deutlich billiger als ein Raycast pro Pixel.
     */
    drawFloorCeiling(buf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const EYE = 0.5; // Augenhöhe in Welteinheiten (halbe Raumhöhe)
      const rx0 = dirX - planeX;
      const rz0 = dirZ - planeZ;
      const rx1 = dirX + planeX;
      const rz1 = dirZ + planeZ;

      for (let y = 0; y < rows; y++) {
        const p = y - horizon;
        const isFloor = p >= 0;
        // Abstand der Zeile zur Kamera (p=0 ist der Horizont → sehr weit weg)
        const dist = (EYE * rows) / Math.max(0.75, Math.abs(p));

        const stepX = (dist * (rx1 - rx0)) / cols;
        const stepZ = (dist * (rz1 - rz0)) / cols;
        let wx = cam.x + dist * rx0;
        let wz = cam.z + dist * rz0;

        const light = Math.min(1.25, 1.7 / (1 + dist * 0.2));
        const fog = Math.min(0.92, Math.max(0, (dist - 6) / 22));

        // Grundfarben: staubiger Boden, dunkle Deckenpaneele
        const cr = isFloor ? 78 : 40;
        const cg = isFloor ? 68 : 45;
        const cb = isFloor ? 54 : 56;

        const rowStart = y * cols;
        for (let x = 0; x < cols; x++) {
          const cx = wx | 0;
          const cz = wz | 0;
          const checker = ((cx + cz) & 1) === 0;

          // Fugen an den Zellrändern zeichnen dem Boden Tiefe.
          const fx = wx - cx;
          const fz = wz - cz;
          const grout = fx < 0.05 || fz < 0.05 ? 0.62 : 1;

          // Kleine, billige Variation pro Kachel (kein echter Zufall nötig)
          const jitter = ((cx * 928371 + cz * 123789) & 7) * 2.2;

          const tone = (checker ? 1 : 0.82) * grout;
          let r = clamp255((cr + jitter) * tone * light);
          let g = clamp255((cg + jitter) * tone * light);
          let b = clamp255((cb + jitter) * tone * light);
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

    /** Wandpass: ein Raycast pro Bildschirmspalte. */
    castWalls(buf, zbuf, cols, rows, cam, dirX, dirZ, planeX, planeZ, horizon, maxView) {
      const texSize = root.Textures.TEXTURE_SIZE;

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

        // castRay liefert die euklidische Distanz; für die Projektion brauchen
        // wir die senkrechte Distanz zur Bildebene (sonst Fischaugen-Effekt).
        const perp = Math.max(0.02, hit.dist / rayLen);
        zbuf[col] = perp;

        const lineH = (rows * WALL_HEIGHT) / perp;
        const top = horizon - lineH / 2;
        const bottom = horizon + lineH / 2;

        const tex = this.walls[hit.wallType] || this.walls[1];
        let texX = Math.floor(hit.wallX * texSize);
        if (texX < 0) texX = 0;
        if (texX >= texSize) texX = texSize - 1;

        // Beleuchtung: nah = hell, weit = dunkel; Seitenflächen abdunkeln.
        let light = 1.62 - perp * 0.062;
        if (hit.side === 1) light *= 0.72;
        light = Math.max(0.32, Math.min(1.35, light));
        const fog = Math.min(0.88, Math.max(0, (perp - 7) / 20));

        const yStart = Math.max(0, Math.floor(top));
        const yEnd = Math.min(rows, Math.ceil(bottom));
        const texStep = texSize / lineH;

        let texY = (yStart - top) * texStep;
        for (let y = yStart; y < yEnd; y++) {
          let ty = texY | 0;
          if (ty < 0) ty = 0;
          if (ty >= texSize) ty = texSize - 1;
          texY += texStep;

          const c = tex.pixels[ty * texSize + texX];
          // Kanäle auf 0..255 begrenzen: sonst "läuft" ein zu heller Wert in
          // die benachbarten Bytes und erzeugt falsche Farben.
          let r = clamp255((c & 255) * light);
          let g = clamp255(((c >> 8) & 255) * light);
          let b = clamp255(((c >> 16) & 255) * light);
          if (fog > 0) {
            r = clamp255(r + (FOG_R - r) * fog);
            g = clamp255(g + (FOG_G - g) * fog);
            b = clamp255(b + (FOG_B - b) * fog);
          }
          buf[y * cols + col] = (255 << 24) | ((b | 0) << 16) | ((g | 0) << 8) | (r | 0);
        }
      }
    }

    /** Billboards (Gegner, Kisten) mit Z-Buffer-Verdeckung zeichnen. */
    drawEntities(buf, zbuf, cols, rows, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const list = [];

      for (const p of view.players || []) {
        if (!p.alive || p.id === view.selfId) continue;
        list.push({
          kind: 'player',
          x: p.x,
          z: p.z,
          sprite: this.getPlayerSprite(p.color || '#ff5a4d'),
          height: PLAYER_HEIGHT,
          lift: 0,
        });
      }

      for (const c of view.crates || []) {
        if (!c.active) continue;
        list.push({
          kind: 'crate',
          x: c.x,
          z: c.z,
          sprite: this.getCrateSprite(c.type),
          height: 0.34,
          lift: 0.02,
        });
      }

      // Kameratransformation: vorwärts/rückwärts + seitlich
      const invDet = 1 / (planeX * dirZ - dirX * planeZ);
      const drawable = [];
      for (const item of list) {
        const relX = item.x - cam.x;
        const relZ = item.z - cam.z;
        item.transformX = invDet * (dirZ * relX - dirX * relZ);
        item.transformZ = invDet * (-planeZ * relX + planeX * relZ);
        if (item.transformZ <= 0.15) continue; // hinter der Kamera
        item.dist = Math.hypot(relX, relZ);
        drawable.push(item);
      }
      // Weit entfernte zuerst zeichnen, damit nahe Figuren davor liegen.
      drawable.sort((a, b) => b.transformZ - a.transformZ);

      for (const item of drawable) {
        const depth = item.transformZ;
        const sprite = item.sprite;
        const screenH = (rows * item.height) / depth;
        const screenW = screenH * (sprite.width / sprite.height);
        const centerX = (cols / 2) * (1 + item.transformX / depth);
        // Unterkante der Figur steht auf dem Boden an dieser Entfernung.
        const bottom = horizon + rows / (2 * depth) - (rows * item.lift) / depth;
        const top = bottom - screenH;

        const x0 = centerX - screenW / 2;
        const colStart = Math.max(0, Math.floor(x0));
        const colEnd = Math.min(cols - 1, Math.ceil(x0 + screenW));

        // Beleuchtung wie bei den Wänden
        let light = 1.4 - depth * 0.07;
        light = Math.max(0.2, Math.min(1.2, light));
        const fog = Math.min(0.85, Math.max(0, (depth - 7) / 20));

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
            let r = clamp255((c & 255) * light);
            let g = clamp255(((c >> 8) & 255) * light);
            let b = clamp255(((c >> 16) & 255) * light);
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
     * Namensschilder über den Figuren – bewusst in voller Auflösung gezeichnet,
     * damit sie auch auf kleinen Bildschirmen lesbar bleiben. Wände verdecken
     * sie (Z-Buffer-Prüfung an der Spalte der Figur).
     */
    drawNameTags(ctx, view, cam, dirX, dirZ, planeX, planeZ, horizon) {
      const scale = this.canvas.width / this.cols; // Pufferpixel → Canvas-Pixel
      const dpr = this.dpr;
      const invDet = 1 / (planeX * dirZ - dirX * planeZ);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.font = `600 ${Math.round(13 * dpr)}px system-ui, sans-serif`;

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
        if (tz >= this.zbuf[colIndex] + 0.4) continue; // hinter einer Wand

        // Kopfposition: Oberkante der Figur (wie im Billboard-Pass)
        const bottomBuf = horizon + this.rows / (2 * tz);
        const topBuf = bottomBuf - (this.rows * PLAYER_HEIGHT) / tz;

        const screenX = (centerCol * scale) / dpr;
        const screenY = (topBuf * scale) / dpr;

        // Namensschild
        const label = p.name || 'Gegner';
        const textW = ctx.measureText(label).width;
        const boxW = textW + 12 * dpr;
        const boxH = Math.round(17 * dpr);
        const boxX = screenX - boxW / 2;
        const boxY = screenY - boxH - 6 * dpr;

        ctx.globalAlpha = 0.72;
        ctx.fillStyle = 'rgba(0,0,0,0.75)';
        ctx.fillRect(boxX, boxY, boxW, boxH);
        ctx.globalAlpha = 1;

        // Lebensbalken unter dem Namen
        const hpRatio = Math.max(0, Math.min(1, (p.hp || 0) / 100));
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(boxX, boxY + boxH, boxW, Math.max(2, Math.round(3 * dpr)));
        ctx.fillStyle = hpRatio > 0.5 ? '#5bd66a' : hpRatio > 0.22 ? '#e8c14a' : '#e04b3a';
        ctx.fillRect(boxX, boxY + boxH, boxW * hpRatio, Math.max(2, Math.round(3 * dpr)));

        ctx.fillStyle = p.color || '#ffffff';
        ctx.fillText(label, screenX, boxY + boxH - 3 * dpr);
      }
      ctx.globalAlpha = 1;
    }

    /**
     * Waffe in der Hand (First-Person-Viewmodel). Wird direkt mit Canvas-2D
     * gezeichnet: grobe Formen reichen, um die drei Waffen zu unterscheiden.
     */
    drawWeapon(ctx, view) {
      const w = this.cssWidth;
      const h = this.cssHeight;
      const weapon = view.weapon | 0;
      const bob = view.walkPhase || 0;
      const bobX = Math.sin(bob) * 7;
      const bobY = Math.abs(Math.cos(bob)) * 5;
      const recoil = view.recoil || 0;

      const scale = Math.min(w, h) / (view.touchMode ? 470 : 420);
      const baseX = (view.touchMode ? w * 0.56 : w * 0.7) + bobX - recoil * 0.25;
      const baseY = h + bobY + recoil * 1.1 - (view.touchMode ? h * 0.09 : 0);

      ctx.save();
      ctx.translate(baseX, baseY);
      ctx.scale(scale, scale);
      // Weicher Schatten hebt die Waffe vom Hintergrund ab
      ctx.shadowColor = 'rgba(0,0,0,0.6)';
      ctx.shadowBlur = 10 * scale;

      if (weapon === 1) this.drawRifle(ctx);
      else if (weapon === 2) this.drawShotgun(ctx);
      else this.drawPistol(ctx);

      ctx.shadowBlur = 0;
      ctx.restore();

      // Mündungsfeuer
      if (view.flash > 0.01) {
        const mx = baseX + (weapon === 2 ? 4 : 6) * scale;
        const my = baseY - (weapon === 2 ? 118 : weapon === 1 ? 132 : 96) * scale;
        const size = (weapon === 2 ? 66 : weapon === 1 ? 48 : 38) * scale * (0.6 + view.flash * 0.7);
        const grad = ctx.createRadialGradient(mx, my, 0, mx, my, size);
        grad.addColorStop(0, `rgba(255,255,235,${0.95 * view.flash})`);
        grad.addColorStop(0.35, `rgba(255,206,90,${0.8 * view.flash})`);
        grad.addColorStop(0.7, `rgba(255,120,40,${0.35 * view.flash})`);
        grad.addColorStop(1, 'rgba(255,80,0,0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(mx, my, size, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    drawPistol(ctx) {
      // Lauf/Schlitten
      ctx.fillStyle = '#4d5867';
      ctx.fillRect(-16, -104, 32, 30);
      ctx.fillStyle = '#2e3743';
      ctx.fillRect(-16, -104, 32, 8);
      ctx.fillStyle = '#0a0d11';
      ctx.fillRect(-7, -110, 14, 8);
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(-16, -98, 32, 3);

      // Abzugsbügel / Rahmen
      ctx.fillStyle = '#3c4451';
      ctx.beginPath();
      ctx.moveTo(-16, -76);
      ctx.lineTo(16, -76);
      ctx.lineTo(14, -58);
      ctx.lineTo(-14, -58);
      ctx.closePath();
      ctx.fill();

      // Griff nach rechts unten (klassische FPS-Perspektive)
      ctx.fillStyle = '#39414e';
      ctx.beginPath();
      ctx.moveTo(-6, -60);
      ctx.lineTo(22, -60);
      ctx.lineTo(40, 30);
      ctx.lineTo(8, 30);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      for (let i = 0; i < 4; i++) ctx.fillRect(2 + i * 3, -48 + i * 16, 26, 6);
    }

    drawRifle(ctx) {
      ctx.fillStyle = '#38424f';
      ctx.beginPath();
      ctx.moveTo(-26, -6);
      ctx.lineTo(26, -6);
      ctx.lineTo(22, -128);
      ctx.lineTo(-20, -128);
      ctx.closePath();
      ctx.fill();

      // Lauf
      ctx.fillStyle = '#262e38';
      ctx.fillRect(-8, -150, 16, 30);
      ctx.fillStyle = '#0a0d11';
      ctx.fillRect(-5, -156, 10, 8);

      // Korpus-Details
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(-24, -110, 46, 4);
      ctx.fillStyle = 'rgba(90,200,255,0.5)';
      ctx.fillRect(-18, -96, 10, 3);

      // Magazin
      ctx.fillStyle = '#465263';
      ctx.beginPath();
      ctx.moveTo(-14, -30);
      ctx.lineTo(14, -30);
      ctx.lineTo(10, 26);
      ctx.lineTo(-18, 26);
      ctx.closePath();
      ctx.fill();

      // Griff
      ctx.fillStyle = '#333b47';
      ctx.fillRect(16, -28, 16, 50);
    }

    drawShotgun(ctx) {
      // Doppelläufig, breiter Block
      ctx.fillStyle = '#50392a';
      ctx.beginPath();
      ctx.moveTo(-30, -8);
      ctx.lineTo(30, -8);
      ctx.lineTo(24, -92);
      ctx.lineTo(-24, -92);
      ctx.closePath();
      ctx.fill();

      // Läufe
      ctx.fillStyle = '#2b333e';
      ctx.fillRect(-20, -150, 16, 62);
      ctx.fillRect(4, -150, 16, 62);
      ctx.fillStyle = '#0a0d11';
      ctx.fillRect(-17, -152, 10, 6);
      ctx.fillRect(7, -152, 10, 6);

      // Holzkolben-Andeutung
      ctx.fillStyle = '#75502e';
      ctx.fillRect(-24, -40, 48, 16);
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(-22, -38, 44, 3);

      // Vorderschaft
      ctx.fillStyle = '#81603a';
      ctx.beginPath();
      ctx.moveTo(-22, -96);
      ctx.lineTo(22, -96);
      ctx.lineTo(20, -60);
      ctx.lineTo(-20, -60);
      ctx.closePath();
      ctx.fill();
    }
  }

  root.Renderer = Renderer;
})(typeof self !== 'undefined' ? self : this);
