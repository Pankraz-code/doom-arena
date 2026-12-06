/**
 * client/js/game.js
 * -----------------------------------------------------------------------------
 * Der Client-Spielkern:
 *
 *  - Vorhersage (Prediction): Der eigene Spieler bewegt sich sofort lokal mit
 *    derselben Physikfunktion wie auf dem Server. Kleine Abweichungen werden
 *    weich ausgeglichen, große korrigiert der Server hart.
 *  - Interpolation: Andere Spieler werden mit ~110 ms Verzögerung zwischen den
 *    letzten Snapshots interpoliert – das glättet ruckelige Netzwerkpakete
 *    (Lag-Ausgleich auf der Anzeigeseite).
 *  - Effekte: Mündungsfeuer, Rückstoß, Sounds, Trefferfeedback.
 */
(function (root) {
  'use strict';

  const ARENA = root.ARENA;
  const CONFIG = ARENA.CONFIG;
  const MAP = ARENA.MAP;
  const WEAPONS = ARENA.WEAPONS;
  const stepMovement = ARENA.stepMovement;

  // Kopfdaten für die Interpolation: so viele Snapshots werden behalten.
  const MAX_BUFFER = 24;

  class ClientGame {
    constructor({ canvas, renderer, hud, audio, input, net }) {
      this.canvas = canvas;
      this.renderer = renderer;
      this.hud = hud;
      this.audio = audio;
      this.input = input;
      this.net = net;

      this.running = false;
      this.selfId = 0;
      this.self = null;
      this.players = new Map();
      this.crates = [];
      this.localWeapon = 0;

      this.lastFrame = 0;
      this.sendAccumulator = 0;
      this.seq = 0;

      // Effekt-Zustände
      this.flash = 0;
      this.recoil = 0;
      this.walkPhase = 0;
      this.lastLocalShot = 0;
      this.correction = { x: 0, z: 0 };
      this.lastSnapshotAt = 0;
      this.lastSnapshot = null;

      this.rafHandle = null;

      // Bei Tab-Wechsel sofort "nichts tun" melden, damit der Server nicht
      // weiterfeuert, während der Client pausiert ist.
      document.addEventListener('visibilitychange', () => {
        if (document.hidden && this.running) {
          this.input.fire = false;
          this.net.send({
            t: 'input',
            seq: ++this.seq,
            forward: 0,
            strafe: 0,
            yaw: this.input.yaw,
            pitch: this.input.pitch,
            fire: false,
            sprint: false,
            weapon: this.localWeapon,
          });
        }
      });
    }

    // ------------------------------------------------------------------ Start

    /** Nach dem "welcome" des Servers aufrufen. */
    start(selfId, selfName, color) {
      this.selfId = selfId;
      this.players.clear();
      this.localWeapon = 0;
      this.correction = { x: 0, z: 0 };
      this.running = true;
      this.lastFrame = performance.now();

      const spawn = MAP.SPAWN_POINTS[0];
      this.self = {
        id: selfId,
        name: selfName,
        color,
        x: spawn.x,
        z: spawn.z,
        vx: 0,
        vz: 0,
        yaw: this.input.yaw,
        pitch: 0,
        hp: CONFIG.PLAYER.maxHealth,
        alive: true,
        weapon: 0,
        mags: WEAPONS.map((w) => w.magSize),
        reserves: WEAPONS.map((w) => w.reserveStart),
      };

      if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
      this.rafHandle = requestAnimationFrame((ts) => this.loop(ts));
    }

    stop() {
      this.running = false;
      if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
      this.players.clear();
      this.self = null;
    }

    // --------------------------------------------------------------- Netzwerk

    /** Nachricht vom Server. */
    onMessage(msg) {
      switch (msg.t) {
        case 'snap':
          this.onSnapshot(msg);
          break;
        case 'shot':
          this.onRemoteShot(msg);
          break;
        case 'hit':
          this.hud.flashHit(msg.killed);
          if (msg.killed) this.audio.kill();
          else this.audio.hit();
          break;
        case 'damaged':
          this.hud.flashDamage();
          this.audio.hurt();
          break;
        case 'kill':
          this.hud.addKill(msg, this.selfId, this.players);
          if (msg.victimId === this.selfId) {
            this.audio.death();
            const killer = this.players.get(msg.killerId);
            this.hud.setRespawnKiller(killer ? killer.name : msg.killer);
          }
          break;
        case 'pickup': {
          const weapon = WEAPONS[msg.weapon];
          this.hud.addToast(`+${msg.amount} ${weapon ? weapon.name : 'Munition'}`);
          this.audio.pickup();
          break;
        }
        case 'respawned':
          this.audio.respawn();
          this.hud.setRespawnKiller('');
          if (this.self) this.self.alive = true;
          break;
        default:
          break;
      }
    }

    /** Snapshot: Weltzustand übernehmen, eigene Position abgleichen. */
    onSnapshot(msg) {
      const now = performance.now();
      this.lastSnapshotAt = now;

      // --- Fremde Spieler: Interpolationspuffer füllen ---------------------
      const seen = new Set();
      for (const p of msg.players || []) {
        seen.add(p.id);
        let entry = this.players.get(p.id);
        if (!entry) {
          entry = { id: p.id, name: p.name, color: p.color, buffer: [] };
          this.players.set(p.id, entry);
        }
        entry.name = p.name;
        entry.color = p.color;
        entry.hp = p.hp;
        entry.alive = p.alive;
        entry.weapon = p.weapon;
        entry.score = p.score;
        entry.kills = p.kills;
        entry.deaths = p.deaths;
        entry.rtt = p.rtt;
        entry.respawnIn = p.respawnIn;

        if (p.id === this.selfId) continue; // eigener Spieler: Prediction

        const buffer = entry.buffer;
        const last = buffer[buffer.length - 1];
        // Große Sprünge (Respawn/Teleport) nicht interpolieren, sondern springen.
        if (last && Math.hypot(p.x - last.x, p.z - last.z) > 3.5) buffer.length = 0;
        buffer.push({ t: now, x: p.x, z: p.z, yaw: p.yaw, pitch: p.pitch });
        if (buffer.length > MAX_BUFFER) buffer.shift();
      }
      // Spieler entfernen, die nicht mehr im Snapshot stehen
      for (const id of [...this.players.keys()]) {
        if (!seen.has(id)) this.players.delete(id);
      }

      // --- Kisten ----------------------------------------------------------
      this.crates = msg.crates || [];

      // --- Eigener Zustand -------------------------------------------------
      const you = msg.you;
      if (you && this.self) {
        const self = this.self;

        // Grobe Abweichung (Respawn, Wand-Bug) → direkt übernehmen,
        // kleine Abweichung → weich ausgleichen.
        const dx = you.x - self.x;
        const dz = you.z - self.z;
        const err = Math.hypot(dx, dz);
        const justRespawned = !self.alive && you.alive;

        if (err > 1.6 || justRespawned) {
          self.x = you.x;
          self.z = you.z;
          self.vx = 0;
          self.vz = 0;
          this.correction.x = 0;
          this.correction.z = 0;
        } else {
          this.correction.x = dx;
          this.correction.z = dz;
        }

        self.hp = you.hp;
        self.alive = you.alive;
        self.weapon = you.weapon;
        self.mags = you.mags;
        self.reserves = you.reserves;
        self.score = you.score;
        self.kills = you.kills;
        self.deaths = you.deaths;
      }

      this.lastSnapshot = msg;
      this.hud.update(msg, this.selfId, this.localWeapon);
    }

    /** Schuss eines Mitspielers: hörbar machen (Distanz + Richtung). */
    onRemoteShot(msg) {
      if (msg.id === this.selfId || !this.self) return;
      const dx = msg.x - this.self.x;
      const dz = msg.z - this.self.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 26) return;

      const angleTo = Math.atan2(dz, dx) - this.self.yaw;
      const pan = Math.max(-1, Math.min(1, Math.sin(angleTo) * 0.9));
      this.audio.distantShot(msg.weapon | 0, distance, pan);
    }

    // -------------------------------------------------------------- Spielschleife

    loop(timestamp) {
      if (!this.running) return;
      this.rafHandle = requestAnimationFrame((ts) => this.loop(ts));

      const now = timestamp || performance.now();
      let dt = (now - this.lastFrame) / 1000;
      this.lastFrame = now;
      if (!Number.isFinite(dt) || dt <= 0) return;
      dt = Math.min(0.05, dt); // nach Tab-Wechsel keine Riesensprünge

      this.input.update(dt);
      if (this.self) {
        this.updatePrediction(dt);
        this.updateEffects(dt, now);
      }
      this.sendInputIfDue(dt);
      this.render(dt, now);
    }

    /** Eigene Bewegung vorhersagen und Serverkorrektur einarbeiten. */
    updatePrediction(dt) {
      const self = this.self;
      self.yaw = this.input.yaw;
      self.pitch = this.input.pitch;

      if (!self.alive) {
        self.vx = 0;
        self.vz = 0;
        return;
      }

      const state = this.input.getState();
      stepMovement(
        self,
        { forward: state.forward, strafe: state.strafe, sprint: state.sprint, yaw: state.yaw },
        dt,
        MAP,
        CONFIG
      );

      // Korrektur aus dem letzten Snapshot weich abbauen (ca. 100 ms).
      if (this.correction.x !== 0 || this.correction.z !== 0) {
        const k = Math.min(1, dt * 12);
        const sx = this.correction.x * k;
        const sz = this.correction.z * k;
        const targetX = self.x + sx;
        const targetZ = self.z + sz;
        if (!MAP.circleBlocked(targetX, targetZ, CONFIG.PLAYER.radius)) {
          self.x = targetX;
          self.z = targetZ;
          this.correction.x -= sx;
          this.correction.z -= sz;
        } else {
          this.correction.x = 0;
          this.correction.z = 0;
        }
        // Korrekturwerte auf Null springen lassen, wenn sie winzig sind.
        if (Math.abs(this.correction.x) < 0.002) this.correction.x = 0;
        if (Math.abs(this.correction.z) < 0.002) this.correction.z = 0;
      }

      // Lauf-Phase für Waffenwippen
      const speed = Math.hypot(self.vx, self.vz);
      this.walkPhase += dt * (speed > 0.2 ? 8 : 1.5);
    }

    /** Mündungsfeuer, Rückstoß und lokale Schussgeräusche. */
    updateEffects(dt, now) {
      this.flash = Math.max(0, this.flash - dt * 6.5);
      this.recoil = Math.max(0, this.recoil - dt * 90);

      const self = this.self;
      const weapon = WEAPONS[this.localWeapon];
      if (!self || !self.alive || !weapon) return;

      if (this.input.fire) {
        const cooldownMs = weapon.cooldown * 1000;
        if (now - this.lastLocalShot >= cooldownMs) {
          const mag = self.mags ? self.mags[this.localWeapon] : weapon.magSize;
          if (mag > 0) {
            this.lastLocalShot = now;
            this.flash = 1;
            this.recoil = weapon.id === 2 ? 22 : weapon.id === 1 ? 8 : 12;
            this.audio.shot(weapon.id, 1);
          } else {
            this.lastLocalShot = now + 200; // Abzug "klickt" nur
            this.audio.empty();
          }
        }
      }
    }

    /** Eingaben mit fester Rate zum Server schicken (max. INPUT_HZ). */
    sendInputIfDue(dt) {
      if (!this.net.connected || !this.self) return;
      this.sendAccumulator += dt;
      const interval = 1 / CONFIG.INPUT_HZ;
      if (this.sendAccumulator < interval) return;
      this.sendAccumulator = 0;

      const state = this.input.getState();
      this.net.send({
        t: 'input',
        seq: ++this.seq,
        forward: round3(state.forward),
        strafe: round3(state.strafe),
        yaw: round3(state.yaw),
        pitch: round3(state.pitch),
        fire: state.fire,
        sprint: state.sprint,
        weapon: this.localWeapon,
      });
    }

    render(dt, now) {
      const self = this.self;
      if (!self) return;

      // Fremde Spieler für das aktuelle Render-Zeitfenster interpolieren.
      const renderTime = now - CONFIG.INTERPOLATION_DELAY_MS;
      const visiblePlayers = [];

      for (const entry of this.players.values()) {
        if (entry.id === this.selfId) continue;
        const sample = this.samplePlayer(entry, renderTime);
        if (!sample) continue;
        if (!entry.alive) continue;
        visiblePlayers.push({
          id: entry.id,
          name: entry.name,
          color: entry.color,
          hp: entry.hp,
          alive: entry.alive,
          x: sample.x,
          z: sample.z,
          yaw: sample.yaw,
        });
      }

      // Eigene Figur mit einbauen, damit der Renderer sie ggf. kennt
      visiblePlayers.push({
        id: this.selfId,
        name: self.name,
        color: self.color,
        hp: self.hp,
        alive: self.alive,
        x: self.x,
        z: self.z,
        yaw: self.yaw,
      });

      const moving = Math.hypot(self.vx, self.vz);
      const bob = moving > 0.3 ? Math.sin(this.walkPhase * 2) * 0.004 : 0;

      this.renderer.render({
        camera: { x: self.x, z: self.z, yaw: self.yaw, pitch: self.pitch, bob },
        players: visiblePlayers,
        crates: this.crates,
        weapon: this.localWeapon,
        flash: this.flash,
        recoil: this.recoil,
        walkPhase: this.walkPhase,
        selfId: this.selfId,
        touchMode: this.input.touchMode,
      });
    }

    /**
     * Position eines Mitspielers zum Render-Zeitpunkt (lineare Interpolation
     * zwischen zwei Snapshots, Winkel über den kürzesten Weg).
     */
    samplePlayer(entry, time) {
      const buf = entry.buffer;
      if (!buf || buf.length === 0) return null;
      if (buf.length === 1) return buf[0];

      const newest = buf[buf.length - 1];
      if (time >= newest.t) return newest;
      const oldest = buf[0];
      if (time <= oldest.t) return oldest;

      for (let i = buf.length - 1; i > 0; i--) {
        const a = buf[i - 1];
        const b = buf[i];
        if (time >= a.t && time <= b.t) {
          const f = (time - a.t) / (b.t - a.t || 1);
          let dYaw = b.yaw - a.yaw;
          while (dYaw > Math.PI) dYaw -= Math.PI * 2;
          while (dYaw < -Math.PI) dYaw += Math.PI * 2;
          return {
            x: a.x + (b.x - a.x) * f,
            z: a.z + (b.z - a.z) * f,
            yaw: a.yaw + dYaw * f,
            pitch: a.pitch + (b.pitch - a.pitch) * f,
          };
        }
      }
      return newest;
    }

    // -------------------------------------------------------------- Aktionen

    /** Waffe lokal wechseln (Server bestätigt beim nächsten Input). */
    switchWeapon(index) {
      if (!(index >= 0 && index < WEAPONS.length)) return;
      if (index === this.localWeapon) return;
      this.localWeapon = index;
      this.audio.switchWeapon();
      // Anzeige sofort aktualisieren, ohne auf den nächsten Snapshot zu warten.
      if (this.lastSnapshot) {
        this.hud.update(this.lastSnapshot, this.selfId, index);
      }
    }

    /** Nachladen anfordern. */
    reload() {
      if (!this.net.connected) return;
      this.net.send({ t: 'reload' });
      this.audio.reload();
    }
  }

  function round3(value) {
    return Math.round(value * 1000) / 1000;
  }

  root.ClientGame = ClientGame;
})(typeof self !== 'undefined' ? self : this);
