/**
 * shared/weapons.js
 * -----------------------------------------------------------------------------
 * Definition der drei Waffen. Jeder Spieler besitzt alle drei gleichzeitig und
 * wechselt mit 1/2/3 (Tastatur) bzw. den Buttons (Touch) zwischen ihnen.
 *
 * Trefferlogik: Hitscan (sofortiger Treffer). Der Server castet einen Strahl in
 * Blickrichtung, prüft Wände und Spielerfiguren und wendet den Schaden an.
 *
 * Felder:
 *   damage        Basisschaden pro Kugel
 *   pellets       Anzahl Kugeln pro Schuss (Schrotflinte = Streuung)
 *   cooldown      Sekunden zwischen zwei Schüssen
 *   auto          true = Dauerfeuer bei gehaltenem Feuern
 *   spread        Zufällige Streuung in Radiant
 *   range         Maximale Reichweite in Zellen
 *   falloff       0 = kein Entfernungsabfall, >0 = Schaden sinkt auf Distanz
 *   magSize       Magazingröße
 *   reserveStart  Startmunition im Vorrat
 *   reserveMax    Maximalkapazität des Vorrats
 *   reloadTime    Nachladezeit in Sekunden
 *   infinite      true = unbegrenzte Munition (Pistole)
 */
(function (root) {
  'use strict';

  const WEAPONS = [
    {
      id: 0,
      key: 'pistol',
      name: 'Pistole',
      short: 'PIST',
      damage: 24,
      pellets: 1,
      cooldown: 0.17,
      auto: false,
      spread: 0.008,
      range: 42,
      falloff: 0,
      magSize: 14,
      reserveStart: Infinity,
      reserveMax: Infinity,
      reloadTime: 0.85,
      infinite: true,
      sound: 'pistol',
    },
    {
      id: 1,
      key: 'rifle',
      name: 'Sturmgewehr',
      short: 'STG',
      damage: 11,
      pellets: 1,
      cooldown: 0.095,
      auto: true,
      spread: 0.026,
      range: 55,
      falloff: 0,
      magSize: 35,
      reserveStart: 70,
      reserveMax: 245,
      reloadTime: 1.7,
      infinite: false,
      sound: 'rifle',
    },
    {
      id: 2,
      key: 'shotgun',
      name: 'Schrotflinte',
      short: 'SG',
      damage: 13,
      pellets: 9,
      cooldown: 0.9,
      auto: false,
      spread: 0.085,
      range: 16,
      falloff: 0.8, // auf maximale Reichweite bleiben 20 % Schaden übrig
      magSize: 6,
      reserveStart: 18,
      reserveMax: 48,
      reloadTime: 2.4,
      infinite: false,
      sound: 'shotgun',
    },
  ];

  // Munitionskisten: welche Waffe sie auffüllen und um wie viel.
  const CRATE_TYPES = {
    rifle: { weapon: 1, amount: 35, label: 'Sturmgewehr-Munition' },
    shotgun: { weapon: 2, amount: 8, label: 'Schrot-Munition' },
  };

  /** Schadensabfall über die Entfernung (nur Waffen mit falloff > 0). */
  function damageAtDistance(weapon, distance) {
    if (!weapon.falloff) return weapon.damage;
    const t = Math.min(1, Math.max(0, distance / weapon.range));
    return weapon.damage * (1 - weapon.falloff * t);
  }

  const api = { WEAPONS, CRATE_TYPES, damageAtDistance };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    const ns = (root.ARENA = root.ARENA || {});
    ns.WEAPONS = WEAPONS;
    ns.CRATE_TYPES = CRATE_TYPES;
    ns.damageAtDistance = damageAtDistance;
  }
})(typeof self !== 'undefined' ? self : this);
