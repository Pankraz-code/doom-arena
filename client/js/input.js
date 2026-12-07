/**
 * client/js/input.js
 * -----------------------------------------------------------------------------
 * Eingaben für Desktop und Touch – beide Wege laufen in denselben Zustand:
 *
 *   Desktop                        Touch
 *   ---------------------------    ----------------------------------------
 *   W A S D         laufen         Joystick links      laufen
 *   Pfeil links/rechts  umsehen    Wischen rechts      umsehen
 *   Pfeil hoch/runter   (optional blicken)
 *   Enter           schießen       Feuer-Button        schießen
 *   1 / 2 / 3       Waffe          Buttons 1/2/3       Waffe
 *   R               nachladen      Nachlade-Button     nachladen
 *   Maus            Klick ins Bild übernimmt die Maus (unbegrenztes Drehen,
 *                   nichts läuft nach); Esc gibt sie wieder frei
 *   Shift           sprinten
 *
 * Die Touch-Steuerung wird automatisch aktiviert, wenn kein Keyboard bzw. kein
 * präziser Zeiger erkannt wird. Sobald eine echte Taste gedrückt wird, schaltet
 * die Steuerung automatisch auf Desktop um (und zurück per Button).
 */
(function (root) {
  'use strict';

  const TURN_SPEED = 2.7; // Radiant/Sekunde bei Pfeiltasten
  // Maus: freies Umsehen ohne Pointer Lock. Es zählt nur die Bewegung des
  // Zeigers (Delta), der Zeiger selbst bleibt normal – niemand muss in das
  // Spielfeld klicken, um die Maus zu benutzen.
  // Etwas flotter als früher, damit eine Mausbewegung quer über den
  // Bildschirm ungefähr eine halbe Drehung schafft.
  const MOUSE_SENS = 0.0032; // Radiant pro Pixel waagerecht
  const MOUSE_SENS_Y = 0.75; // Neigung etwas träger als Drehen

  // Blickneigung: bis fast senkrecht nach oben/unten (nur Optik).
  const MAX_PITCH = 1.15;
  const PITCH_KEY_SPEED = 1.6; // Radiant/Sekunde bei Pfeil hoch/runter

  class Input {
    /**
     * @param {HTMLCanvasElement} canvas
     * @param {{isTouchDevice:Function, onWeapon:Function, onReload:Function,
     *          onTouchModeChange:Function, onFirstInput:Function}} opts
     */
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.opts = opts;

      this.yaw = 0;
      this.pitch = 0;
      this.fire = false;
      // Zielen: Rechtsklick (Desktop) oder Zielknopf (Touch), gehalten.
      this.aiming = false;
      this.keys = new Set();
      this.joystick = { x: 0, y: 0, active: false };
      this.touchMode = false;
      this.pointerLocked = false;
      this.mouseLookEnabled = false;
      // Letzte Zeigerposition (nur für die Delta-Berechnung nötig).
      this.lastMouseX = null;
      this.lastMouseY = null;

      // Manuelle Umschaltung durch den Nutzer (null = automatisch)
      this.touchOverride = null;

      this.joystickEl = null;
      this.joystickKnob = null;
      this.aimBtn = null;
      this.fireBtn = null;
      this.lookZoneEl = null;
      this.touchRoot = null;

      this.attach();
      this.applyTouchMode(this.detectTouch(), true);
    }

    // -------------------------------------------------------------- Erkennung --

    /** Grobe Erkennung: kein präziser Zeiger bzw. Touchscreen vorhanden? */
    detectTouch() {
      const coarse = root.matchMedia && root.matchMedia('(pointer: coarse)').matches;
      const fine = root.matchMedia && root.matchMedia('(any-pointer: fine)').matches;
      const touchPoints = navigator.maxTouchPoints || 0;
      if (coarse && !fine) return true;
      if (coarse) return true;
      return touchPoints > 0 && !fine;
    }

    /** Setzt den Modus (true = Touch-UI) und informiert die UI. */
    applyTouchMode(useTouch, silent = false) {
      const next = this.touchOverride === null ? useTouch : this.touchOverride;
      if (next === this.touchMode && !silent) return;
      this.touchMode = next;
      if (this.opts.onTouchModeChange) this.opts.onTouchModeChange(next);
    }

    /** Vom UI-Button aufgerufen: Modus fest umschalten. */
    toggleTouchMode() {
      this.touchOverride = !this.touchMode;
      this.touchMode = this.touchOverride;
      if (this.opts.onTouchModeChange) this.opts.onTouchModeChange(this.touchMode);
      return this.touchMode;
    }

    /** DOM-Elemente der Touch-Steuerung registrieren. */
    bindTouchElements({ root: touchRoot, joystick, knob, lookZone, base }) {
      this.touchRoot = touchRoot;
      this.joystickEl = joystick;
      this.joystickBaseEl = base || joystick;
      this.joystickKnob = knob;
      this.lookZoneEl = lookZone;
      this.attachTouch();
    }

    // ------------------------------------------------------------- Zuhörer ----

    attach() {
      const firstInput = () => {
        if (this.opts.onFirstInput) this.opts.onFirstInput();
      };

      root.addEventListener(
        'keydown',
        (e) => {
          firstInput();

          // Namen eintippen (oder eine andere Eingabe im Menü) darf das Spiel
          // nicht steuern und auch nicht die Touch-Steuerung abschalten – auf
          // Smartphones erzeugt die Bildschirmtastatur genau dieselben Events.
          const target = e.target;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
            return;
          }

          const code = e.code;

          // Bei gehaltenen Tasten Scrollen verhindern (Pfeiltasten, Leertaste)
          if (
            ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter', 'Tab'].includes(code)
          ) {
            e.preventDefault();
          }

          // Echte Tastatur erkannt → Touch-UI ausschalten, solange der Nutzer
          // die Steuerung nicht selbst umgestellt hat.
          if (this.touchMode && this.touchOverride === null) this.applyTouchMode(false);

          this.keys.add(code);

          if (code === 'Digit1') this.selectWeapon(0);
          if (code === 'Digit2') this.selectWeapon(1);
          if (code === 'Digit3') this.selectWeapon(2);
          if (code === 'KeyR') this.requestReload();
          if (code === 'Enter' || code === 'NumpadEnter') this.fire = true;
        },
        { passive: false }
      );

      root.addEventListener('keyup', (e) => {
        this.keys.delete(e.code);
        if (e.code === 'Enter' || e.code === 'NumpadEnter') this.fire = false;
      });

      // Fokusverlust: alle Tasten loslassen, sonst "klemmt" die Bewegung.
      root.addEventListener('blur', () => {
        this.keys.clear();
        this.fire = false;
        this.joystick = { x: 0, y: 0, active: false };
      });

      // --- Maus: Klick ins Bild übernimmt die Maus --------------------------
      // Der erste Klick ins Spielfeld fordert den Pointer Lock an (nur so
      // erlaubt der Browser unbegrenztes Drehen). Davor und nach Esc dreht die
      // Sicht weiterhin über die bloße Mausbewegung – nur eben bis zum Rand.
      this.canvas.addEventListener('mousedown', (e) => {
        firstInput();
        if (this.touchMode) return;

        // Klick ins Bild = Maus übernehmen (Nutzer-Geste des Browsers).
        if (!this.pointerLocked) this.requestMouseCapture();

        // Rechtsklick = zielen (Kimme und Korn).
        if (e.button === 2) {
          this.setAiming(true);
          return;
        }
        if (e.button === 0) this.fire = true;
      });

      root.addEventListener('mouseup', (e) => {
        if (e.button === 0) this.fire = false;
        if (e.button === 2) this.setAiming(false);
      });

      // Fenster/Zeiger verloren → nicht "für immer" zielen.
      root.addEventListener('blur', () => {
        this.setAiming(false);
        this.fire = false;
      });

      this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

      document.addEventListener('pointerlockchange', () => {
        // Nur noch zur Sicherheit: Das Spiel fordert selbst keinen Pointer Lock
        // an, aber falls das Fenster (z. B. per Esc) einen freigibt, dürfen
        // Zielen/Feuer nicht hängen bleiben.
        this.pointerLocked = document.pointerLockElement === this.canvas;
        if (!this.pointerLocked) {
          this.setAiming(false);
          this.fire = false;
        }
      });

      root.addEventListener('mousemove', (e) => {
        if (this.touchMode) return;

        let dx = e.movementX || 0;
        let dy = e.movementY || 0;
        if (dx === 0 && dy === 0 && this.lastMouseX != null) {
          // Synthetische oder sehr alte Events ohne movementX/Y
          dx = e.clientX - this.lastMouseX;
          dy = e.clientY - this.lastMouseY;
        }
        this.lastMouseX = e.clientX;
        this.lastMouseY = e.clientY;
        if (dx === 0 && dy === 0) return;
        this.lookBy(dx, dy);
      });

      // Erstes echtes Touch-Event → Touch-UI zeigen (z. B. Convertible-Notebook)
      root.addEventListener(
        'touchstart',
        () => {
          firstInput();
          if (this.touchOverride === null) this.applyTouchMode(true);
        },
        { passive: true }
      );
    }

    /** Touch-Joystick, Wisch-Umsehen und Buttons. */
    attachTouch() {
      if (!this.joystickEl) return;

      // Ursprung ist die sichtbare Joystick-Scheibe, damit die Bewegung genau
      // der Anzeige entspricht (nicht die Mitte der größeren Touch-Fläche).
      const origin = () => {
        const rect = this.joystickBaseEl.getBoundingClientRect();
        const size = rect.width || 120;
        return {
          cx: rect.left + rect.width / 2,
          cy: rect.top + rect.height / 2,
          r: size / 2 || 60,
        };
      };

      const updateJoystick = (clientX, clientY) => {
        const { cx, cy, r } = origin();
        let dx = clientX - cx;
        let dy = clientY - cy;
        const len = Math.hypot(dx, dy);
        if (len > r) {
          dx = (dx / len) * r;
          dy = (dy / len) * r;
        }
        this.joystick.x = dx / r;
        this.joystick.y = dy / r;
        this.joystick.active = true;
        if (this.joystickKnob) {
          this.joystickKnob.style.transform = `translate(${dx}px, ${dy}px)`;
        }
      };

      const endJoystick = () => {
        this.joystick = { x: 0, y: 0, active: false };
        if (this.joystickKnob) this.joystickKnob.style.transform = 'translate(0px, 0px)';
      };

      let stickPointer = null;
      this.joystickEl.addEventListener('pointerdown', (e) => {
        stickPointer = e.pointerId;
        try { this.joystickEl.setPointerCapture(e.pointerId); } catch { /* synthetische Events */ }
        updateJoystick(e.clientX, e.clientY);
        e.preventDefault();
      });
      this.joystickEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== stickPointer) return;
        updateJoystick(e.clientX, e.clientY);
      });
      const stopStick = (e) => {
        if (stickPointer !== null && e.pointerId !== stickPointer) return;
        stickPointer = null;
        endJoystick();
      };
      this.joystickEl.addEventListener('pointerup', stopStick);
      this.joystickEl.addEventListener('pointercancel', stopStick);

      // Wischen auf der rechten Hälfte = umsehen
      if (this.lookZoneEl) {
        let lookPointer = null;
        let lastX = 0;
        let lastY = 0;

        this.lookZoneEl.addEventListener('pointerdown', (e) => {
          lookPointer = e.pointerId;
          lastX = e.clientX;
          lastY = e.clientY;
          try { this.lookZoneEl.setPointerCapture(e.pointerId); } catch { /* synthetische Events */ }
        });

        this.lookZoneEl.addEventListener('pointermove', (e) => {
          if (e.pointerId !== lookPointer) return;
          const dx = e.clientX - lastX;
          const dy = e.clientY - lastY;
          lastX = e.clientX;
          lastY = e.clientY;
          // Ein Wisch über die halbe Bildschirmbreite dreht ca. 180°.
          this.yaw += (dx / (root.innerWidth * 0.55)) * Math.PI;
          this.pitch -= (dy / (root.innerHeight * 0.9)) * Math.PI * 0.35;
          this.clampPitch();
        });

        const endLook = (e) => {
          if (lookPointer !== null && e.pointerId !== lookPointer) return;
          lookPointer = null;
        };
        this.lookZoneEl.addEventListener('pointerup', endLook);
        this.lookZoneEl.addEventListener('pointercancel', endLook);
      }
    }

    clampPitch() {
      if (this.pitch > MAX_PITCH) this.pitch = MAX_PITCH;
      if (this.pitch < -MAX_PITCH) this.pitch = -MAX_PITCH;
    }

    /**
     * Zielen (Kimme und Korn) setzen – auch für den Touch-Schalter, damit der
     * Knopf seinen Zustand anzeigt.
     */
    setAiming(on) {
      this.aiming = on === true;
      if (this.aimBtn) {
        this.aimBtn.classList.toggle('pressed', this.aiming);
        this.aimBtn.setAttribute('aria-pressed', this.aiming ? 'true' : 'false');
      }
    }

    selectWeapon(index) {
      if (this.opts.onWeapon) this.opts.onWeapon(index);
    }

    requestReload() {
      if (this.opts.onReload) this.opts.onReload();
    }

    /**
     * Joystick/Buttons verbinden (Feuer- und Waffenbuttons der Touch-UI).
     * @param {{fire:HTMLElement, reload:HTMLElement, weapons:HTMLElement[]}} els
     */
    bindTouchButtons(els) {
      if (els.fire) {
        this.fireBtn = els.fire;
        // Dauerfeuer: Solange der Finger auf FEUER liegt, bleibt "feuern"
        // gesetzt – der Server begrenzt nur über die Feuerrate der Waffe.
        // setPointerCapture hält den Finger am Knopf, auch wenn er minimal
        // verrutscht (wichtig auf iPad/Safari, sonst bricht das Feuer ab).
        const start = (e) => {
          e.preventDefault();
          try {
            els.fire.setPointerCapture(e.pointerId);
          } catch {
            /* synthetische Events haben keinen echten Zeiger */
          }
          this.fire = true;
          els.fire.classList.add('pressed');
        };
        const stop = (e) => {
          if (e) e.preventDefault();
          this.fire = false;
          els.fire.classList.remove('pressed');
        };
        els.fire.addEventListener('pointerdown', start);
        els.fire.addEventListener('pointerup', stop);
        els.fire.addEventListener('pointercancel', stop);
        els.fire.addEventListener('lostpointercapture', stop);
      }
      if (els.reload) {
        els.reload.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this.requestReload();
        });
      }
      // Touch: Zielknopf ist ein SCHALTER – einmal tippen = zielen an,
      // nochmal tippen = aus. So bleibt eine Hand frei zum Feuern und
      // Umsehen, während Kimme und Korn aktiv sind.
      if (els.aim) {
        this.aimBtn = els.aim;
        els.aim.setAttribute('aria-pressed', 'false');
        els.aim.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this.setAiming(!this.aiming);
        });
      }
      for (const btn of els.weapons || []) {
        btn.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          this.selectWeapon(Number(btn.dataset.weapon));
        });
      }
    }

    // ---------------------------------------------------------- Zustand ------

    /**
     * Blickrichtung um eine Mausbewegung weiterdrehen.
     * Maus nach rechts = nach rechts sehen, Maus nach oben = nach oben sehen.
     * @param {number} dx Pixel waagerecht, @param {number} dy Pixel senkrecht
     */
    lookBy(dx, dy) {
      this.yaw += dx * MOUSE_SENS;
      this.pitch -= dy * MOUSE_SENS * MOUSE_SENS_Y;
      this.clampPitch();
    }

    /** Aktuelle Blickrichtung für Pfeiltasten fortschreiben. */
    update(dt) {
      let turn = 0;
      if (this.keys.has('ArrowLeft')) turn -= 1;
      if (this.keys.has('ArrowRight')) turn += 1;
      if (turn !== 0) this.yaw += turn * TURN_SPEED * dt;

      // Pfeil hoch = nach oben sehen, Pfeil runter = nach unten sehen.
      let look = 0;
      if (this.keys.has('ArrowUp')) look += 1;
      if (this.keys.has('ArrowDown')) look -= 1;
      if (look !== 0) {
        this.pitch += look * dt * PITCH_KEY_SPEED;
        this.clampPitch();
      }
    }

    /** Eingabezustand für Physik und Netzwerk. */
    getState() {
      let forward = 0;
      let strafe = 0;

      if (this.keys.has('KeyW')) forward += 1;
      if (this.keys.has('KeyS')) forward -= 1;
      if (this.keys.has('KeyD')) strafe += 1;
      if (this.keys.has('KeyA')) strafe -= 1;

      // Joystick additiv (falls beides gleichzeitig benutzt wird)
      if (this.joystick.active) {
        forward -= this.joystick.y; // oben = vorwärts
        strafe += this.joystick.x;
      }

      forward = Math.max(-1, Math.min(1, forward));
      strafe = Math.max(-1, Math.min(1, strafe));

      return {
        forward,
        strafe,
        sprint: !this.aiming && (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')),
        yaw: this.yaw,
        pitch: this.pitch,
        fire: this.fire,
        aim: this.aiming,
      };
    }

    /**
     * Maus für das Spiel übernehmen (Pointer Lock).
     *
     * Muss aus einer echten Nutzer-Geste heraus aufgerufen werden (Klick ins
     * Spielfeld). Danach dreht die Maus unbegrenzt weiter, auch wenn der Zeiger
     * an den Bildrand stößt, und nichts läuft von selbst nach.
     *
     * @returns {Promise<boolean>} true, wenn die Maus übernommen wurde
     */
    requestMouseCapture() {
      const canvas = this.canvas;
      if (!canvas || this.touchMode || !canvas.requestPointerLock) return Promise.resolve(false);
      if (document.pointerLockElement === canvas) return Promise.resolve(true);
      try {
        const result = canvas.requestPointerLock();
        if (result && typeof result.then === 'function') {
          return result.then(
            () => document.pointerLockElement === canvas,
            () => false
          );
        }
      } catch {
        return Promise.resolve(false);
      }
      return Promise.resolve(true);
    }

    /** Mauszeiger freigeben (z. B. bei Spielende oder Menü). */
    releasePointer() {
      if (document.exitPointerLock) document.exitPointerLock();
      this.pointerLocked = false;
      this.lastMouseX = null;
      this.lastMouseY = null;
      // Nicht "klemmend" weiterzielen oder feuern, wenn das Menü aufgeht.
      this.setAiming(false);
      this.fire = false;
      if (this.fireBtn) this.fireBtn.classList.remove('pressed');
    }
  }

  root.Input = Input;
})(typeof self !== 'undefined' ? self : this);
