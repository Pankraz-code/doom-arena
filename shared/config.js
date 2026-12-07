/**
 * shared/config.js
 * -----------------------------------------------------------------------------
 * Zentrale Spielkonstanten. Wird sowohl vom Node-Server (require) als auch im
 * Browser (globales Objekt ARENA) benutzt, damit Physik, Timings und Limits auf
 * beiden Seiten garantiert identisch sind.
 */
(function (root) {
  'use strict';

  const CONFIG = {
    // Muss bei Server und Client übereinstimmen, sonst wird die Verbindung
    // mit einem klaren Fehler abgelehnt (verhindert stille Desync-Bugs).
    PROTOCOL_VERSION: 3,

    // --- Netzwerk -----------------------------------------------------------
    MAX_PLAYERS: 12,
    TICK_HZ: 60, // Simulationstakt des Servers
    SNAPSHOT_HZ: 20, // Wie oft der Server den Weltzustand verschickt
    INPUT_HZ: 60, // Wie oft der Client seine Eingaben schickt (max.)
    INTERPOLATION_DELAY_MS: 110, // Render-Verzögerung für fremde Spieler
    MAX_REWIND_MS: 260, // Obergrenze für Lag-Kompensation
    HEARTBEAT_MS: 2000, // WebSocket-Ping-Intervall (tote Clients erkennen)
    MAX_MESSAGE_BYTES: 4096, // Schutz gegen übergroße Client-Nachrichten
    MAX_INPUT_RATE: 120, // Nachrichten/Sekunde pro Client, sonst Kick

    /**
     * Adresse des EINEN oeffentlichen Servers, in den alle joinen.
     * Beispiel: 'wss://doom-arena.onrender.com/ws'
     *
     * Leer ('') bedeutet: derselbe Host, von dem die Seite geladen wurde
     * (also der Server, der client/ ausliefert). Ist ein Wert gesetzt,
     * verbindet sich der Browser beim Start automatisch dorthin - niemand
     * muss dann einen eigenen Server starten.
     */
    DEFAULT_SERVER: 'wss://doom-arena.onrender.com/ws',

    /** Beim Laden sofort dem DEFAULT_SERVER beitreten (ohne Klick). */
    AUTO_JOIN: true,

    // --- Spieler-Physik (Einheiten = 1 Map-Zelle) ---------------------------
    PLAYER: {
      radius: 0.33,
      walkSpeed: 3.2, // Zellen pro Sekunde
      sprintSpeed: 4.3,
      acceleration: 26, // Annäherung an Zielgeschwindigkeit
      friction: 14,
      maxHealth: 200, // 200 statt 100 Leben – längere Feuergefechte
      aimSpeedFactor: 0.5, // Tempo beim Zielen (Rechtsklick/Maus oder Touch-Zielknopf)
      maxPitch: 1.15, // volle Blickneigung nach oben/unten (nur Optik; Treffer zählen horizontal)
      maxNameLength: 14,
    },

    RESPAWN_DELAY_MS: 15000, // Wartezeit im Namen-Menü, bis "WIEDER EINSTEIGEN" geht
    // Menschen kommen nach dem Tod über das Menü zurück (Client schickt
    // "respawn"); Bots respawnen selbst. Wer tot im Menü bleibt, gibt den
    // Platz nach DEAD_TIMEOUT_MS wieder frei.
    RESPAWN_AUTO: false,
    DEAD_TIMEOUT_MS: 180000,
    BOT_RESPAWN_MS: 3000, // Bots brauchen nicht so lange
    SPAWN_PROTECTION_MS: 15000, // 15 s Unverwundbarkeit nach dem Einsteigen

    // --- Rendering ----------------------------------------------------------
    FOV_DEG: 78,
    RENDER_COLUMNS: 620, // Raycasting-Auflösung (wird hochskaliert)
    MAX_VIEW_DISTANCE: 30, // größere Karte: etwas weitere Sicht

    // --- Zielen (Kimme und Korn) -------------------------------------------
    AIM: {
      FOV_FACTOR: 0.68, // Sichtfeld beim Zielen (kleiner = stärkerer Zoom)
      SPREAD_FACTOR: 0.42, // Streuung beim Zielen (kleiner = präziser)
    },

    // --- Bots (Server-KI) ---------------------------------------------------
    BOTS: 4, // Anzahl Bots, die der Server selbst ins Spiel setzt (0 = aus)
    BOT_HEALTH: 50, // Bots sind deutlich zäher als ein einzelner Pistolenschuss-Fight, aber schwach
    BOT_MARK_RANGE: 9, // ab dieser Entfernung werden Bots im Bild markiert (BOT-Badge)
    BOT_NAMES: [
      'Ravager', 'Nova', 'Bishop', 'Havoc', 'Ripley', 'Vex', 'Slayer', 'Kilo',
    ],

    // --- Loot (Drops beim Tod) ----------------------------------------------
    LOOT: {
      MEDKIT_HEAL: 60, // Heilung durch ein Medkit (bei 200 HP)
      LIFETIME_MS: 30000, // so lange bleibt ein Drop liegen
      AMMO_CHANCE: 0.85, // Chance auf zusätzliche Munition im Drop
      MAX: 24, // Obergrenze gleichzeitig liegender Drops
      PICKUP_RADIUS: 0.8,
    },

    // --- Munitionskisten ----------------------------------------------------
    CRATE_RESPAWN_MS: 12000,
    CRATE_PICKUP_RADIUS: 0.75,

    // Spielerfarben (Index = Beitrittsreihenfolge) für Figuren + HUD
    COLORS: [
      '#ff5a4d', '#4dd2ff', '#9dff4d', '#ffd24d',
      '#c46bff', '#4dffb0', '#ff8a4d', '#7d8cff',
      '#ff4da6', '#4dfff0', '#ffe14d', '#a0a0a0',
    ],
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = CONFIG;
  } else {
    (root.ARENA = root.ARENA || {}).CONFIG = CONFIG;
  }
})(typeof self !== 'undefined' ? self : this);
