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
    constructor({ canvas, renderer, hud, audio, input, net, onDeath }) {
      this.canvas = canvas;
      this.renderer = renderer;
      this.hud = hud;
      this.audio = audio;
      this.input = input;
      this.net = net;
      // Wird beim eigenen Tod gerufen (Hauptmodul zeigt dann das Menü).
      this.onDeath = onDeath || null;
      this.deadNotified = false;

      this.running = false;
      this.selfId = 0;
      this.self = null;
      this.players = new Map();
      this.crates = [];
      this.loot = [];
      // Leuchtspuren fremder Schüsse: {ax, az, bx, bz, life, weapon}
      this.tracers = [];
      this.localWeapon = 0;

      this.lastFrame = 0;
      this.sendAccumulator = 0;
      this.seq = 0;

      // Effekt-Zustände
      this.flash = 0;
      this.recoil = 0;
      this.slide = 0;
      this.walkPhase = 0;
      this.lastLocalShot = 0;
      this.time = 0;
      // Bildschirmwackeln: x/z in Welteinheiten, y in Bildzeilen
      this.shake = { x: 0, z: 0, y: 0 };
      // Partikel (Einschläge, Blut, Rauch, Mündungsfeuer)
      this.particles = ARENA.Particles ? new ARENA.Particles() : null;
      // Bildrate für die automatische Qualitätsanpassung
      this.frameSamples = [];
      this.qualityTimer = 0;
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
            aim: this.input.aiming === true,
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
      this.deadNotified = false;
      this.running = true;
      this.lastFrame = performance.now();
      if (this.particles) this.particles.reset();
      this.shake = { x: 0, z: 0, y: 0 };
      this.frameSamples.length = 0;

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
      this.deadNotified = false;
    }

    /** Spielansicht anhalten, Zustand behalten (Tod → Menü). */
    pause() {
      this.running = false;
      if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }

    /** Nach "WIEDER EINSTEIGEN" weiterlaufen (gleicher Spieler, gleiche Punkte). */
    resume() {
      if (!this.self) return;
      this.deadNotified = false;
      this.running = true;
      this.lastFrame = performance.now();
      this.tracers.length = 0;
      this.shake = { x: 0, z: 0, y: 0 };
      this.flash = 0;
      this.recoil = 0;
      this.slide = 0;
      if (this.particles) this.particles.reset();
      if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
      this.rafHandle = requestAnimationFrame((ts) => this.loop(ts));
    }

    /**
     * Eigener Tod: Eingaben stoppen, Ansicht anhalten und dem Hauptmodul
     * melden, dass jetzt das Namen-Menü dran ist.
     */
    handleDeath(killerName) {
      if (this.deadNotified) return;
      this.deadNotified = true;
      this.input.fire = false;
      this.pause();
      if (this.onDeath) this.onDeath(killerName || '');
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
        case 'hit': {
          this.hud.flashHit(msg.killed);
          if (msg.killed) this.audio.kill();
          else this.audio.hit();
          // Blutwolke am getroffenen Gegner
          const hit = this.players.get(msg.target);
          if (hit && this.particles) {
            const pos = this.samplePlayer(hit, performance.now() - CONFIG.INTERPOLATION_DELAY_MS) || hit.buffer[hit.buffer.length - 1];
            if (pos) {
              this.particles.spawnBlood(pos.x, pos.z, 0.55, msg.killed ? 2.2 : 1);
            }
          }
          break;
        }
        case 'damaged': {
          this.hud.flashDamage();
          this.audio.hurt();
          // Richtung, aus der der Schuss kam (relativ zur eigenen Blickrichtung).
          const attacker = this.players.get(msg.from);
          const origin =
            attacker && attacker.buffer && attacker.buffer.length > 0
              ? attacker.buffer[attacker.buffer.length - 1]
              : null;
          if (origin && this.self) {
            const angle = Math.atan2(origin.z - this.self.z, origin.x - this.self.x) - this.self.yaw;
            this.hud.showDamageFrom((angle * 180) / Math.PI);
          }
          break;
        }
        case 'kill': {
          this.hud.addKill(msg, this.selfId, this.players);
          const victimEntry = this.players.get(msg.victimId);
          if (victimEntry && this.particles) {
            const vpos = victimEntry.buffer[victimEntry.buffer.length - 1];
            if (vpos) this.particles.spawnBlood(vpos.x, vpos.z, 0.6, 3);
          }
          if (msg.victimId === this.selfId) {
            this.audio.death();
            this.addShake(0.055, 0.9);
            const killer = this.players.get(msg.killerId);
            this.hud.setRespawnKiller(killer ? killer.name : msg.killer);
            this.handleDeath(killer ? killer.name : msg.killer);
          }
          break;
        }
        case 'pickup': {
          this.audio.pickup();
          const source = msg.x != null
            ? { x: msg.x, z: msg.z }
            : this.crates.find((c) => c.id === msg.crate);

          if (msg.kind === 'medkit') {
            this.hud.addToast(`+${msg.amount} HP`);
            if (this.self && msg.hp != null) this.self.hp = msg.hp;
            if (source && this.particles) this.particles.spawnPickup(source.x, source.z, 0.24, [255, 90, 90]);
            break;
          }

          const weapon = WEAPONS[msg.weapon];
          this.hud.addToast(`+${msg.amount} ${weapon ? weapon.name : 'Munition'}`);
          if (source && this.particles) {
            this.particles.spawnPickup(source.x, source.z, 0.22, msg.weapon === 2 ? [255, 140, 110] : [255, 230, 150]);
          }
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
          entry = { id: p.id, name: p.name, color: p.color, buffer: [], bot: false, maxHp: 200 };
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
        entry.bot = p.bot === true;
        entry.maxHp = p.maxHp || CONFIG.PLAYER.maxHealth;
        entry.protected = p.protected === true;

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

      // --- Kisten und Loot-Drops -------------------------------------------
      this.crates = msg.crates || [];
      this.loot = msg.loot || [];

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

        // Fallback: Tod verpasst (z. B. Kill-Nachricht verloren).
        if (!you.alive) this.handleDeath('');
      }

      this.lastSnapshot = msg;
      this.hud.update(msg, this.selfId, this.localWeapon);
    }

    /** Schuss eines Mitspielers: hörbar und als Leuchtspur sichtbar machen. */
    onRemoteShot(msg) {
      if (msg.id === this.selfId || !this.self) return;

      const weapon = WEAPONS[msg.weapon | 0];
      const dirX = Math.cos(msg.yaw);
      const dirZ = Math.sin(msg.yaw);
      // Mündung etwas vor der Körpermitte, in Blickrichtung der Figur
      const ox = msg.x + dirX * 0.35;
      const oz = msg.z + dirZ * 0.35;

      // Leuchtspur bis zum Einschlag – auch auf große Entfernung sichtbar.
      if (weapon) {
        const hit = MAP.castRay(ox, oz, dirX, dirZ, weapon.range);
        const end = hit.hit ? Math.max(0.5, hit.dist - 0.06) : weapon.range;
        this.tracers.push({
          ax: ox,
          az: oz,
          bx: ox + dirX * end,
          bz: oz + dirZ * end,
          life: 1,
          weapon: msg.weapon | 0,
        });
        if (this.tracers.length > 40) this.tracers.shift();
      }

      const dx = msg.x - this.self.x;
      const dz = msg.z - this.self.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 30) return; // Sound nur in Hörweite

      const angleTo = Math.atan2(dz, dx) - this.self.yaw;
      const pan = Math.max(-1, Math.min(1, Math.sin(angleTo) * 0.9));
      this.audio.distantShot(msg.weapon | 0, distance, pan);

      if (this.particles) {
        this.particles.spawnMuzzle(ox, oz, 0.52);
        this.spawnShotEffects({ x: ox, z: oz, yaw: msg.yaw }, weapon, true);
      }
    }

    /**
     * Einschlagspartikel dort erzeugen, wo der Strahl eine Wand trifft.
     * @param {{x:number,z:number,yaw:number}} origin
     * @param {object} weapon Waffendaten (für die Reichweite)
     * @param {boolean} quiet true = kein zusätzlicher Sound
     */
    spawnShotEffects(origin, weapon, quiet = false) {
      if (!this.particles || !weapon) return;
      const dx = Math.cos(origin.yaw);
      const dz = Math.sin(origin.yaw);
      const hit = MAP.castRay(origin.x, origin.z, dx, dz, weapon.range);
      if (!hit.hit) return;
      // Trefferpunkt leicht vor der Wand, Normale grob entgegen der Schussrichtung
      const hx = origin.x + dx * (hit.dist - 0.02);
      const hz = origin.z + dz * (hit.dist - 0.02);
      this.particles.spawnImpact(hx, hz, 0.5, -dx, -dz);
    }

    /** Bildschirmwackeln (additiv, wird im Loop abgebaut). */
    addShake(amount, vertical) {
      const jitter = () => (Math.random() - 0.5) * 2;
      this.shake.x += amount * jitter() * 0.35;
      this.shake.z += amount * jitter() * 0.35;
      this.shake.y += vertical * (0.4 + Math.random() * 0.6) * 0.02;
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

      this.time += dt;
      this.input.update(dt);
      if (this.self) {
        this.updatePrediction(dt);
        this.updateEffects(dt, now);
      }
      if (this.particles) this.particles.update(dt);

      // Wackeln und Verschlussbewegung abbauen
      const decay = Math.min(1, dt * 9);
      this.shake.x -= this.shake.x * decay;
      this.shake.z -= this.shake.z * decay;
      this.shake.y -= this.shake.y * decay;
      this.slide = Math.max(0, this.slide - dt * 9);
      // Leuchtspuren ausblenden (nach ~220 ms verschwunden)
      if (this.tracers.length > 0) {
        this.tracers = this.tracers.filter((t) => (t.life -= dt * 4.5) > 0);
      }

      this.sendInputIfDue(dt);
      this.hud.setAiming(this.input.aiming === true);
      this.render(dt, now);
      this.trackFrameRate(dt, now);
    }

    /**
     * Misst die Bildzeit und passt (mit Hysterese) die Renderauflösung an,
     * damit schwächere Geräte flüssig bleiben.
     */
    trackFrameRate(dt, now) {
      this.frameSamples.push(dt * 1000);
      if (this.frameSamples.length > 90) this.frameSamples.shift();
      this.qualityTimer += dt;
      if (this.qualityTimer < 2 || this.frameSamples.length < 30) return;
      this.qualityTimer = 0;

      const sorted = [...this.frameSamples].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      this.renderer.autoAdjustQuality(median);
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
        {
          forward: state.forward,
          strafe: state.strafe,
          sprint: state.sprint,
          aim: state.aim === true,
          yaw: state.yaw,
        },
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
            this.slide = 1;
            this.recoil = weapon.id === 2 ? 22 : weapon.id === 1 ? 8 : 12;
            this.audio.shot(weapon.id, 1);
            this.addShake(weapon.id === 2 ? 0.028 : weapon.id === 1 ? 0.009 : 0.014, 0.16);
            this.spawnShotEffects(self, weapon);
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
        aim: state.aim === true,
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
        // Bewegung erkennt man an der Änderung zwischen zwei Samples
        const last = entry.buffer[entry.buffer.length - 1];
        const prev = entry.buffer[entry.buffer.length - 2];
        const moving = last && prev ? Math.hypot(last.x - prev.x, last.z - prev.z) > 0.02 : false;

        visiblePlayers.push({
          id: entry.id,
          name: entry.name,
          color: entry.color,
          hp: entry.hp,
          maxHp: entry.maxHp,
          bot: entry.bot,
          protected: entry.protected,
          alive: entry.alive,
          weapon: entry.weapon | 0,
          moving,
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
        loot: this.loot,
        tracers: this.tracers,
        weapon: this.localWeapon,
        flash: this.flash,
        recoil: this.recoil,
        slide: this.slide,
        walkPhase: this.walkPhase,
        time: this.time,
        shake: this.shake,
        particles: this.particles ? this.particles.items : null,
        selfId: this.selfId,
        aim: this.input.aiming === true,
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
