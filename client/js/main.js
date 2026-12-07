/**
 * client/js/main.js
 * -----------------------------------------------------------------------------
 * Startpunkt im Browser: verbindet Renderer, HUD, Audio, Eingabe, Netzwerk und
 * Spielkern, steuert Menü, Verbindungsaufbau und Fehleranzeigen.
 */
(function () {
  'use strict';

  const ARENA = window.ARENA;
  const CONFIG = ARENA.CONFIG;
  const Net = window.Net;

  const canvas = document.getElementById('scene');
  const nameInput = document.getElementById('playerName');
  const joinBtn = document.getElementById('joinBtn');

  // ---------------------------------------------------------------------------
  // Grundkomponenten
  // ---------------------------------------------------------------------------

  const renderer = new window.Renderer(canvas);
  const audio = new window.AudioFx();

  const hud = new window.Hud({
    audio,
    onTouchToggle: () => toggleTouchMode(),
  });

  const input = new window.Input(canvas, {
    onWeapon: (index) => game.switchWeapon(index),
    onReload: () => game.reload(),
    onTouchModeChange: (useTouch) => {
      hud.setTouchVisible(useTouch);
      renderer.setQuality(useTouch ? 0.72 : 1);
    },
    onFirstInput: () => audio.unlock(),
  });

  const net = new Net({
    onOpen: () => {
      hud.setMenuStatus('Verbunden – Spiel wird vorbereitet …');
    },
    onMessage: handleServerMessage,
    onClose: handleClose,
    onError: (title, text) => {
      game.stop();
      hud.showError(title, text, { retry: true, back: true });
    },
    onStatusChange: (text) => hud.setStatus(text),
    onPing: (ms) => hud.setPing(ms),
  });

  const game = new window.ClientGame({ canvas, renderer, hud, audio, input, net, onDeath: handleDeath });

  /**
   * Wird die Seite gerade lokal geöffnet (Entwicklung, LAN-Test)? Dann bleibt
   * der Client beim eigenen Server, auch wenn ein öffentlicher eingetragen ist.
   */
  function isLocalPage() {
    return /^(localhost|127.0.0.1|::1|[::1])$/i.test(window.location.hostname);
  }

  /** Startet eine Verbindung mit dem eingegebenen Namen. */
  let pendingName = '';
  /** true, wenn wir nach einem Tod über "WIEDER EINSTEIGEN" zurückkommen. */
  let rejoinPending = false;

  function connect() {
    const name = (nameInput.value || '').trim().slice(0, CONFIG.PLAYER.maxNameLength);
    pendingName = name || 'Spieler';

    // Nach einem Tod: gleicher Name und Verbindung noch offen → derselbe
    // Spieler steigt wieder ein, Punkte bleiben erhalten.
    const sameName = game.self && game.self.name === pendingName;
    if (rejoinPending && net.connected && sameName) {
      hud.hideError();
      hud.setMenuStatus('Steige wieder ein …');
      joinBtn.disabled = true;
      net.send({ t: 'respawn' });
      return;
    }

    // Server wird automatisch bestimmt: ?server=… (Sonderfall) > zentraler
    // Server aus config.js > derselbe Host, von dem die Seite geladen wurde.
    const query = new URLSearchParams(window.location.search).get('server');
    const url = Net.resolveUrl(query || (isLocalPage() ? '' : Net.centralUrl()) || '');

    try {
      localStorage.setItem('doom-arena-name', pendingName);
    } catch {
      /* localStorage kann blockiert sein – kein Problem */
    }

    const isCrossOrigin = url !== Net.defaultUrl();
    hud.setMenuStatus(`Verbinde mit ${url} …`);
    hud.hideError();
    joinBtn.disabled = true;
    net.connect(url, { name: pendingName });
    if (isCrossOrigin) {
      // Hilfreicher Hinweis, wenn die Seite woanders liegt als der Server.
      console.info('[doom-arena] Verbinde mit externem Server:', url);
    }
  }

  /**
   * Eigener Tod: Spielansicht aus, zurück zur Namenseingabe. Der Server behält
   * den Spieler samt Punkten, bis wir "respawn" schicken.
   */
  function handleDeath(killerName) {
    rejoinPending = true;
    hud.showMenu();
    hud.setMenuStatus(
      killerName
        ? `${killerName} hat dich erledigt – Namen wählen und wieder einsteigen`
        : 'Du bist ausgeschaltet – Namen wählen und wieder einsteigen'
    );
    joinBtn.textContent = 'WIEDER EINSTEIGEN';
    joinBtn.disabled = false;
  }

  /** Nachrichten, die den Verbindungsaufbau betreffen, hier abfangen. */
  function handleServerMessage(msg) {
    if (msg.t === 'respawned') {
      rejoinPending = false;
      joinBtn.disabled = false;
      joinBtn.textContent = 'SPIELEN';
      hud.hideError();
      hud.hideStatus();
      hud.setMenuStatus('');
      hud.showGame();
      game.resume();
      game.onMessage(msg);
      return;
    }

    if (msg.t === 'welcome') {
      joinBtn.disabled = false;
      hud.hideError();
      hud.hideStatus();
      hud.setMenuStatus('');
      hud.showGame();
      joinBtn.textContent = 'SPIELEN';
      rejoinPending = false;
      game.start(msg.id, msg.name, msg.color);
      hud.setPing(null);
      return;
    }

    if (msg.t === 'error') {
      joinBtn.disabled = false;
      net.disconnect();
      game.stop();
      const title = msg.code === 'server_full' ? 'Server ist voll' : 'Verbindung abgelehnt';
      hud.showError(title, msg.message || 'Unbekannter Fehler.', {
        retry: msg.code !== 'version',
        back: true,
      });
      return;
    }

    if (game.running) game.onMessage(msg);
  }

  function handleClose(event, wasConnected) {
    joinBtn.disabled = false;
    if (!wasConnected) {
      // Verbindungsaufbau ist fehlgeschlagen und der Reconnect-Mechanismus
      // hat aufgegeben (siehe Net.onError).
      return;
    }
    if (event && event.code >= 4000) return; // Server hat uns abgelehnt
    if (game.running) {
      hud.setStatus('Verbindung zum Server verloren …');
    }
  }

  // ---------------------------------------------------------------------------
  // Menü & Buttons
  // ---------------------------------------------------------------------------

  joinBtn.addEventListener('click', connect);

  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      connect();
    }
  });

  document.getElementById('retryBtn').addEventListener('click', () => {
    hud.hideError();
    connect();
  });

  document.getElementById('backToMenuBtn').addEventListener('click', () => {
    hud.hideError();
    net.disconnect();
    game.stop();
    hud.showMenu();
    rejoinPending = false;
    joinBtn.textContent = 'SPIELEN';
    joinBtn.disabled = false;
    hud.setMenuStatus('');
  });

  function toggleTouchMode() {
    const touch = input.toggleTouchMode();
    hud.setTouchVisible(touch);
    renderer.setQuality(touch ? 0.72 : 1);
    hud.setStatus(touch ? 'Touch-Steuerung aktiv' : 'Tastatur/Maus-Steuerung aktiv', 1600);
  }

  // HUD-Waffenleiste (Desktop-Klick) mit dem Spiel verbinden
  hud.onWeaponClick = (index) => game.switchWeapon(index);

  // Touch-Steuerung verdrahten
  input.bindTouchElements({
    root: document.getElementById('touchLayer'),
    joystick: document.getElementById('stickZone'),
    knob: document.getElementById('stickKnob'),
    base: document.querySelector('.stick-base'),
    lookZone: document.getElementById('lookZone'),
  });
  input.bindTouchButtons({
    fire: document.getElementById('btnFire'),
    reload: document.getElementById('btnReload'),
    aim: document.getElementById('btnAim'),
    weapons: Array.from(document.querySelectorAll('#touchLayer .wbtn')),
  });

  // ---------------------------------------------------------------------------
  // Grundeinstellungen
  // ---------------------------------------------------------------------------

  // Name und Server-Adresse merken
  try {
    const saved = localStorage.getItem('doom-arena-name');
    if (saved) nameInput.value = saved;
    else nameInput.value = `Spieler${Math.floor(Math.random() * 900 + 100)}`;

    // Der Server wird automatisch gewählt (siehe connect), niemand muss eine
    // Adresse eintippen.
  } catch {
    nameInput.value = 'Spieler';
  }

  // Touch-Geräte: Touch-UI sofort zeigen und Renderauflösung reduzieren
  hud.setTouchVisible(input.touchMode);
  renderer.setQuality(input.touchMode ? 0.72 : 1);
  hud.setPing(null);

  // Fenstergröße / Drehung
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderer.resize(), 120);
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(() => renderer.resize(), 250);
  });

  // Beim Verlassen sauber abmelden (Server räumt den Spieler dann sofort auf)
  window.addEventListener('beforeunload', () => net.disconnect());

  // Verbindungsstatus im Menü anzeigen, wenn der Server nicht erreichbar ist
  if (window.location.protocol === 'file:') {
    hud.setMenuStatus(
      'Hinweis: Diese Seite muss über den Server geöffnet werden (npm start), nicht als Datei.'
    );
  }

  // ---------------------------------------------------------------------------
  // Zentraler Server: direkt beitreten, ohne Klick und ohne eigenen Server
  // ---------------------------------------------------------------------------
  // Ist in shared/config.js ein DEFAULT_SERVER eingetragen (z. B. der eine
  // öffentliche Server), verbindet sich der Browser beim Laden von selbst.
  const centralUrl = isLocalPage() ? '' : Net.centralUrl();
  if (centralUrl) {
    if (CONFIG.AUTO_JOIN !== false && window.location.protocol !== 'file:') {
      hud.setMenuStatus('Verbinde mit dem zentralen Server …');
      setTimeout(() => {
        if (!net.connected) connect();
      }, 300);
    }
  }

  // Verstecktes Debug-Objekt für die Entwicklerkonsole
  window.DOOM_ARENA = { game, net, hud, renderer, input, audio, CONFIG };
})();
