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
  const serverInput = document.getElementById('serverAddr');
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

  const game = new window.ClientGame({ canvas, renderer, hud, audio, input, net });

  /**
   * Wird die Seite gerade lokal geöffnet (Entwicklung, LAN-Test)? Dann bleibt
   * der Client beim eigenen Server, auch wenn ein öffentlicher eingetragen ist.
   */
  function isLocalPage() {
    return /^(localhost|127.0.0.1|::1|[::1])$/i.test(window.location.hostname);
  }

  /** Startet eine Verbindung mit dem eingegebenen Namen und Server. */
  let pendingName = '';

  function connect() {
    const name = (nameInput.value || '').trim().slice(0, CONFIG.PLAYER.maxNameLength);
    pendingName = name || 'Spieler';

    // Reihenfolge: eigenes Feld > ?server=… > zentraler Server (config.js)
    // > derselbe Host, von dem die Seite geladen wurde.
    const typed = (serverInput.value || '').trim();
    const query = new URLSearchParams(window.location.search).get('server');
    const url = Net.resolveUrl(typed || query || (isLocalPage() ? '' : Net.centralUrl()) || '');

    try {
      localStorage.setItem('doom-arena-name', pendingName);
      if (typed) localStorage.setItem('doom-arena-server', typed);
      else localStorage.removeItem('doom-arena-server');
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

  /** Nachrichten, die den Verbindungsaufbau betreffen, hier abfangen. */
  function handleServerMessage(msg) {
    if (msg.t === 'welcome') {
      joinBtn.disabled = false;
      hud.hideError();
      hud.hideStatus();
      hud.setMenuStatus('');
      hud.showGame();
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
    joinBtn.disabled = false;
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

    // Server aus ?server=… oder vom letzten Besuch vorbelegen – wichtig, wenn
    // diese Seite woanders liegt als der Spielserver (z. B. GitHub Pages).
    const queryServer = new URLSearchParams(window.location.search).get('server');
    const savedServer = localStorage.getItem('doom-arena-server');
    if (queryServer) serverInput.value = queryServer;
    else if (savedServer) serverInput.value = savedServer;
  } catch {
    nameInput.value = 'Spieler';
  }

  // Eingabetaste im Server-Feld startet ebenfalls den Beitritt
  serverInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      connect();
    }
  });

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
    serverInput.placeholder = `automatisch: ${centralUrl}`;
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
