/**
 * tools/build-standalone.js
 * -----------------------------------------------------------------------------
 * Baut aus dem normalen Client eine einzige, komplett eigenständige HTML-Datei
 * (`html/index.html`) – ohne Build-Tools, ohne externe Dateien.
 *
 * Warum? Der Client wird normalerweise vom Spielserver ausgeliefert. Wer die
 * Seite aber auf einer anderen Website hosten will (GitHub Pages, Netlify,
 * Schulhomepage, …), lädt einfach diese eine Datei hoch und trägt im Menü die
 * Adresse des Spielservers ein (eingetragen in shared/config.js oder `?server=…`).
 *
 * Aufruf:
 *   node tools/build-standalone.js      (oder: npm run build:standalone)
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'html');
const OUT_FILE = path.join(OUT_DIR, 'index.html');

// Reihenfolge ist wichtig: erst geteilte Module, dann Client-Module.
const SCRIPTS = [
  'shared/config.js',
  'shared/weapons.js',
  'shared/map.js',
  'shared/movement.js',
  'client/js/textures.js',
  'client/js/audio.js',
  'client/js/input.js',
  'client/js/particles.js',
  'client/js/renderer.js',
  'client/js/hud.js',
  'client/js/net.js',
  'client/js/game.js',
  'client/js/main.js',
];

const CSS_FILES = ['client/css/style.css'];

function read(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) throw new Error(`Datei fehlt: ${relPath}`);
  return fs.readFileSync(abs, 'utf8');
}

/** Script-Inhalt so einbetten, dass `</script>` im Code nicht stört. */
function inlineScript(relPath) {
  const code = read(relPath).replace(/<\/script>/gi, '<\\/script>');
  return `<script>\n/* ===== ${relPath} ===== */\n${code}</script>`;
}

function build() {
  let html = read('client/index.html');

  // 1) CSS einbetten
  let css = '';
  for (const file of CSS_FILES) {
    css += `/* ===== ${file} ===== */\n${read(file)}\n`;
  }
  const cssLink = new RegExp(
    `<link[^>]*href="(?:${CSS_FILES.map((f) => f.replace(/^client\//, '')).join('|')})"[^>]*>`
  );
  if (!cssLink.test(html)) throw new Error('CSS-Verweis im HTML nicht gefunden.');
  html = html.replace(cssLink, `<style>\n${css}</style>`);

  // 2) Scripts einbetten (Reihenfolge aus SCRIPTS)
  for (const file of SCRIPTS) {
    const webPath = file.replace(/^client\//, '');
    const tag = new RegExp(`<script src="${webPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"></script>`);
    if (!tag.test(html)) throw new Error(`Script-Tag für ${webPath} nicht gefunden.`);
    html = html.replace(tag, inlineScript(file));
  }

  // 3) Hinweis-Banner und Titel-Zusatz
  html = html.replace(
    '<!DOCTYPE html>',
    '<!DOCTYPE html>\n<!--\n  Doom Arena – eigenständige Version (eine Datei, keine Abhängigkeiten).\n' +
      '  Automatisch erzeugt von tools/build-standalone.js – nicht direkt bearbeiten!\n' +
      '  Der Spielserver muss separat laufen; seine Adresse wird im Menü eingetragen\n' +
      '  oder per ?server=wss://host:port an die URL gehängt.\n-->'
  );

  // 4) Sicherheitsnetz: es darf kein lokaler Verweis übrig bleiben
  const leftovers = html.match(/(?:src|href)="(?!data:|https?:|#)[^"]*"/g) || [];
  if (leftovers.length > 0) {
    throw new Error(`Externe Verweise übrig geblieben: ${leftovers.join(', ')}`);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, html);

  const kb = (Buffer.byteLength(html) / 1024).toFixed(1);
  console.log(`html/index.html geschrieben (${kb} kB, ${SCRIPTS.length} Skripte eingebettet)`);

  // Kurze Anleitung daneben legen
  fs.writeFileSync(
    path.join(OUT_DIR, 'README.md'),
    [
      '# Doom Arena – eigenständige HTML-Version',
      '',
      'Diese Datei (`index.html`) ist eine **einzelne, in sich geschlossene Seite**:',
      'kein Build, keine externen Dateien, keine Bilder. Sie kann überall hochgeladen',
      'werden, wo statische Dateien erlaubt sind (GitHub Pages, Netlify, Vercel,',
      'eigener Webspace, Schulserver …).',
      '',
      '## Wichtig: der Spielserver läuft separat',
      '',
      '> **Tipp:** Ist in `shared/config.js` ein `DEFAULT_SERVER` eingetragen (der eine',
      '> öffentliche Server, siehe Haupt-README), verbindet sich diese Seite beim Öffnen',
      '> **automatisch** dorthin. Dann muss niemand eine Server-Adresse eingeben.',
      '',
      'Die Seite enthält nur den Client. Für Multiplayer muss irgendwo der',
      'Node.js-Server aus diesem Repository laufen (`npm start`). Danach seine',
      'Adresse im Spiel eintragen:',
      '',
      '1. Seite öffnen und Namen eintragen – ohne eigenen Server verbindet sie sich automatisch',
      '   mit dem in `shared/config.js` eingetragenen Server (**SPIELEN**).',
      '2. Für einen eigenen Server die Adresse an die URL hängen:',
      '   `?server=wss://mein-server.onrender.com` (`https://…` wird automatisch zu `wss://…`,',
      '   `host:port` ergänzt sich selbst).',
      '',
      '**HTTPS-Regel:** Wird diese Seite über HTTPS ausgeliefert (GitHub Pages, Netlify …),',
      'muss der Spielserver ebenfalls TLS sprechen – also `wss://` statt `ws://`.',
      'Ein Server ohne TLS (z. B. `http://1.2.3.4:3000`) wird von Browsern als',
      '„Mixed Content" blockiert.',
      '',
      '## Nur allein spielen?',
      '',
      'Auch ohne Server lässt sich die Karte nicht betreten – der Client bezieht',
      'Positionen und Treffer immer vom Server. Für einen lokalen Test:',
      'im Projektordner `npm start` ausführen und die Seite mit `?server=ws://localhost:3000` öffnen.',
      '',
      '---',
      '',
      'Diese Datei wird von `tools/build-standalone.js` erzeugt:',
      'Änderungen an `index.html` hier gehen beim nächsten Build verloren.',
      'Quellcode anpassen → `npm run build:standalone` → neue Datei hochladen.',
      '',
    ].join('\n')
  );
}

try {
  build();
} catch (err) {
  console.error('Build fehlgeschlagen:', err.message);
  process.exit(1);
}
