/**
 * client/js/textures.js
 * -----------------------------------------------------------------------------
 * Alle Texturen und Figuren werden zur Laufzeit mit Canvas gezeichnet. Dadurch
 * braucht das Projekt keine externen Bilddateien (und keine Lizenzfragen für
 * Assets) und lädt sofort.
 *
 * Ergebnis ist jeweils ein Uint32Array im Speicherformat der ImageData eines
 * Little-Endian-Rechners: 0xAABBGGRR.
 */
(function (root) {
  'use strict';

  // 128 px pro Wandzelle: nah genug für scharfe Details, klein genug für Tempo.
  const TEXTURE_SIZE = 128;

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
  function bake(drawFn) {
    const canvas = document.createElement('canvas');
    canvas.width = TEXTURE_SIZE;
    canvas.height = TEXTURE_SIZE;
    const ctx = canvas.getContext('2d');
    drawFn(ctx, TEXTURE_SIZE);
    const data = ctx.getImageData(0, 0, TEXTURE_SIZE, TEXTURE_SIZE).data;
    return { size: TEXTURE_SIZE, pixels: new Uint32Array(data.buffer.slice(0)) };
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

  /** Steinmauer: grobe Blöcke mit Mörtelfugen und Meißelspuren. */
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
        ctx.fillStyle = `rgb(${shade},${shade},${shade - 5})`;
        ctx.fillRect(bx + 2, row * blockH + 2, blockW - 4, blockH - 4);
        // Kante unten etwas abdunkeln → plastischer Eindruck
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        ctx.fillRect(bx + 2, row * blockH + blockH - 5, blockW - 4, 3);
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
    noiseOverlay(ctx, size, 70, 3, 0.1, 0.09);
  }

  /** Metallwand: Paneele, Nieten, leichte Reflexe. */
  function metalWall(ctx, size) {
    const grad = ctx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, '#66788a');
    grad.addColorStop(0.45, '#4b5967');
    grad.addColorStop(1, '#333d49');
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
    ctx.strokeStyle = 'rgba(200,220,255,0.13)';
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
        ctx.fillStyle = 'rgba(196,212,232,0.6)';
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(8,12,16,0.65)';
        ctx.beginPath();
        ctx.arc(x + 1.2, y + 1.6, 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    noiseOverlay(ctx, size, 45, 7, 0.06, 0.07);
  }

  /** Tech-Wand: dunkles Feld mit leuchtenden Cyan-Streifen. */
  function techWall(ctx, size) {
    ctx.fillStyle = '#3a4859';
    ctx.fillRect(0, 0, size, size);

    // Horizontale Rippen
    for (let y = 0; y < size; y += size / 8) {
      ctx.fillStyle = 'rgba(20,28,38,0.3)';
      ctx.fillRect(0, y, size, size / 16);
    }

    // Leuchtstreifen in der Mitte
    ctx.fillStyle = 'rgba(70,250,228,0.2)';
    ctx.fillRect(0, size * 0.44, size, size * 0.1);
    ctx.fillStyle = 'rgba(90,255,235,0.9)';
    ctx.fillRect(0, size * 0.47, size, size * 0.04);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillRect(0, size * 0.475, size, size * 0.01);

    // Schaltflächen / LEDs
    const random = makeRandom(23);
    for (let i = 0; i < 10; i++) {
      const x = Math.floor(random() * (size - 6));
      const y = Math.floor(random() * (size - 6));
      ctx.fillStyle = random() > 0.5 ? 'rgba(255,150,120,0.5)' : 'rgba(140,255,190,0.4)';
      ctx.fillRect(x, y, 3, 2);
    }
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
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(bx + 2, row * brickH + 2, brickW - 4, brickH - 4);
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(bx + 2, row * brickH + 2, brickW - 4, 2);
      }
    }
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

  // ---------------------------------------------------------------------------
  // Sprites: Spielerfiguren, Munitionskisten
  // ---------------------------------------------------------------------------

  const PLAYER_SPRITE_W = 48;
  const PLAYER_SPRITE_H = 64;

  /**
   * Zeichnet eine Spielfigur in Spielerfarbe: Helm, Visier, Rüstung, Arme mit
   * Waffe, Beine. Wird pro Farbe einmal gebacken und dann gecacht.
   */
  function bakePlayerSprite(color) {
    const canvas = document.createElement('canvas');
    canvas.width = PLAYER_SPRITE_W;
    canvas.height = PLAYER_SPRITE_H;
    const ctx = canvas.getContext('2d');

    // Dunkle Kontur um die Figur, damit sie sich vom Hintergrund abhebt.
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(8,10,14,0.85)';

    // Beine
    ctx.fillStyle = '#2c3340';
    ctx.fillRect(15, 42, 7, 20);
    ctx.fillRect(26, 42, 7, 20);
    ctx.strokeRect(15, 42, 7, 20);
    ctx.strokeRect(26, 42, 7, 20);

    // Stiefel
    ctx.fillStyle = '#151a22';
    ctx.fillRect(14, 58, 9, 6);
    ctx.fillRect(25, 58, 9, 6);

    // Rumpf / Rüstung
    const armor = ctx.createLinearGradient(0, 20, 0, 44);
    armor.addColorStop(0, color);
    armor.addColorStop(1, shade(color, 0.55));
    ctx.fillStyle = armor;
    ctx.beginPath();
    ctx.moveTo(13, 22);
    ctx.lineTo(35, 22);
    ctx.lineTo(32, 44);
    ctx.lineTo(16, 44);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Schulterpolster
    ctx.fillStyle = shade(color, 0.75);
    ctx.beginPath();
    ctx.ellipse(12, 26, 6, 5, 0, 0, Math.PI * 2);
    ctx.ellipse(36, 26, 6, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Arme + Waffe in Blickrichtung (nach vorn gestreckt)
    ctx.fillStyle = '#3a4352';
    ctx.fillRect(30, 30, 12, 5);
    ctx.strokeRect(30, 30, 12, 5);
    ctx.fillStyle = '#20262f';
    ctx.fillRect(39, 31, 8, 3);

    // Kopf / Helm
    ctx.fillStyle = shade(color, 0.9);
    ctx.beginPath();
    ctx.arc(24, 14, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Visier
    ctx.fillStyle = 'rgba(20,240,255,0.85)';
    ctx.fillRect(19, 12, 11, 4);

    // Kleine Lampe am Helm
    ctx.fillStyle = 'rgba(255,240,180,0.9)';
    ctx.beginPath();
    ctx.arc(24, 6, 2, 0, Math.PI * 2);
    ctx.fill();

    const data = ctx.getImageData(0, 0, PLAYER_SPRITE_W, PLAYER_SPRITE_H).data;
    return {
      width: PLAYER_SPRITE_W,
      height: PLAYER_SPRITE_H,
      pixels: new Uint32Array(data.buffer.slice(0)),
    };
  }

  /** Munitionskisten: oliv für Sturmgewehr, rot für Schrotflinte. */
  function bakeCrateSprite(type) {
    const w = 40;
    const h = 32;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    const main = type === 'shotgun' ? '#a5321f' : '#9a8a2a';
    const dark = type === 'shotgun' ? '#5c1a10' : '#5c5216';

    ctx.fillStyle = main;
    ctx.fillRect(2, 8, w - 4, h - 10);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.strokeRect(2, 8, w - 4, h - 10);

    // Deckel
    ctx.fillStyle = dark;
    ctx.fillRect(0, 4, w, 8);
    ctx.strokeRect(0, 4, w, 8);

    // Griffe / Streben
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(6, 14, 3, h - 18);
    ctx.fillRect(w - 9, 14, 3, h - 18);

    // Munitionssymbol
    ctx.fillStyle = '#f5e8b0';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(type === 'shotgun' ? 'SG' : 'AR', w / 2, h - 6);

    const data = ctx.getImageData(0, 0, w, h).data;
    return {
      width: w,
      height: h,
      pixels: new Uint32Array(data.buffer.slice(0)),
    };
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
    bakePlayerSprite,
    bakeCrateSprite,
    pack,
    TEXTURE_SIZE,
  };
})(typeof self !== 'undefined' ? self : this);
