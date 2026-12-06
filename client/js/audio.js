/**
 * client/js/audio.js
 * -----------------------------------------------------------------------------
 * Alle Sounds werden mit der Web Audio API synthetisiert – es gibt keine
 * Audiodateien im Projekt. Das hält das Repo lizenzfrei und winzig.
 *
 * Der AudioContext darf erst nach einer Nutzeraktion gestartet werden
 * (Browser-Autoplay-Regel), deshalb `unlock()` bei Klick/Taste aufrufen.
 */
(function (root) {
  'use strict';

  class AudioFx {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.noiseBuffer = null;
      this.muted = false;
      this.volume = 0.5;
      this.ready = false;
    }

    /** AudioContext erzeugen bzw. nach einer Nutzeraktion entsperren. */
    unlock() {
      if (this.muted) return;
      if (!this.ctx) {
        const Ctx = root.AudioContext || root.webkitAudioContext;
        if (!Ctx) return; // Browser ohne Web Audio: Spiel läuft stumm weiter
        try {
          this.ctx = new Ctx();
        } catch {
          return;
        }
        this.master = this.ctx.createGain();
        this.master.gain.value = this.volume;
        this.master.connect(this.ctx.destination);
        this.noiseBuffer = this.createNoiseBuffer(1);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this.ready = true;
    }

    setMuted(muted) {
      this.muted = muted;
      if (this.master) this.master.gain.value = muted ? 0 : this.volume;
    }

    createNoiseBuffer(seconds) {
      const rate = this.ctx.sampleRate;
      const buffer = this.ctx.createBuffer(1, Math.floor(rate * seconds), rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      return buffer;
    }

    /**
     * Rauschimpuls mit Filter-Hüllkurve: Grundlage aller Schuss- und
     * Treffergeräusche.
     */
    noise({ duration = 0.15, gain = 0.4, freqStart = 2000, freqEnd = 300, q = 1, type = 'lowpass', delay = 0, pan = 0 }) {
      if (!this.ready || this.muted) return;
      const ctx = this.ctx;
      const now = ctx.currentTime + delay;

      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.playbackRate.value = 1;

      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(freqStart, now);
      filter.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), now + duration);
      filter.Q.value = q;

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(gain, now);
      gainNode.gain.exponentialRampToValueAtTime(0.0008, now + duration);

      let node = src.connect(filter).connect(gainNode);
      if (pan !== 0 && ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, pan));
        node = node.connect(panner);
      }
      node.connect(this.master);

      src.start(now);
      src.stop(now + duration + 0.02);
    }

    /** Kurzer Ton (Sinus/Dreieck/Rechteck) mit Frequenzhüllkurve. */
    tone({ freqStart = 440, freqEnd = 440, duration = 0.12, gain = 0.2, type = 'sine', delay = 0, pan = 0 }) {
      if (!this.ready || this.muted) return;
      const ctx = this.ctx;
      const now = ctx.currentTime + delay;

      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);

      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0.0001, now);
      gainNode.gain.exponentialRampToValueAtTime(gain, now + 0.008);
      gainNode.gain.exponentialRampToValueAtTime(0.0008, now + duration);

      let node = osc.connect(gainNode);
      if (pan !== 0 && ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, pan));
        node = node.connect(panner);
      }
      node.connect(this.master);

      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    // --- Konkrete Spielsounds ------------------------------------------------

    /** Eigener Schuss. volume 0..1 skaliert Mitspieler-Schüsse nach Distanz. */
    shot(weaponIndex, volume = 1) {
      if (volume <= 0.02) return;
      if (weaponIndex === 1) {
        // Sturmgewehr: kurz, hell, knackig
        this.noise({ duration: 0.09, gain: 0.34 * volume, freqStart: 3600, freqEnd: 700, q: 0.8 });
        this.tone({ freqStart: 220, freqEnd: 90, duration: 0.07, gain: 0.18 * volume, type: 'square' });
      } else if (weaponIndex === 2) {
        // Schrotflinte: tief, breit, lange Ausklingzeit
        this.noise({ duration: 0.34, gain: 0.5 * volume, freqStart: 1500, freqEnd: 120, q: 0.6 });
        this.tone({ freqStart: 130, freqEnd: 48, duration: 0.28, gain: 0.3 * volume, type: 'sawtooth' });
      } else {
        // Pistole: trocken, mittelhoch
        this.noise({ duration: 0.13, gain: 0.32 * volume, freqStart: 2800, freqEnd: 500, q: 1.1 });
        this.tone({ freqStart: 320, freqEnd: 110, duration: 0.09, gain: 0.16 * volume, type: 'triangle' });
      }
    }

    /** Schuss eines Mitspielers, gedämpft nach Entfernung, gepannt nach Richtung. */
    distantShot(weaponIndex, distance, pan) {
      const volume = Math.max(0.06, Math.min(0.85, 1 / (1 + distance * 0.14)));
      this.shot(weaponIndex, volume * 0.9);
      if (pan && this.ready && !this.muted) {
        // Der eigentliche Schuss lief mono; ein leiser Zusatzimpuls rechts/links
        // macht die Richtung hörbar.
        this.noise({
          duration: 0.07,
          gain: 0.1 * volume * Math.min(1, Math.abs(pan)),
          freqStart: 1800,
          freqEnd: 600,
          pan,
        });
      }
    }

    /** Trefferbestätigung (kurzer heller Klick). */
    hit() {
      this.tone({ freqStart: 1250, freqEnd: 900, duration: 0.055, gain: 0.16, type: 'square' });
    }

    /** Abschuss: aufsteigendes Doppel-Signal. */
    kill() {
      this.tone({ freqStart: 660, freqEnd: 990, duration: 0.09, gain: 0.2, type: 'triangle' });
      this.tone({ freqStart: 990, freqEnd: 1320, duration: 0.12, gain: 0.16, type: 'triangle', delay: 0.09 });
    }

    /** Eigener Treffer: dumpfer Schlag plus kurzer Schmerzton. */
    hurt() {
      this.noise({ duration: 0.2, gain: 0.4, freqStart: 900, freqEnd: 90, q: 0.7 });
      this.tone({ freqStart: 180, freqEnd: 70, duration: 0.22, gain: 0.22, type: 'sawtooth' });
    }

    /** Munition aufgesammelt. */
    pickup() {
      this.tone({ freqStart: 520, freqEnd: 780, duration: 0.08, gain: 0.16, type: 'sine' });
      this.tone({ freqStart: 780, freqEnd: 1040, duration: 0.1, gain: 0.14, type: 'sine', delay: 0.07 });
    }

    /** Nachladen: zwei mechanische Klicks. */
    reload() {
      this.noise({ duration: 0.07, gain: 0.2, freqStart: 1200, freqEnd: 400, type: 'bandpass', q: 2 });
      this.noise({ duration: 0.09, gain: 0.22, freqStart: 900, freqEnd: 300, type: 'bandpass', q: 2, delay: 0.14 });
    }

    /** Abzug bei leerem Magazin. */
    empty() {
      this.noise({ duration: 0.05, gain: 0.16, freqStart: 600, freqEnd: 200, type: 'bandpass', q: 3 });
    }

    /** Respawn: kurzer aufsteigender Dreiklang. */
    respawn() {
      this.tone({ freqStart: 300, freqEnd: 480, duration: 0.1, gain: 0.14, type: 'sine' });
      this.tone({ freqStart: 480, freqEnd: 660, duration: 0.1, gain: 0.13, type: 'sine', delay: 0.09 });
      this.tone({ freqStart: 660, freqEnd: 880, duration: 0.16, gain: 0.12, type: 'sine', delay: 0.18 });
    }

    /** UI-Klick. */
    click() {
      this.tone({ freqStart: 700, freqEnd: 500, duration: 0.05, gain: 0.1, type: 'square' });
    }

    /** Waffenwechsel: kurzes Klacken. */
    switchWeapon() {
      this.noise({ duration: 0.06, gain: 0.16, freqStart: 1600, freqEnd: 500, type: 'bandpass', q: 2.5 });
    }

    /** Eigener Tod: absteigender Ton + Rauschimpuls. */
    death() {
      this.noise({ duration: 0.5, gain: 0.35, freqStart: 700, freqEnd: 60, q: 0.5 });
      this.tone({ freqStart: 300, freqEnd: 60, duration: 0.6, gain: 0.2, type: 'sawtooth' });
    }
  }

  root.AudioFx = AudioFx;
})(typeof self !== 'undefined' ? self : this);
