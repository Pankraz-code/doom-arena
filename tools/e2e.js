/**
 * tools/e2e.js
 * -----------------------------------------------------------------------------
 * End-to-End-Test im echten Browser (Headless Chrome/Edge über puppeteer-core).
 * Prüft Laden ohne Konsolenfehler, Beitritt, Bewegung, Umsehen, Schießen,
 * Waffenwechsel, gegenseitige Sichtbarkeit zweier Spieler und die komplette
 * Touch-Steuerung – und erzeugt die Screenshots für die README.
 *
 * Voraussetzungen:
 *   npm install
 *   npm i --no-save puppeteer-core        (nur für diesen Test)
 *   installierter Chrome oder Edge        (Pfad unten anpassen)
 *
 * Aufruf (der Server muss laufen: `npm start`):
 *   node tools/e2e.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

// Anpassen, falls der Browser woanders liegt (Chrome: .../chrome.exe).
const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

const URL = process.env.GAME_URL || 'http://localhost:3000';
const OUT_DIR = path.join(__dirname, '..', 'docs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const consoleErrors = [];

function executablePath() {
  const found = BROWSER_CANDIDATES.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Kein Chrome/Edge gefunden – Pfad in tools/e2e.js anpassen.');
  return found;
}

async function newPage(browser, viewport, label) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`[${label}] console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => consoleErrors.push(`[${label}] pageerror: ${err.message}`));
  page.on('requestfailed', (req) => {
    consoleErrors.push(`[${label}] requestfailed: ${req.url()} ${req.failure()?.errorText}`);
  });
  return page;
}

async function join(page, name) {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#menu');
  await page.click('#playerName', { clickCount: 3 });
  await page.type('#playerName', name);
  await page.click('#joinBtn');
  await page.waitForFunction('window.DOOM_ARENA && window.DOOM_ARENA.game.running === true', {
    timeout: 15000,
  });
  await sleep(700);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: executablePath(),
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });

  try {
    // ------------------------------------------------------------- Desktop ---
    const desktop = await newPage(browser, { width: 1280, height: 720 }, 'desktop');
    await desktop.bringToFront();
    await join(desktop, 'Alpha');

    results.joined = await desktop.evaluate(() => ({
      running: window.DOOM_ARENA.game.running,
      hudVisible: !document.getElementById('hud').classList.contains('hidden'),
      touchVisible: !document.getElementById('touchLayer').classList.contains('hidden'),
      players: window.DOOM_ARENA.game.players.size,
      weaponName: document.getElementById('weaponName').textContent,
      hp: document.getElementById('hpValue').textContent,
    }));

    // Wird überhaupt etwas gezeichnet? (Stichprobe im Canvas)
    results.canvasNotEmpty = await desktop.evaluate(() => {
      const c = document.getElementById('scene');
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4 * 97) {
        if (data[i] > 12 || data[i + 1] > 12 || data[i + 2] > 12) lit++;
      }
      return lit;
    });

    // Bewegung mit WASD (der Spieler kann an einer Wand stehen – dann drehen
    // wir uns und versuchen es erneut, statt den Test flackern zu lassen).
    let moved = 0;
    for (let attempt = 0; attempt < 4 && moved < 0.3; attempt++) {
      const before = await desktop.evaluate(() => ({
        x: window.DOOM_ARENA.game.self.x,
        z: window.DOOM_ARENA.game.self.z,
      }));
      await desktop.keyboard.down('KeyW');
      await sleep(600);
      await desktop.keyboard.up('KeyW');
      await sleep(150);
      const after = await desktop.evaluate(() => ({
        x: window.DOOM_ARENA.game.self.x,
        z: window.DOOM_ARENA.game.self.z,
      }));
      moved = Math.max(moved, Math.hypot(after.x - before.x, after.z - before.z));
      if (moved < 0.3) {
        // 90° weiterdrehen und erneut versuchen
        await desktop.keyboard.down('ArrowRight');
        await sleep(580);
        await desktop.keyboard.up('ArrowRight');
      }
    }
    results.moved = moved;

    // Umsehen mit Pfeiltasten
    const yawBeforeTurn = await desktop.evaluate(() => window.DOOM_ARENA.input.yaw);
    await desktop.keyboard.down('ArrowRight');
    await sleep(450);
    await desktop.keyboard.up('ArrowRight');
    results.turned = (await desktop.evaluate(() => window.DOOM_ARENA.input.yaw)) - yawBeforeTurn;

    // Schießen mit Enter (+ Mündungsfeuer und Ton prüfen)
    const ammoBefore = await desktop.evaluate(() => window.DOOM_ARENA.game.self.mags[0]);
    await desktop.keyboard.down('Enter');
    await sleep(90);
    results.muzzleFlash = await desktop.evaluate(() => window.DOOM_ARENA.game.flash > 0);
    await sleep(610);
    await desktop.keyboard.up('Enter');
    await sleep(250);
    results.ammoBefore = ammoBefore;
    results.ammoAfter = await desktop.evaluate(() => window.DOOM_ARENA.game.self.mags[0]);

    // Audio: nach der Nutzeraktion muss der Context bereit sein
    results.audio = await desktop.evaluate(() => {
      try {
        window.DOOM_ARENA.audio.shot(0, 1);
        window.DOOM_ARENA.audio.hit();
        return { ready: window.DOOM_ARENA.audio.ready, state: window.DOOM_ARENA.audio.ctx?.state };
      } catch (err) {
        return { error: String(err) };
      }
    });

    // Maus-Umsehen OHNE Pointer Lock: Die Maus dreht die Sicht direkt,
    // niemand muss vorher ins Bild klicken.
    results.mouseLook = await desktop.evaluate(() => {
      const input = window.DOOM_ARENA.input;
      const yaw0 = input.yaw;
      const pitch0 = input.pitch;
      const lockedBefore = !!document.pointerLockElement;
      window.dispatchEvent(new MouseEvent('mousemove', { movementX: 120, movementY: 0, bubbles: true, clientX: 400, clientY: 300 }));
      window.dispatchEvent(new MouseEvent('mousemove', { movementX: 0, movementY: -60, bubbles: true, clientX: 400, clientY: 240 }));
      return {
        delta: input.yaw - yaw0,
        pitchDelta: input.pitch - pitch0,
        locked: lockedBefore,
        lockedAfter: !!document.pointerLockElement,
      };
    });

    // Klick ins Bild = Maus übernommen, danach dreht sie unbegrenzt.
    await desktop.mouse.click(500, 320);
    await new Promise((r) => setTimeout(r, 400));
    results.mouseCapture = await desktop.evaluate(async () => {
      const locked = !!document.pointerLockElement;
      const input = window.DOOM_ARENA.input;
      const start = input.yaw;
      for (let i = 0; i < 40; i++) {
        window.dispatchEvent(new MouseEvent('mousemove', { movementX: 200, movementY: 0, bubbles: true }));
      }
      const gedreht = input.yaw - start;
      if (document.exitPointerLock) document.exitPointerLock();
      await new Promise((r) => setTimeout(r, 250));
      return { locked, gedreht, releasedAfterExit: !document.pointerLockElement };
    });

    // Drehen ist unbegrenzt: viele große Bewegungen ergeben mehrere Umdrehungen.
    results.turnUnlimited = await desktop.evaluate(() => {
      const input = window.DOOM_ARENA.input;
      const start = input.yaw;
      for (let i = 0; i < 40; i++) {
        window.dispatchEvent(new MouseEvent('mousemove', { movementX: 200, movementY: 0, bubbles: true }));
      }
      return input.yaw - start;
    });

    // Maus ruhig halten → die Sicht bleibt stehen (nichts dreht von selbst).
    results.mouseIdle = await desktop.evaluate(async () => {
      const input = window.DOOM_ARENA.input;
      const yaw0 = input.yaw;
      const pitch0 = input.pitch;
      for (let i = 0; i < 60; i++) input.update(1 / 60);
      await new Promise((r) => setTimeout(r, 150));
      return { yawDrift: Math.abs(input.yaw - yaw0), pitchDrift: Math.abs(input.pitch - pitch0) };
    });

    // Rechtsklick = zielen (Zoom + engeres Fadenkreuz)
    results.rightClickAim = await desktop.evaluate(async () => {
      const canvas = document.getElementById('scene');
      const input = window.DOOM_ARENA.input;
      canvas.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
      await new Promise((r) => setTimeout(r, 220));
      const down = {
        aiming: input.aiming,
        stateAim: input.getState().aim,
        crosshair: document.getElementById('crosshair').classList.contains('aiming'),
      };
      window.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      return { down, afterUp: { aiming: input.aiming, crosshair: document.getElementById('crosshair').classList.contains('aiming') } };
    });

    // Waffenwechsel 1/2/3
    await desktop.keyboard.press('Digit2');
    await sleep(300);
    results.weaponAfter2 = await desktop.evaluate(() => ({
      local: window.DOOM_ARENA.game.localWeapon,
      hud: document.getElementById('weaponName').textContent,
    }));
    await desktop.keyboard.press('Digit3');
    await sleep(300);
    results.weaponAfter3 = await desktop.evaluate(() => ({
      local: window.DOOM_ARENA.game.localWeapon,
      hud: document.getElementById('weaponName').textContent,
    }));
    await desktop.keyboard.press('Digit1');
    await sleep(300);
    await desktop.screenshot({ path: path.join(OUT_DIR, 'screenshot-desktop.png') });

    // -------------------------------------------------------------- Mobile ---
    const mobile = await newPage(
      browser,
      { width: 412, height: 892, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
      'mobile'
    );
    await mobile.bringToFront();
    await join(mobile, 'Beta');

    results.touchUi = await mobile.evaluate(() => ({
      touchVisible: !document.getElementById('touchLayer').classList.contains('hidden'),
      touchMode: window.DOOM_ARENA.input.touchMode,
      stickVisible: document.getElementById('stickZone').offsetWidth > 0,
      fireVisible: document.getElementById('btnFire').offsetWidth > 0,
    }));

    // Joystick (Pointer-Events wie auf dem Gerät)
    results.joystick = await mobile.evaluate(async () => {
      const zone = document.getElementById('stickZone');
      const base = document.querySelector('.stick-base').getBoundingClientRect();
      const cx = base.left + base.width / 2;
      const cy = base.top + base.height / 2;
      const opts = (x, y) => ({
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
      });
      zone.dispatchEvent(new PointerEvent('pointerdown', opts(cx, cy)));
      zone.dispatchEvent(new PointerEvent('pointermove', opts(cx, cy - 58)));
      const state = window.DOOM_ARENA.input.getState();
      const x0 = window.DOOM_ARENA.game.self.x;
      const z0 = window.DOOM_ARENA.game.self.z;
      await new Promise((r) => setTimeout(r, 600));
      const moved = Math.hypot(window.DOOM_ARENA.game.self.x - x0, window.DOOM_ARENA.game.self.z - z0);
      zone.dispatchEvent(new PointerEvent('pointerup', opts(cx, cy - 58)));
      return { forward: state.forward, moved, released: !window.DOOM_ARENA.input.joystick.active };
    });

    // Wisch-Umsehen auf der rechten Bildschirmhälfte
    results.swipe = await mobile.evaluate(async () => {
      const zone = document.getElementById('lookZone');
      const r = zone.getBoundingClientRect();
      const yaw0 = window.DOOM_ARENA.input.yaw;
      const opts = (x) => ({
        bubbles: true,
        cancelable: true,
        pointerId: 2,
        pointerType: 'touch',
        clientX: x,
        clientY: r.top + r.height / 2,
      });
      zone.dispatchEvent(new PointerEvent('pointerdown', opts(r.left + 30)));
      zone.dispatchEvent(new PointerEvent('pointermove', opts(r.left + 130)));
      zone.dispatchEvent(new PointerEvent('pointermove', opts(r.left + 230)));
      zone.dispatchEvent(new PointerEvent('pointerup', opts(r.left + 230)));
      await new Promise((res) => setTimeout(res, 60));
      return { delta: window.DOOM_ARENA.input.yaw - yaw0 };
    });

    // Zielknopf (halten = zielen)
    results.touchAim = await mobile.evaluate(async () => {
      const btn = document.getElementById('btnAim');
      const r = btn.getBoundingClientRect();
      const opts = { bubbles: true, cancelable: true, pointerId: 21, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      const tap = async () => {
        btn.dispatchEvent(new PointerEvent('pointerdown', opts));
        btn.dispatchEvent(new PointerEvent('pointerup', opts));
        await new Promise((res) => setTimeout(res, 220));
      };

      // Erster Tipp: zielen an – und bleibt an, auch wenn der Finger weg ist.
      await tap();
      const pressed = {
        aiming: window.DOOM_ARENA.input.aiming,
        crosshair: document.getElementById('crosshair').classList.contains('aiming'),
        buttonState: btn.classList.contains('pressed'),
        ariaPressed: btn.getAttribute('aria-pressed'),
      };

      // Nebenbei feuern und umsehen, während gezielt wird.
      const fireBtn = document.getElementById('btnFire');
      const fopts = { bubbles: true, cancelable: true, pointerId: 22, pointerType: 'touch' };
      fireBtn.dispatchEvent(new PointerEvent('pointerdown', fopts));
      await new Promise((res) => setTimeout(res, 350));
      const beimZielen = {
        aiming: window.DOOM_ARENA.input.aiming,
        firing: window.DOOM_ARENA.input.fire === true,
      };
      fireBtn.dispatchEvent(new PointerEvent('pointerup', fopts));
      await new Promise((res) => setTimeout(res, 120));

      // Zweiter Tipp: zielen aus.
      await tap();
      const afterSecondTap = {
        aiming: window.DOOM_ARENA.input.aiming,
        crosshair: document.getElementById('crosshair').classList.contains('aiming'),
        buttonState: btn.classList.contains('pressed'),
        ariaPressed: btn.getAttribute('aria-pressed'),
      };

      return { pressed, beimZielen, afterSecondTap };
    });

    // Feuer-Button
    results.fireButton = await mobile.evaluate(async () => {
      const btn = document.getElementById('btnFire');
      const opts = { bubbles: true, cancelable: true, pointerId: 3, pointerType: 'touch' };
      const game = window.DOOM_ARENA.game;

      // Solange gedrückt: es muss mehrfach schießen (Dauerfeuer).
      let shotsSeen = 0;
      const originalShot = game.audio.shot.bind(game.audio);
      game.audio.shot = (...args) => {
        shotsSeen++;
        return originalShot(...args);
      };

      const before = game.self.mags[0];
      btn.dispatchEvent(new PointerEvent('pointerdown', opts));
      const pressed = window.DOOM_ARENA.input.fire;
      await new Promise((r) => setTimeout(r, 900));
      const gehalten = window.DOOM_ARENA.input.fire;
      btn.dispatchEvent(new PointerEvent('pointerup', opts));
      await new Promise((r) => setTimeout(r, 200));
      game.audio.shot = originalShot;

      return {
        pressed,
        heldStillFiring: gehalten,
        shotsSeen,
        released: !window.DOOM_ARENA.input.fire,
        ammoBefore: before,
        ammoAfter: game.self.mags[0],
      };
    });

    // Sehen sich beide Clients gegenseitig?
    results.mutual = {
      desktopSees: await desktop.evaluate(() => window.DOOM_ARENA.game.players.size),
      mobileSees: await mobile.evaluate(() => window.DOOM_ARENA.game.players.size),
      bots: await desktop.evaluate(
        () => (window.DOOM_ARENA.game.lastSnapshot?.players || []).filter((p) => p.bot).length
      ),
      botFlags: await desktop.evaluate(
        () => [...window.DOOM_ARENA.game.players.values()].filter((p) => p.bot === true).length
      ),
      botMaxHp: await desktop.evaluate(() => {
        const bot = [...window.DOOM_ARENA.game.players.values()].find((p) => p.bot === true);
        return bot ? bot.maxHp : -1;
      }),
      desktopScoreboard: await desktop.evaluate(() => document.querySelectorAll('#scoreList li').length),
    };

    // Werden Schüsse anderer (Bots/Mitspieler) als Leuchtspur sichtbar?
    try {
      await desktop.waitForFunction(
        () => window.DOOM_ARENA.game.tracers && window.DOOM_ARENA.game.tracers.length > 0,
        { timeout: 15000, polling: 100 }
      );
      results.sawRemoteShots = true;
    } catch {
      results.sawRemoteShots = false;
    }

    // Bildrate (rAF-Sampling)
    const measureFps = () =>
      new Promise((resolve) => {
        const frames = [];
        let last = performance.now();
        const tick = () => {
          const now = performance.now();
          frames.push(now - last);
          last = now;
          if (frames.length < 90) requestAnimationFrame(tick);
          else {
            const avg = frames.slice(5).reduce((a, b) => a + b, 0) / (frames.length - 5);
            resolve(Math.round(1000 / avg));
          }
        };
        requestAnimationFrame(tick);
      });
    await desktop.bringToFront();
    results.fpsDesktop = await desktop.evaluate(measureFps);

    await mobile.evaluate(() => {
      window.DOOM_ARENA.input.yaw = 0.6;
    });
    await sleep(300);
    await mobile.screenshot({ path: path.join(OUT_DIR, 'screenshot-mobile.png') });

    // Trefferrichtung: Schuss von hinten rechts (Bot) → Bogen muss zeigen
    results.damageDirection = await desktop.evaluate(async () => {
      const g = window.DOOM_ARENA.game;
      const bot = [...g.players.values()].find((p) => p.bot === true && p.buffer.length);
      if (!bot) return { error: 'kein Bot' };
      const pos = bot.buffer[bot.buffer.length - 1];
      g.onMessage({ t: 'damaged', from: bot.id, fromName: bot.name, dmg: 12, hp: 180 });
      await new Promise((r) => setTimeout(r, 120));
      const el = document.getElementById('damageDirection');
      const arc = el.firstElementChild;
      return {
        shown: el.classList.contains('show'),
        transform: arc ? arc.style.transform : '',
        expectedAngle: Math.round(
          ((Math.atan2(pos.z - g.self.z, pos.x - g.self.x) - g.self.yaw) * 180) / Math.PI
        ),
      };
    });

    // Tod: die Kill-Nachricht des Servers muss ins Namen-Menü führen.
    await desktop.bringToFront();
    await desktop.evaluate(() => {
      const g = window.DOOM_ARENA.game;
      g.onMessage({
        t: 'kill',
        killerId: 999,
        killer: 'Testbot',
        victimId: g.selfId,
        victim: g.self ? g.self.name : 'Du',
        weapon: 0,
      });
    });
    await sleep(600);
    results.deathMenu = await desktop.evaluate(() => ({
      menuVisible: !document.getElementById('menu').classList.contains('hidden'),
      running: window.DOOM_ARENA.game.running,
      button: document.getElementById('joinBtn').textContent.trim(),
      buttonDisabled: document.getElementById('joinBtn').disabled,
      pointerLocked: window.DOOM_ARENA.input.pointerLocked,
      pointerLockElement: !!document.pointerLockElement,
      aiming: window.DOOM_ARENA.input.aiming,
      fireHeld: window.DOOM_ARENA.input.fire,
      status: document.getElementById('menuStatus').textContent.trim(),
      waitSeconds: Math.round(window.DOOM_ARENA.CONFIG.RESPAWN_DELAY_MS / 1000),
      spawnProtectionSeconds: Math.round(window.DOOM_ARENA.CONFIG.SPAWN_PROTECTION_MS / 1000),
    }));
    await desktop.screenshot({ path: path.join(OUT_DIR, 'screenshot-death-menu.png') });

    await mobile.close();
    await desktop.close();
  } catch (err) {
    results.fatal = String(err && err.stack ? err.stack : err);
  } finally {
    await browser.close();
  }

  results.consoleErrors = consoleErrors;
  console.log(JSON.stringify(results, null, 2));

  const failed =
    results.fatal ||
    consoleErrors.length > 0 ||
    !results.joined?.running ||
    !results.joined?.hudVisible ||
    results.joined?.touchVisible === true ||
    results.moved < 0.4 ||
    Math.abs(results.turned) < 0.2 ||
    !(results.ammoAfter < results.ammoBefore) ||
    results.weaponAfter2?.local !== 1 ||
    results.weaponAfter3?.local !== 2 ||
    results.muzzleFlash !== true ||
    !(Math.abs(results.mouseLook?.delta) > 0.1) ||
    results.mouseLook?.locked !== false ||
    !(Math.abs(results.mouseLook?.pitchDelta) > 0.05) ||
    results.mouseCapture?.locked !== true ||
    !(Math.abs(results.mouseCapture?.gedreht) > Math.PI * 2) ||
    results.mouseCapture?.releasedAfterExit !== true ||
    !(Math.abs(results.turnUnlimited) > Math.PI * 2) ||
    !(results.mouseIdle?.yawDrift < 0.001) ||
    !(results.mouseIdle?.pitchDrift < 0.001) ||
    results.rightClickAim?.down?.aiming !== true ||
    results.rightClickAim?.down?.stateAim !== true ||
    results.rightClickAim?.down?.crosshair !== true ||
    results.rightClickAim?.afterUp?.aiming !== false ||
    results.touchAim?.pressed?.aiming !== true ||
    results.touchAim?.pressed?.buttonState !== true ||
    results.touchAim?.pressed?.ariaPressed !== 'true' ||
    results.touchAim?.beimZielen?.aiming !== true ||
    results.touchAim?.beimZielen?.firing !== true ||
    results.touchAim?.afterSecondTap?.aiming !== false ||
    results.touchAim?.afterSecondTap?.buttonState !== false ||
    results.audio?.ready !== true ||
    !results.touchUi?.touchVisible ||
    !(results.joystick?.forward > 0.5) ||
    !(results.joystick?.moved > 0.2) ||
    !(Math.abs(results.swipe?.delta) > 0.3) ||
    results.fireButton?.pressed !== true ||
    results.fireButton?.heldStillFiring !== true ||
    !(results.fireButton?.shotsSeen >= 3) ||
    results.fireButton?.released !== true ||
    !(results.fireButton?.ammoAfter < results.fireButton?.ammoBefore) ||
    results.mutual?.desktopScoreboard !== results.mutual?.desktopSees - results.mutual?.bots ||
    results.mutual?.desktopSees < 2 ||
    results.mutual?.mobileSees < 2 ||
    !(results.mutual?.bots >= 1) ||
    !(results.mutual?.botFlags >= 1) ||
    results.mutual?.botMaxHp !== 50 ||
    results.sawRemoteShots !== true ||
    results.deathMenu?.menuVisible !== true ||
    results.deathMenu?.running !== false ||
    results.deathMenu?.button !== 'WIEDER EINSTEIGEN' ||
    results.deathMenu?.buttonDisabled !== true ||
    results.deathMenu?.pointerLocked !== false ||
    results.deathMenu?.pointerLockElement !== false ||
    results.deathMenu?.aiming !== false ||
    results.deathMenu?.fireHeld !== false ||
    results.deathMenu?.waitSeconds !== 15 ||
    results.deathMenu?.spawnProtectionSeconds !== 15 ||
    !/Wiedereinstieg in \d+ s/.test(results.deathMenu?.status || '') ||
    results.damageDirection?.shown !== true ||
    !/rotate\(/.test(results.damageDirection?.transform || '') ||
    results.canvasNotEmpty < 100;

  console.log(failed ? '\nE2E: FEHLGESCHLAGEN' : '\nE2E: BESTANDEN');
  process.exit(failed ? 1 : 0);
})();
