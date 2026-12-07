/**
 * client/js/hud.js
 * -----------------------------------------------------------------------------
 * Alles, was als 2D-Oberfläche über der 3D-Ansicht liegt: Gesundheit,
 * Munition, Waffenleiste mit Icons, Score-Liste, Killfeed, Treffer-Feedback,
 * Respawn-Anzeige, Statusmeldungen und Touch-UI.
 *
 * Reines DOM – dadurch bleibt der Renderer schlank und die Anzeige ist auf
 * jedem Bildschirm gestochen scharf.
 */
(function (root) {
  'use strict';

  const ARENA = root.ARENA || (root.ARENA = {});
  const WEAPONS = ARENA.WEAPONS;

  /** Einfache SVG-Silhouetten der drei Waffen (kein externes Icon-Set nötig). */
  const WEAPON_ICONS = [
    // Pistole
    '<svg viewBox="0 0 40 24" aria-hidden="true"><path d="M9 5h17l1 4h7v3h-7l-1 3h-5l-2-3H9z"/><path d="M11 14h7l-2 9h-5z"/></svg>',
    // Sturmgewehr
    '<svg viewBox="0 0 40 24" aria-hidden="true"><path d="M3 9h26v4H3z"/><path d="M29 7h9v3h-9z"/><path d="M14 13h5l-2 8h-4z"/><path d="M5 13h7v6H5z"/><path d="M20 6h8v3h-8z"/></svg>',
    // Schrotflinte
    '<svg viewBox="0 0 40 24" aria-hidden="true"><path d="M10 6h28v4H10z"/><path d="M10 11h28v4H10z"/><path d="M2 9h9v8H2z"/><path d="M22 15h8v2h-8z"/></svg>',
  ];

  const WEAPON_SHORT = WEAPONS.map((w) => w.short);

  class Hud {
    constructor({ audio, onTouchToggle } = {}) {
      this.audio = audio;
      this.onTouchToggle = onTouchToggle;

      this.el = {
        hud: document.getElementById('hud'),
        hpValue: document.getElementById('hpValue'),
        hpBar: document.getElementById('hpBar'),
        chips: document.getElementById('statusChips'),
        weaponName: document.getElementById('weaponName'),
        ammoMag: document.getElementById('ammoMag'),
        ammoReserve: document.getElementById('ammoReserve'),
        slots: Array.from(document.querySelectorAll('#weaponSlots .slot')),
        scoreList: document.getElementById('scoreList'),
        playerCount: document.getElementById('playerCount'),
        killfeed: document.getElementById('killfeed'),
        crosshair: document.getElementById('crosshair'),
        damageDirection: document.getElementById('damageDirection'),
        hitmarker: document.getElementById('hitmarker'),
        damageFlash: document.getElementById('damageFlash'),
        toastArea: document.getElementById('toastArea'),
        respawnOverlay: document.getElementById('respawnOverlay'),
        respawnCount: document.getElementById('respawnCount'),
        respawnKiller: document.getElementById('respawnKiller'),
        pingValue: document.getElementById('pingValue'),
        touchLayer: document.getElementById('touchLayer'),
        statusBanner: document.getElementById('statusBanner'),
        errorOverlay: document.getElementById('errorOverlay'),
        errorTitle: document.getElementById('errorTitle'),
        errorText: document.getElementById('errorText'),
        menu: document.getElementById('menu'),
        menuStatus: document.getElementById('menuStatus'),
        joinBtn: document.getElementById('joinBtn'),
        playerName: document.getElementById('playerName'),
        btnMute: document.getElementById('btnMute'),
        btnTouchToggle: document.getElementById('btnTouchToggle'),
        btnTouchToggleMenu: document.getElementById('btnTouchToggleMenu'),
        retryBtn: document.getElementById('retryBtn'),
        backToMenuBtn: document.getElementById('backToMenuBtn'),
        touchWeapons: Array.from(document.querySelectorAll('#touchLayer .wbtn')),
      };

      this.lastScoreKey = '';
      this.hitTimer = null;
      this.damageTimer = null;
      this.lastWeapon = -1;
      this.lastAmmoKey = '';
      this.lastHpRatio = -1;
      this.lastChipKey = '';

      this.injectIcons();
      this.bindButtons();
    }

    /** Waffen-Icons in HUD-Leiste und Touch-Leiste einsetzen. */
    injectIcons() {
      for (const node of document.querySelectorAll('.wicon')) {
        const index = Number(node.dataset.icon);
        node.innerHTML = WEAPON_ICONS[index] || WEAPON_ICONS[0];
      }
    }

    bindButtons() {
      for (const slot of this.el.slots) {
        slot.addEventListener('click', () => {
          if (this.onWeaponClick) this.onWeaponClick(Number(slot.dataset.weapon));
        });
      }
      if (this.el.btnMute) {
        this.el.btnMute.addEventListener('click', () => this.toggleMute());
      }
      if (this.el.btnTouchToggle) {
        this.el.btnTouchToggle.addEventListener('click', () => this.onTouchToggle && this.onTouchToggle());
      }
      if (this.el.btnTouchToggleMenu) {
        this.el.btnTouchToggleMenu.addEventListener('click', () => this.onTouchToggle && this.onTouchToggle());
      }
    }

    toggleMute() {
      if (!this.audio) return;
      const next = !this.audio.muted;
      this.audio.setMuted(next);
      if (this.el.btnMute) this.el.btnMute.textContent = next ? '🔇' : '🔊';
      this.setStatus(next ? 'Ton aus' : 'Ton an', 1300);
    }

    // ------------------------------------------------------------- Sichtbarkeit

    showGame() {
      this.el.menu.classList.add('hidden');
      document.body.classList.add('playing');
      this.el.hud.classList.remove('hidden');
      this.el.hud.setAttribute('aria-hidden', 'false');
    }

    showMenu() {
      document.body.classList.remove('playing');
      this.el.menu.classList.remove('hidden');
      this.el.hud.classList.add('hidden');
      this.el.hud.setAttribute('aria-hidden', 'true');
      this.el.respawnOverlay.classList.add('hidden');
      this.hideError();
    }

    setTouchVisible(visible) {
      this.el.touchLayer.classList.toggle('hidden', !visible);
      this.el.touchLayer.setAttribute('aria-hidden', visible ? 'false' : 'true');
      // Touch-Modus ordnet das HUD neu an (Munition oben, Steuerknopf frei)
      this.el.hud.classList.toggle('touch-mode', visible);
    }

    // -------------------------------------------------------------- Spielwerte

    /**
     * HUD aus einem Snapshot aktualisieren.
     * @param {object} snapshot Server-Snapshot
     * @param {number} selfId eigene Spieler-ID
     * @param {number} localWeapon lokal gewählte Waffe
     */
    update(snapshot, selfId, localWeapon) {
      const you = snapshot.you;
      if (!you) return;
      const players = snapshot.players || [];

      // --- Gesundheit ------------------------------------------------------
      const hp = Math.max(0, Math.round(you.hp || 0));
      const maxHp = (window.ARENA && window.ARENA.CONFIG ? window.ARENA.CONFIG.PLAYER.maxHealth : 200);
      const ratio = Math.max(0, Math.min(1, hp / maxHp));
      if (hp !== this.lastHpRatio) {
        this.el.hpValue.textContent = String(hp);
        this.el.hpBar.style.width = `${ratio * 100}%`;
        this.el.hpBar.style.backgroundColor =
          ratio > 0.5 ? 'var(--hp)' : ratio > 0.22 ? 'var(--hp-mid)' : 'var(--hp-low)';
        this.lastHpRatio = hp;
      }

      // --- Waffe & Munition (angezeigte Waffe = lokal gewählte) ------------
      const weaponIndex = Number.isInteger(localWeapon) ? localWeapon : you.weapon;
      const weapon = WEAPONS[weaponIndex] || WEAPONS[0];
      const mag = you.mags ? you.mags[weaponIndex] : weapon.magSize;
      const reserve = you.reserves ? you.reserves[weaponIndex] : weapon.reserveStart;

      const ammoKey = `${weaponIndex}:${mag}:${reserve}`;
      if (ammoKey !== this.lastAmmoKey) {
        this.el.weaponName.textContent = weapon.name;
        this.el.ammoMag.textContent = mag < 0 ? '–' : String(mag);
        this.el.ammoReserve.textContent = reserve < 0 ? '∞' : String(reserve);
        this.lastAmmoKey = ammoKey;
      }

      if (weaponIndex !== this.lastWeapon) {
        for (const slot of this.el.slots) {
          slot.classList.toggle('active', Number(slot.dataset.weapon) === weaponIndex);
        }
        for (const btn of this.el.touchWeapons) {
          btn.classList.toggle('active', Number(btn.dataset.weapon) === weaponIndex);
        }
        this.lastWeapon = weaponIndex;
      }
      // Knappe Munition kennzeichnen
      for (const slot of this.el.slots) {
        const idx = Number(slot.dataset.weapon);
        const r = you.reserves ? you.reserves[idx] : -1;
        const m = you.mags ? you.mags[idx] : 1;
        slot.classList.toggle('empty', r === 0 && m === 0);
      }

      // --- Status-Chips ----------------------------------------------------
      const chips = [];
      if (you.reloadIn > 0) chips.push('<span class="warn">NACHLADEN</span>');
      if (you.protected) chips.push('<span>SPAWN-SCHUTZ</span>');
      if (!you.alive) chips.push('<span class="warn">AUSGESCHALTET</span>');
      const chipKey = chips.join('');
      if (chipKey !== this.lastChipKey) {
        this.el.chips.innerHTML = chipKey;
        this.lastChipKey = chipKey;
      }

      // --- Score-Liste -----------------------------------------------------
      this.renderScoreboard(players, selfId);

      // --- Respawn-Anzeige -------------------------------------------------
      if (!you.alive) {
        const seconds = Math.max(0, (you.respawnIn || 0) / 1000);
        this.el.respawnOverlay.classList.remove('hidden');
        this.el.respawnCount.textContent = seconds.toFixed(1);
      } else if (!this.el.respawnOverlay.classList.contains('hidden')) {
        this.el.respawnOverlay.classList.add('hidden');
        this.el.respawnKiller.textContent = '';
      }
    }

    renderScoreboard(players, selfId) {
      // Server-Bots spielen mit, tauchen in der Bestenliste aber nicht auf –
      // dort stehen nur echte Spieler.
      const humans = players.filter((p) => !p.bot);
      const sorted = [...humans].sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.kills !== a.kills) return b.kills - a.kills;
        return a.name.localeCompare(b.name);
      });

      const key = sorted.map((p) => `${p.id}:${p.score}:${p.kills}:${p.hp}:${p.alive}`).join('|');
      this.el.playerCount.textContent = `${humans.length}/12`;
      if (key === this.lastScoreKey) return;
      this.lastScoreKey = key;

      let html = '';
      sorted.forEach((p, i) => {
        const classes = [p.id === selfId ? 'me' : '', p.alive ? '' : 'dead'].filter(Boolean).join(' ');
        html +=
          `<li class="${classes}">` +
          `<span class="rank">${i + 1}</span>` +
          `<span class="pname" style="color:${p.color || '#fff'}">${escapeHtml(p.name)}</span>` +
          `<span class="pscore">${p.score}</span>` +
          `</li>`;
      });
      this.el.scoreList.innerHTML = html;
    }

    // ---------------------------------------------------------------- Effekte

    /** Trefferbestätigung: Fadenkreuz aufblitzen lassen. */
    flashHit(killed) {
      const marker = this.el.hitmarker;
      marker.classList.remove('show');
      // Reflow erzwingt den Neustart der Animation
      void marker.offsetWidth;
      marker.classList.add('show');
      marker.style.filter = killed
        ? 'drop-shadow(0 0 6px rgba(255,60,40,1))'
        : 'drop-shadow(0 0 4px rgba(255,255,255,0.9))';

      this.el.crosshair.classList.add('hit');
      clearTimeout(this.hitTimer);
      this.hitTimer = setTimeout(() => this.el.crosshair.classList.remove('hit'), 140);
    }

    /** Roter Bildschirmrand bei eigenem Schaden. */
    flashDamage() {
      const flash = this.el.damageFlash;
      flash.classList.add('show');
      clearTimeout(this.damageTimer);
      this.damageTimer = setTimeout(() => flash.classList.remove('show'), 90);
    }

    /** Kurze Einblendung (z. B. Munition aufgesammelt). */
    addToast(text, ms = 1600) {
      const el = document.createElement('div');
      el.className = 'toast';
      el.textContent = text;
      this.el.toastArea.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.35s ease';
        setTimeout(() => el.remove(), 380);
      }, ms);
      // Nicht mehr als vier Meldungen gleichzeitig stapeln.
      while (this.el.toastArea.children.length > 4) this.el.toastArea.firstChild.remove();
    }

    /** Killfeed-Eintrag (Abschussmeldung). */
    addKill(event, selfId, playersById) {
      const killerName = event.killer || 'Welt';
      const killerColor = playersById.get(event.killerId)?.color || '#ff8a3d';
      const victimColor = playersById.get(event.victimId)?.color || '#8d9aab';
      const weaponLabel = event.weapon >= 0 ? WEAPON_SHORT[event.weapon] || '' : '';

      const el = document.createElement('div');
      el.className = 'entry';
      el.innerHTML =
        `<span style="color:${killerColor};font-weight:600">${escapeHtml(killerName)}</span>` +
        `<span class="kw">${weaponLabel}</span>` +
        `<span style="color:${victimColor}">${escapeHtml(event.victim || '')}</span>`;

      if (event.killerId === selfId) el.style.borderLeftColor = '#ff4b3a';
      this.el.killfeed.appendChild(el);
      while (this.el.killfeed.children.length > 5) this.el.killfeed.firstChild.remove();

      setTimeout(() => {
        el.classList.add('fade');
        setTimeout(() => el.remove(), 450);
      }, 5200);
    }

    /** Fadenkreuz beim Zielen enger/heller machen. */
    setAiming(active) {
      const on = active === true;
      if (on === this.aimingState) return;
      this.aimingState = on;
      if (this.el.crosshair) this.el.crosshair.classList.toggle('aiming', on);
    }

    /**
     * Zeigt an, aus welcher Richtung der Treffer kam.
     * @param {number} angleDeg 0 = von vorne, 90 = von rechts, 180 = von hinten
     */
    showDamageFrom(angleDeg) {
      const el = this.el.damageDirection;
      if (!el) return;
      const value = Number.isFinite(angleDeg) ? angleDeg : 0;
      const arc = el.firstElementChild;
      if (arc) arc.style.transform = `rotate(${value.toFixed(1)}deg)`;
      el.classList.add('show');
      clearTimeout(this.damageDirTimer);
      this.damageDirTimer = setTimeout(() => el.classList.remove('show'), 950);
    }

    setRespawnKiller(name) {
      this.el.respawnKiller.textContent = name ? `Getötet von ${name}` : '';
    }

    setPing(ms) {
      if (ms === null || ms === undefined) {
        this.el.pingValue.textContent = '–';
        return;
      }
      this.el.pingValue.textContent = String(Math.round(ms));
      this.el.pingValue.style.color = ms < 80 ? 'var(--hp)' : ms < 160 ? 'var(--hp-mid)' : '#ff8b7a';
    }

    // ------------------------------------------------------------- Meldungen

    setStatus(text, ms = 0) {
      const banner = this.el.statusBanner;
      banner.textContent = text;
      banner.classList.remove('hidden');
      banner.classList.remove('error');
      clearTimeout(this.statusTimer);
      if (ms > 0) {
        this.statusTimer = setTimeout(() => banner.classList.add('hidden'), ms);
      }
    }

    setMenuStatus(text) {
      if (this.el.menuStatus) this.el.menuStatus.textContent = text;
    }

    hideStatus() {
      this.el.statusBanner.classList.add('hidden');
    }

    showError(title, text, { retry = true, back = false } = {}) {
      // Fehlerfenster braucht einen sichtbaren Mauszeiger.
      document.body.classList.remove('playing');
      const overlay = this.el.errorOverlay;
      this.el.errorTitle.textContent = title;
      this.el.errorText.textContent = text;
      this.el.retryBtn.classList.toggle('hidden', !retry);
      this.el.backToMenuBtn.classList.toggle('hidden', !back);
      overlay.classList.remove('hidden');
      this.el.statusBanner.classList.add('hidden');
    }

    hideError() {
      this.el.errorOverlay.classList.add('hidden');
    }
  }

  /** HTML-Escaping für Spielernamen (Namen kommen vom Server). */
  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  root.Hud = Hud;
})(typeof self !== 'undefined' ? self : this);
