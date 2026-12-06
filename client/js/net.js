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
    }

    /** Baut die WebSocket-URL aus der aktuellen Seiten-URL. */
    static defaultUrl() {
      const host = root.location.host || 'localhost:3000';
      const proto = root.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${host}/ws`;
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
            'Der Server ist nicht erreichbar. Prüfe, ob er noch läuft, und versuche es erneut.'
          );
        }
        return;
      }
      this.reconnecting = true;
      const delay = Math.min(8000, 700 * Math.pow(2, this.reconnectAttempts - 1));
      if (this.handlers.onStatusChange) {
        this.handlers.onStatusChange(
          `Verbindung verloren – neuer Versuch ${this.reconnectAttempts}/${this.maxReconnectAttempts} in ${(delay / 1000).toFixed(1)} s …`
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
