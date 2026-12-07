/**
 * client/js/textures.js
 * -----------------------------------------------------------------------------
 * Alle Texturen und Figuren werden zur Laufzeit mit Canvas gezeichnet. Dadurch
 * braucht das Projekt keine externen Bilddateien (und keine Lizenzfragen für
 * Assets) und lädt sofort.
 *
 * Ergebnis ist jeweils ein Uint32Array im Speicherformat der ImageData eines
 * Little-Endian-Rechners: 0xAABBGGRR.
 *
 * Wandtexturen sind 128 px groß (nah genug für Details), Boden und Decke 64 px
 * (sie werden pro Pixel abgetastet, da zählt jeder Zugriff).
 */
(function (root) {
  'use strict';

  const TEXTURE_SIZE = 128; // Wand
  const FLOOR_SIZE = 64; // Boden / Decke

  /** Packt RGBA in eine 32-Bit-Zahl im ImageData-Format (little endian). */
  function pack(r, g, b, a = 255) {
    return (r & 255) | ((g & 255) << 8) | ((b & 255) << 16) | ((a & 255) << 24);
  }

  /** Deterministischer Zufall, damit Texturen bei jedem Laden identisch sind. */
  function makeRandom(seed) {
    let s = seed >>> 0;
    return function random() {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  /** Zeichnet eine Textur mit 2D-Canvas-API und liest sie als Pixelarray aus. */
  function bake(drawFn, size = TEXTURE_SIZE) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    drawFn(ctx, size);
    const data = ctx.getImageData(0, 0, size, size).data;
    return { size, pixels: new Uint32Array(data.buffer.slice(0)) };
  }

  function noiseOverlay(ctx, size, amount, seed, density = 0.12, alpha = 0.1) {
    const random = makeRandom(seed);
    for (let i = 0; i < size * size * density; i++) {
      const x = Math.floor(random() * size);
      const y = Math.floor(random() * size);
      const v = Math.floor(random() * amount);
      ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  /** Flecken/Verwitterung für realistischere Oberflächen. */
  function stains(ctx, size, count, seed, color, maxR) {
    const random = makeRandom(seed);
    for (let i = 0; i < count; i++) {
      const x = random() * size;
      const y = random() * size;
      const r = maxR * (0.3 + random() * 0.7);
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ===========================================================================
  // Wandtexturen
  // ===========================================================================

  /** Steinmauer: grobe Blöcke mit Mörtelfugen, Meißelspuren und Ausbrüchen. */
  function stoneWall(ctx, size) {
    const blockH = size / 4;
    const blockW = size / 2;
    ctx.fillStyle = '#5f5f5f';
    ctx.fillRect(0, 0, size, size);

    const random = makeRandom(11);
    for (let row = 0; row < size / blockH; row++) {
      const offset = row % 2 === 0 ? 0 : -blockW / 2;
      for (let bx = offset; bx < size; bx += blockW) {
        const shade = 88 + Math.floor(random() * 46);
        const grad = ctx.createLinearGradient(bx, row * blockH, bx, (row + 1) * blockH);
        grad.addColorStop(0, `rgb(${shade + 14},${shade + 14},${shade + 8})`);
        grad.addColorStop(1, `rgb(${shade - 12},${shade - 12},${shade - 16})`);
        ctx.fillStyle = grad;
        ctx.fillRect(bx + 2, row * blockH + 2, blockW - 4, blockH - 4);
        // Kante unten etwas abdunkeln → plastischer Eindruck
        ctx.fillStyle = 'rgba(0,0,0,0.18)';
        ctx.fillRect(bx + 2, row * blockH + blockH - 5, blockW - 4, 3);
        // Ausbruch
        if (random() > 0.6) {
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          const px = bx + 4 + random() * (blockW - 14);
          const py = row * blockH + 4 + random() * (blockH - 12);
          ctx.fillRect(px, py, 4 + random() * 6, 3 + random() * 4);
        }
      }
    }

    ctx.strokeStyle = 'rgba(26,26,28,0.6)';
    ctx.lineWidth = 2;
    for (let y = 0; y <= size; y += blockH) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(size, y + 0.5);
      ctx.stroke();
    }
    stains(ctx, size, 8, 41, 'rgba(30,34,26,0.20)', size / 6);
    noiseOverlay(ctx, size, 70, 3, 0.1, 0.09);
  }

  /** Metallwand: Paneele, Nieten, Reflexe, Kratzer. */
  function metalWall(ctx, size) {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#6c7f92');
    grad.addColorStop(0.45, '#4f5d6c');
    grad.addColorStop(1, '#333e4a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const panelH = size / 4;
    ctx.strokeStyle = 'rgba(14,18,24,0.75)';
    ctx.lineWidth = 3;
    for (let y = panelH; y < size; y += panelH) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(size, y + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(210,228,255,0.16)';
    ctx.lineWidth = 2;
    for (let y = panelH + 3; y < size; y += panelH) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(size, y + 0.5);
      ctx.stroke();
    }

    // Nieten an den Panelecken
    for (let y = 10; y < size; y += panelH) {
      for (let x = 10; x < size; x += size / 3) {
        ctx.fillStyle = 'rgba(206,222,240,0.65)';
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(8,12,16,0.65)';
        ctx.beginPath();
        ctx.arc(x + 1.2, y + 1.6, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Kratzer
    const random = makeRandom(77);
    ctx.strokeStyle = 'rgba(220,235,255,0.10)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 10; i++) {
      const x = random() * size;
      const y = random() * size;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + random() * 18 - 9, y + random() * 10 - 5);
      ctx.stroke();
    }
    noiseOverlay(ctx, size, 45, 7, 0.06, 0.07);
  }

  /** Tech-Wand: dunkles Feld mit leuchtenden Cyan-Streifen und LEDs. */
  function techWall(ctx, size) {
    ctx.fillStyle = '#33404f';
    ctx.fillRect(0, 0, size, size);

    // Horizontale Rippen
    for (let y = 0; y < size; y += size / 8) {
      ctx.fillStyle = 'rgba(16,23,32,0.5)';
      ctx.fillRect(0, y, size, size / 16);
      ctx.fillStyle = 'rgba(150,190,230,0.06)';
      ctx.fillRect(0, y + size / 16, size, 1);
    }

    // Leuchtstreifen in der Mitte (Emissionsfläche)
    ctx.fillStyle = 'rgba(60,235,225,0.20)';
    ctx.fillRect(0, size * 0.42, size, size * 0.16);
    ctx.fillStyle = 'rgba(90,255,238,0.85)';
    ctx.fillRect(0, size * 0.47, size, size * 0.045);
    ctx.fillStyle = 'rgba(220,255,252,0.55)';
    ctx.fillRect(0, size * 0.478, size, size * 0.012);

    // Schaltflächen / LEDs
    const random = makeRandom(23);
    for (let i = 0; i < 14; i++) {
      const x = Math.floor(random() * (size - 6));
      const y = Math.floor(random() * (size - 6));
      ctx.fillStyle = random() > 0.5 ? 'rgba(255,150,120,0.6)' : 'rgba(140,255,190,0.45)';
      ctx.fillRect(x, y, 3, 2);
    }
    // Kabelkanäle
    ctx.strokeStyle = 'rgba(12,18,26,0.55)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(size * 0.18, 0);
    ctx.lineTo(size * 0.18, size);
    ctx.moveTo(size * 0.82, 0);
    ctx.lineTo(size * 0.82, size);
    ctx.stroke();
    noiseOverlay(ctx, size, 28, 13, 0.05, 0.06);
  }

  /** Ziegelwand für die Vorratsräume. */
  function brickWall(ctx, size) {
    const brickH = size / 8;
    const brickW = size / 4;
    ctx.fillStyle = '#3b231d';
    ctx.fillRect(0, 0, size, size);

    const random = makeRandom(31);
    for (let row = 0; row < size / brickH; row++) {
      const offset = row % 2 === 0 ? 0 : -brickW / 2;
      for (let bx = offset; bx < size; bx += brickW) {
        const r = 132 + Math.floor(random() * 44);
        const g = 64 + Math.floor(random() * 24);
        const b = 52 + Math.floor(random() * 20);
        const grad = ctx.createLinearGradient(bx, row * brickH, bx, (row + 1) * brickH);
        grad.addColorStop(0, `rgb(${r + 12},${g + 8},${b + 6})`);
        grad.addColorStop(1, `rgb(${r - 16},${g - 10},${b - 8})`);
        ctx.fillStyle = grad;
        ctx.fillRect(bx + 2, row * brickH + 2, brickW - 4, brickH - 4);
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(bx + 2, row * brickH + 2, brickW - 4, 2);
      }
    }
    stains(ctx, size, 6, 91, 'rgba(20,10,8,0.25)', size / 8);
    noiseOverlay(ctx, size, 55, 17, 0.08, 0.07);
  }

  /** Alle Wandtypen in der Reihenfolge, in der die Karte sie verwendet. */
  function buildWalls() {
    return {
      1: bake(stoneWall),
      2: bake(metalWall),
      3: bake(techWall),
      4: bake(brickWall),
    };
  }

  // ===========================================================================
  // Boden und Decke
  // ===========================================================================

  /** Boden: Betonplatten mit Fugen, Rissen und Ölflecken. */
  function floorTexture(ctx, size) {
    const half = size / 2;
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#5d5448');
    grad.addColorStop(0.5, '#544b41');
    grad.addColorStop(1, '#4a423a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const random = makeRandom(5);
    // Vier Platten pro Kachel
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        const shade = random() * 0.12 - 0.06;
        ctx.fillStyle = `rgba(255,255,255,${0.04 + shade})`;
        ctx.fillRect(tx * half + 2, ty * half + 2, half - 4, half - 4);
      }
    }

    // Fugen
    ctx.strokeStyle = 'rgba(18,16,14,0.75)';
    ctx.lineWidth = 3;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
    ctx.beginPath();
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.stroke();

    // Fugen-Highlight
    ctx.strokeStyle = 'rgba(210,200,180,0.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(half + 2, 0);
    ctx.lineTo(half + 2, size);
    ctx.moveTo(0, half + 2);
    ctx.lineTo(size, half + 2);
    ctx.stroke();

    // Risse und Flecken
    ctx.strokeStyle = 'rgba(22,20,18,0.5)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      let x = random() * size;
      let y = random() * size;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < 4; s++) {
        x += random() * 10 - 5;
        y += random() * 10 - 5;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    stains(ctx, size, 5, 23, 'rgba(20,16,12,0.35)', size / 5);
    noiseOverlay(ctx, size, 60, 61, 0.35, 0.06);
  }

  /** Decke: dunkle Paneele mit Lüftungsschlitzen. */
  function ceilingTexture(ctx, size) {
    ctx.fillStyle = '#2b3340';
    ctx.fillRect(0, 0, size, size);

    const half = size / 2;
    const random = makeRandom(9);
    for (let ty = 0; ty < 2; ty++) {
      for (let tx = 0; tx < 2; tx++) {
        const shade = 40 + Math.floor(random() * 14);
        ctx.fillStyle = `rgb(${shade},${shade + 6},${shade + 14})`;
        ctx.fillRect(tx * half + 2, ty * half + 2, half - 4, half - 4);
        // Lüftungsschlitze pro Paneel
        ctx.fillStyle = 'rgba(12,16,22,0.55)';
        for (let i = 0; i < 3; i++) {
          ctx.fillRect(tx * half + 8, ty * half + 10 + i * 6, half - 16, 2);
        }
      }
    }

    // Rahmen
    ctx.strokeStyle = 'rgba(10,14,20,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
    ctx.beginPath();
    ctx.moveTo(half, 0);
    ctx.lineTo(half, size);
    ctx.moveTo(0, half);
    ctx.lineTo(size, half);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(160,190,220,0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(2.5, 2.5, size - 5, size - 5);
    noiseOverlay(ctx, size, 30, 71, 0.2, 0.05);
  }

  function buildFloor() {
    return bake(floorTexture, FLOOR_SIZE);
  }
  function buildCeiling() {
    return bake(ceilingTexture, FLOOR_SIZE);
  }

  // ===========================================================================
  // Sprites: Spielerfiguren (mit Lauf-Animation) und Munitionskisten
  // ===========================================================================

  const PLAYER_SPRITE_W = 96;
  const PLAYER_SPRITE_H = 128;

  /**
   * Zeichnet eine Spielfigur in Spielerfarbe.
   * @param {string} color Spielerfarbe
   * @param {number} frame 0 = stehen, 1/2 = Laufphasen
   * @param {number} weapon 0 Pistole, 1 Gewehr, 2 Schrotflinte
   */
  function bakePlayerSprite(color, frame = 0, weapon = 1) {
    const W = PLAYER_SPRITE_W;
    const H = PLAYER_SPRITE_H;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // Lauf-Animation: Beine und Schultern gegenläufig
    const swing = frame === 0 ? 0 : frame === 1 ? 5 : -5;
    const bob = frame === 0 ? 0 : frame === 1 ? -2 : 0;

    const outline = 'rgba(6,8,12,0.92)';
    ctx.lineJoin = 'round';
    const shape = (path, fill, lw = 3) => {
      ctx.beginPath();
      path();
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = outline;
      ctx.stroke();
    };

    // --- Beine (mit Knieschützern) ----------------------------------------
    shape(() => ctx.rect(33 + swing, 84, 12, 32), '#2f3644');
    shape(() => ctx.rect(51 - swing, 84, 12, 32), '#272d39');
    ctx.fillStyle = '#3c4657';
    ctx.fillRect(32 + swing, 88, 14, 6);
    ctx.fillRect(50 - swing, 88, 14, 6);
    // Stiefel
    ctx.fillStyle = '#12161d';
    ctx.fillRect(30 + swing, 112, 17, 10);
    ctx.fillRect(49 - swing, 112, 17, 10);

    // --- Rumpf -------------------------------------------------------------
    const armor = ctx.createLinearGradient(0, 34, 0, 86);
    armor.addColorStop(0, shade(color, 1.2));
    armor.addColorStop(0.55, color);
    armor.addColorStop(1, shade(color, 0.52));

    shape(() => {
      ctx.moveTo(31, 40 + bob);
      ctx.lineTo(65, 40 + bob);
      ctx.lineTo(61, 86);
      ctx.lineTo(35, 86);
      ctx.closePath();
    }, armor);

    // Brustplatte, Gurt, Taschen
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(40, 46 + bob, 16, 3);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(37, 58 + bob, 22, 4);
    ctx.fillRect(46, 41 + bob, 4, 40);
    ctx.fillStyle = '#1c222b';
    ctx.fillRect(36, 70, 10, 9);
    ctx.fillRect(50, 70, 10, 9);

    // Schulterpolster
    shape(() => ctx.ellipse(29, 46 + bob, 10, 9, 0, 0, Math.PI * 2), shade(color, 0.78), 2);
    shape(() => ctx.ellipse(67, 46 + bob, 10, 9, 0, 0, Math.PI * 2), shade(color, 0.78), 2);

    // --- Arme und Waffe (zur Kamera gerichtet) -----------------------------
    const armY = 60 + bob;
    ctx.strokeStyle = '#2b323d';
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(31, 48 + bob);
    ctx.lineTo(43, armY);
    ctx.moveTo(65, 48 + bob);
    ctx.lineTo(53, armY);
    ctx.stroke();

    // Waffe: von vorn gesehen ein kurzer Lauf mit Mündung
    const gunW = weapon === 2 ? 20 : weapon === 1 ? 14 : 10;
    const gunH = weapon === 2 ? 12 : weapon === 1 ? 20 : 14;
    ctx.fillStyle = '#3a4351';
    ctx.fillRect(48 - gunW / 2, armY - 2, gunW, gunH);
    ctx.fillStyle = '#161b22';
    ctx.fillRect(48 - gunW / 2 + 2, armY + 2, gunW - 4, 4);
    if (weapon === 1) {
      ctx.fillStyle = '#252c36';
      ctx.fillRect(45, armY + gunH - 4, 6, 10); // Magazin
    }

    // Hände
    ctx.fillStyle = '#39414f';
    ctx.beginPath();
    ctx.ellipse(44, armY + 2, 6, 5, 0, 0, Math.PI * 2);
    ctx.ellipse(52, armY + 2, 6, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    // --- Kopf / Helm -------------------------------------------------------
    const helmet = ctx.createRadialGradient(45, 16, 3, 48, 24, 16);
    helmet.addColorStop(0, shade(color, 1.35));
    helmet.addColorStop(1, shade(color, 0.6));
    shape(() => ctx.arc(48, 24 + bob, 12, 0, Math.PI * 2), helmet, 3);

    // Visier
    ctx.fillStyle = 'rgba(140,250,255,0.92)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(41, 22 + bob, 15, 7, 3);
    else ctx.rect(41, 22 + bob, 15, 7);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(42, 23 + bob, 5, 2);

    // Helmkante + Lampe
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(48, 24 + bob, 12, Math.PI * 1.1, Math.PI * 1.9);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,240,180,0.95)';
    ctx.beginPath();
    ctx.arc(48, 11 + bob, 2.6, 0, Math.PI * 2);
    ctx.fill();

    const data = ctx.getImageData(0, 0, W, H).data;
    return { width: W, height: H, pixels: new Uint32Array(data.buffer.slice(0)) };
  }

  /** Munitionskisten: oliv für Sturmgewehr, rot für Schrotflinte. */
  function bakeCrateSprite(type) {
    const w = 56;
    const h = 44;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const main = type === 'shotgun' ? '#9e3320' : '#8e7f26';
    const dark = type === 'shotgun' ? '#521711' : '#4e4614';
    const light = type === 'shotgun' ? '#c4513a' : '#b3a238';

    // Kiste
    const grad = ctx.createLinearGradient(0, 8, 0, h);
    grad.addColorStop(0, light);
    grad.addColorStop(1, main);
    ctx.fillStyle = grad;
    ctx.fillRect(3, 10, w - 6, h - 13);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeRect(3, 10, w - 6, h - 13);

    // Deckel
    ctx.fillStyle = dark;
    ctx.fillRect(0, 4, w, 10);
    ctx.strokeRect(0, 4, w, 10);

    // Streben und Beschläge
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fillRect(9, 20, 4, h - 26);
    ctx.fillRect(w - 13, 20, 4, h - 26);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(3, h - 12, w - 6, 4);

    // Symbol
    ctx.fillStyle = '#f7ecc0';
    ctx.font = 'bold 16px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(type === 'shotgun' ? 'SG' : 'AR', w / 2, h - 5);

    const data = ctx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, pixels: new Uint32Array(data.buffer.slice(0)) };
  }

  /**
   * Loot-Sprite für Drops: Medkit (weißer Kasten mit rotem Kreuz) oder
   * Munitionsbox. Wird vom Renderer als Billboard über dem Boden gezeichnet.
   */
  function bakeLootSprite(kind) {
    const isMed = kind === 'medkit';
    const w = isMed ? 44 : 40;
    const h = isMed ? 36 : 30;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    if (isMed) {
      // Koffer
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#f4f6f8');
      grad.addColorStop(0.55, '#d7dde3');
      grad.addColorStop(1, '#a9b3bd');
      ctx.fillStyle = grad;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(3, 6, w - 6, h - 8, 4);
      else ctx.rect(3, 6, w - 6, h - 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(12,16,20,0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Griff
      ctx.strokeStyle = '#2b333d';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(w / 2 - 7, 6);
      ctx.lineTo(w / 2 - 7, 2);
      ctx.lineTo(w / 2 + 7, 2);
      ctx.lineTo(w / 2 + 7, 6);
      ctx.stroke();

      // rotes Kreuz
      ctx.fillStyle = '#e23a3a';
      ctx.fillRect(w / 2 - 4, 12, 8, 16);
      ctx.fillRect(w / 2 - 11, 17, 22, 6);

      // Glanzkante
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(4, 8, w - 8, 2);
    } else {
      const main = kind === 'shotgun' ? '#b8412c' : '#8c7d28';
      const dark = kind === 'shotgun' ? '#5e1c11' : '#4a4110';
      const light = kind === 'shotgun' ? '#d9634a' : '#b6a63a';

      const grad = ctx.createLinearGradient(0, 4, 0, h);
      grad.addColorStop(0, light);
      grad.addColorStop(1, main);
      ctx.fillStyle = grad;
      ctx.fillRect(3, 6, w - 6, h - 8);
      ctx.strokeStyle = 'rgba(10,13,18,0.85)';
      ctx.lineWidth = 2.5;
      ctx.strokeRect(3, 6, w - 6, h - 8);

      // Deckel + Patronen
      ctx.fillStyle = dark;
      ctx.fillRect(3, 6, w - 6, 5);
      ctx.fillStyle = '#e8d48a';
      for (let i = 0; i < 4; i++) {
        ctx.fillRect(7 + i * 7, 14, 4, 8);
      }
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(4, h - 7, w - 8, 3);
    }

    const data = ctx.getImageData(0, 0, w, h).data;
    return { width: w, height: h, pixels: new Uint32Array(data.buffer.slice(0)) };
  }

  /** Farbe abdunkeln/aufhellen (Faktor 0..1.5). */
  function shade(color, factor) {
    let r;
    let g;
    let b;
    if (color.startsWith('#')) {
      r = parseInt(color.slice(1, 3), 16);
      g = parseInt(color.slice(3, 5), 16);
      b = parseInt(color.slice(5, 7), 16);
    } else {
      const m = color.match(/(\d+)\D+(\d+)\D+(\d+)/);
      if (!m) return color;
      r = Number(m[1]);
      g = Number(m[2]);
      b = Number(m[3]);
    }
    const clamp = (v) => Math.max(0, Math.min(255, Math.round(v * factor)));
    return `rgb(${clamp(r)},${clamp(g)},${clamp(b)})`;
  }

  root.Textures = {
    buildWalls,
    buildFloor,
    buildCeiling,
    bakePlayerSprite,
    bakeCrateSprite,
    bakeLootSprite,
    pack,
    TEXTURE_SIZE,
    FLOOR_SIZE,
  };
})(typeof self !== 'undefined' ? self : this);
