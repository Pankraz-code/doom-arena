/**
 * client/js/net.js
 * -----------------------------------------------------------------------------
 * Dünne WebSocket-Hülle: JSON-Nachrichten, Ping-Messung (für die Anzeige und
 * die Lag-Kompensation) und automatisches Wiederverbinden mit Wartezeiten.
 *
 * Der Reconnect ist bewusst einfach: drei Versuche mit steigender Pause,
 * danach entscheidet die UI, ob der Nutzer es erneut versuchen möchte.
 */
(function (root) {
  'use strict';

  const PING_INTERVAL_MS = 2000;

  class Net {
    /**
     * @param {{onMessage:Function, onOpen:Function, onClose:Function,
     *          onError:Function, onStatusChange:Function}} handlers
     */
    constructor(handlers = {}) {
      this.handlers = handlers;
      this.ws = null;
      this.url = null;
      this.joinPayload = null;
      this.rtt = null;
      this.connected = false;
      this.reconnectAttempts = 0;
      this.maxReconnectAttempts = 3;
      this.reconnecting = false;
      this.intentionalClose = false;
      this.pingTimer = null;
      this.lastPingSent = 0;
      this.central = false;
    }

    /** Baut die WebSocket-URL aus der aktuellen Seiten-URL. */
    static defaultUrl() {
      const host = root.location.host || 'localhost:3000';
      const proto = root.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${host}/ws`;
    }

    /**
     * Adresse des zentralen Servers aus der Konfiguration, oder '' wenn
     * keiner eingetragen ist (= gleiche Adresse wie diese Seite).
     */
    static centralUrl() {
      const configured = window.ARENA && window.ARENA.CONFIG
        ? window.ARENA.CONFIG.DEFAULT_SERVER
        : '';
      return configured ? Net.resolveUrl(configured) : '';
    }

    /**
     * Wandelt eine beliebige Server-Angabe in eine WebSocket-URL um.
     * Erlaubt sind:
     *   ""                        → gleiche Adresse wie die Seite (Standard)
     *   "192.168.1.42:3000"       → ws://192.168.1.42:3000/ws
     *   "mein-server.de"          → ws(s)://mein-server.de/ws
     *   "wss://spiel.example/ws"  → unverändert
     *   "https://spiel.example"   → wss://spiel.example/ws
     *
     * Das braucht man, wenn der Client auf einer anderen Website liegt als der
     * Spielserver (z. B. GitHub Pages + eigener Node-Server).
     */
    static resolveUrl(raw) {
      const value = String(raw == null ? '' : raw).trim();
      if (value === '') return Net.defaultUrl();

      let url = value;
      if (/^https?:\/\//i.test(url)) {
        url = url.replace(/^http/i, 'ws');
      } else if (!/^wss?:\/\//i.test(url)) {
        // Nur Host oder host:port → Protokoll der Seite übernehmen, damit
        // eine HTTPS-Seite keine unsichere Verbindung aufbaut.
        const proto = root.location.protocol === 'https:' ? 'wss:' : 'ws:';
        url = `${proto}//${url}`;
      }

      // Pfad ergänzen, wenn nur die Wurzel angegeben wurde.
      try {
        const parsed = new URL(url);
        if (!parsed.pathname || parsed.pathname === '/') parsed.pathname = '/ws';
        return parsed.toString().replace(/\/$/, '');
      } catch {
        return Net.defaultUrl();
      }
    }

    /**
     * Verbindung öffnen.
     * @param {string} url ws://…/ws
     * @param {object} joinPayload { name }
     */
    connect(url, joinPayload) {
      this.url = url || Net.defaultUrl();
      this.joinPayload = joinPayload;
      this.intentionalClose = false;
      this.reconnectAttempts = 0;
      // Beim zentralen Server (kostenloses Hosting) schlaeft der Prozess nach
      // ein paar Minuten Pause ein und braucht ~30 s zum Aufwachen. Deshalb
      // dort deutlich mehr Versuche mit laengeren Pausen.
      this.central = Boolean(Net.centralUrl()) && this.url === Net.centralUrl();
      this.maxReconnectAttempts = this.central ? 8 : 3;
      this.open();
    }

    open() {
      this.cleanupSocket();
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch (err) {
        this.handleError('Verbindung konnte nicht aufgebaut werden.', err);
        return;
      }
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.reconnectAttempts = 0;
        this.reconnecting = false;
        this.send({ t: 'join', name: this.joinPayload.name, version: root.ARENA.CONFIG.PROTOCOL_VERSION });
        if (this.handlers.onOpen) this.handlers.onOpen();
        this.startPing();
      };

      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return; // kaputte Nachricht ignorieren statt abzustürzen
        }
        if (!msg || typeof msg.t !== 'string') return;

        if (msg.t === 'pong') {
          const now = performance.now();
          const sample = now - (msg.ts || this.lastPingSent || now);
          if (Number.isFinite(sample) && sample >= 0 && sample < 5000) {
            this.rtt = this.rtt === null ? sample : this.rtt * 0.75 + sample * 0.25;
            // Laufzeit an den Server melden: Grundlage für die Lag-Kompensation.
            this.send({ t: 'rtt', rtt: Math.round(this.rtt) });
            if (this.handlers.onPing) this.handlers.onPing(this.rtt);
          }
          return;
        }

        if (this.handlers.onMessage) this.handlers.onMessage(msg);
      };

      ws.onerror = () => {
        // Details liefert der Browser nicht; 'close' folgt und wird behandelt.
      };

      ws.onclose = (event) => {
        const wasConnected = this.connected;
        this.connected = false;
        this.stopPing();
        if (this.handlers.onClose) this.handlers.onClose(event, wasConnected);
        if (this.intentionalClose) return;
        // Vom Server abgelehnt (4000er Codes) nicht automatisch wiederholen.
        if (event.code >= 4000) return;
        this.tryReconnect();
      };
    }

    tryReconnect() {
      if (this.reconnecting) return;
      this.reconnectAttempts++;
      if (this.reconnectAttempts > this.maxReconnectAttempts) {
        if (this.handlers.onError) {
          this.handlers.onError(
            'Verbindung verloren',
            this.central
              ? 'Der zentrale Server ist gerade nicht erreichbar. Kostenloses Hosting schlaeft nach ein paar Minuten ohne Spieler ein und braucht beim naechsten Aufruf etwa 30 Sekunden. Bitte gleich noch einmal versuchen.'
              : 'Der Server ist nicht erreichbar. Laeuft er noch? Wenn diese Seite auf einer anderen Website liegt (GitHub Pages, Netlify ...), trage im Menue unter Server-Adresse die Adresse des Spielservers ein, z. B. wss://mein-server.onrender.com.'
          );
        }
        return;
      }
      this.reconnecting = true;
      const delay = Math.min(this.central ? 6000 : 8000, 700 * Math.pow(2, this.reconnectAttempts - 1));
      if (this.handlers.onStatusChange) {
        const what = this.central && this.reconnectAttempts > 2 ? 'Server wacht auf' : 'Verbindung verloren';
        this.handlers.onStatusChange(
          `${what} – neuer Versuch ${this.reconnectAttempts}/${this.maxReconnectAttempts} in ${(delay / 1000).toFixed(1)} s …`
        );
      }
      setTimeout(() => {
        this.reconnecting = false;
        if (this.intentionalClose) return;
        this.open();
      }, delay);
    }

    startPing() {
      this.stopPing();
      const ping = () => {
        if (!this.connected) return;
        this.lastPingSent = performance.now();
        this.send({ t: 'ping', ts: this.lastPingSent });
      };
      ping();
      this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
    }

    stopPing() {
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    /** Nachricht senden; stilles Verwerfen, wenn die Leitung nicht offen ist. */
    send(message) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify(message));
        return true;
      } catch {
        return false;
      }
    }

    disconnect() {
      this.intentionalClose = true;
      this.stopPing();
      if (this.ws) {
        try {
          this.ws.close(1000, 'client exit');
        } catch {
          /* ignore */
        }
      }
      this.connected = false;
    }

    cleanupSocket() {
      this.stopPing();
      if (!this.ws) return;
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
          this.ws.close();
        }
      } catch {
        /* ignore */
      }
      this.ws = null;
    }
  }

  root.Net = Net;
})(typeof self !== 'undefined' ? self : this);
