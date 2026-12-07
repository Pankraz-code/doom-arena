# Doom Arena – eigenständige HTML-Version

Diese Datei (`index.html`) ist eine **einzelne, in sich geschlossene Seite**:
kein Build, keine externen Dateien, keine Bilder. Sie kann überall hochgeladen
werden, wo statische Dateien erlaubt sind (GitHub Pages, Netlify, Vercel,
eigener Webspace, Schulserver …).

## Wichtig: der Spielserver läuft separat

> **Tipp:** Ist in `shared/config.js` ein `DEFAULT_SERVER` eingetragen (der eine
> öffentliche Server, siehe Haupt-README), verbindet sich diese Seite beim Öffnen
> **automatisch** dorthin. Dann muss niemand eine Server-Adresse eingeben.

Die Seite enthält nur den Client. Für Multiplayer muss irgendwo der
Node.js-Server aus diesem Repository laufen (`npm start`). Danach seine
Adresse im Spiel eintragen:

1. Seite öffnen und Namen eintragen – ohne eigenen Server verbindet sie sich automatisch
   mit dem in `shared/config.js` eingetragenen Server (**SPIELEN**).
2. Für einen eigenen Server die Adresse an die URL hängen:
   `?server=wss://mein-server.onrender.com` (`https://…` wird automatisch zu `wss://…`,
   `host:port` ergänzt sich selbst).

**HTTPS-Regel:** Wird diese Seite über HTTPS ausgeliefert (GitHub Pages, Netlify …),
muss der Spielserver ebenfalls TLS sprechen – also `wss://` statt `ws://`.
Ein Server ohne TLS (z. B. `http://1.2.3.4:3000`) wird von Browsern als
„Mixed Content" blockiert.

## Nur allein spielen?

Auch ohne Server lässt sich die Karte nicht betreten – der Client bezieht
Positionen und Treffer immer vom Server. Für einen lokalen Test:
im Projektordner `npm start` ausführen und die Seite mit `?server=ws://localhost:3000` öffnen.

---

Diese Datei wird von `tools/build-standalone.js` erzeugt:
Änderungen an `index.html` hier gehen beim nächsten Build verloren.
Quellcode anpassen → `npm run build:standalone` → neue Datei hochladen.
