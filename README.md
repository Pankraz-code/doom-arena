# DOOM ARENA

**Browserbasierter Multiplayer-3D-Shooter im Doom/Battlefield-Stil** – Raycasting-3D, drei Waffen,
Deathmatch, serverautoritatives WebSocket-Multiplayer und eine vollständige Touch-Steuerung.
Kein Build-Schritt, kein Bundler, keine externen Assets: HTML5-Canvas + JavaScript, Node.js-Server.

![Desktop-Ansicht](docs/screenshot-desktop.png)

## Wo wird gespielt?

| Adresse | Was läuft dort |
| --- | --- |
| **https://pankraz-code.github.io/doom-arena/** | GitHub Pages – nur die **Website** (HTML/JS). Verbindet sich automatisch mit dem Spielserver auf Render. |
| **https://doom-arena.onrender.com/** | Render – der **Spielserver** (WebSocket, autoritative Simulation). Liefert dieselbe Seite auch selbst aus. |

Beide Adressen funktionieren zum Spielen; GitHub Pages ist die schnelle, immer erreichbare Seite,
Render ist der Rechner, auf dem die Runde tatsächlich läuft.

---

## Inhalt

- [Features](#features)
- [Schnellstart](#schnellstart)
- [Steuerung](#steuerung)
- [Waffen](#waffen)
- [Gameplay & Karte](#gameplay--karte)
- [Wie der Netcode funktioniert](#wie-der-netcode-funktioniert)
- [Projektstruktur](#projektstruktur)
- [Auf einer anderen Website hosten (`html/`)](#auf-einer-anderen-website-hosten-html)
- [Tests](#tests)
- [Anpassen](#anpassen)
- [Probleme & Lösungen](#probleme--lösungen)
- [Auf GitHub veröffentlichen](#auf-github-veröffentlichen)
- [Lizenz](#lizenz)

---

## Features

**Spiel**

- Deathmatch, jeder gegen jeden, bis zu **12 Spieler**, Punkte für Abschüsse
- **200 Leben** pro Spieler – längere Feuergefechte statt One-Shot-Kills
- **Zielen (Kimme und Korn)**: Rechtsklick auf dem Desktop, `ZIEL`-Knopf auf Touch –
  Zoom, engere Streuung, ruhigeres Tempo
- **Tod → Namen-Menü**: Wer erledigt wird, landet sofort wieder in der Namensauswahl; nach **15 Sekunden**
  Wartezeit (Countdown) geht **WIEDER EINSTEIGEN** und man ist wieder dabei – Punkte und Statistik bleiben
- **Trefferrichtung**: Bei jedem Treffer zeigt ein roter Bogen um das Fadenkreuz, aus welcher Richtung
  geschossen wurde (vorne/hinten/links/rechts)
- **15 Sekunden Spawn-Schutz** nach dem Einsteigen – geschützte Spieler tragen ein SCHUTZ-Badge
- **Große Karte (48 × 48 Zellen)**: vier Eckräume, zwei Hallen, Zentralbunker mit vier Türen,
  durchgehender Außenring, Zwischenwände mit Durchbrüchen und Säulen als Deckung
- **Drei Waffen** mit eigenem Munitionssystem, Nachladezeiten und HUD-Symbol
- **Munitionskisten** auf der Karte (Respawn alle 12 Sekunden)
- **Bots (leicht zu schlagen)**: Der Server setzt 4 eigene Gegner ins Spiel – je 50 statt 200 HP,
  also zwei Pistolentreffer. Sie sehen dich erst auf 15 Zellen, drehen sich träge (2,3 rad/s),
  feuern erst nach 0,75 s Reaktion in kurzen Salven mit 0,85–1,9 s Pause, haben einen Zielfehler
  und teilen nur 45 % Schaden aus. Die Schrotflinte nehmen sie nie (Pistole/Sturmgewehr), weil neun
  Kugeln auf Tuchfühlung unschlagbar wären. Gemessen an einem stillstehenden Spieler: vorher tot nach
  1,6–2,9 s, jetzt hält man 14–18 s durch – und mit Bewegung deutlich länger.
  Stellschrauben: `CONFIG.BOT_AI` in `shared/config.js`.
  Sie weichen automatisch, sobald echte Spieler den Platz brauchen, und stehen **nicht** in der
  Bestenliste – dort sind nur echte Spieler
- **Loot-Drops**: Jeder Abschuss hinterlässt ein **Medkit** (+40 HP) und meistens Munition –
  einfach darüberlaufen zum Aufsammeln
- **Sichtbare Schüsse**: Schüsse anderer Spieler und Bots zeigen Mündungsfeuer und eine
  Leuchtspur bis zum Einschlag (mit korrekter Wandverdeckung)
- HUD mit Gesundheit (bis 200), Munition, aktueller Waffe, Score-Liste (nur echte Spieler), Killfeed und Ping
- Gegner als **sichtbare Figuren mit Namensschild und Lebensbalken** über dem Kopf
- Sounds komplett per **Web Audio API** synthetisiert (Schüsse, Treffer, Nachladen, Pickup, Respawn)
- Mündungsfeuer, Rückstoß, Treffer-Marker, Bildschirm-Rot bei Schaden

**Grafik**

- **Prozedurale Texturen** (keine Bilddateien): Stein, Metall, Tech-Wände mit leuchtenden
  Cyan-Streifen, Ziegel – dazu eigene Boden- und Deckentexturen mit Fugen und Paneelen
- **Licht:** RGB-Lichtkarte pro Karte-Zelle – warme Deckenlampen, farbiges Emissionslicht der
  Tech-Wände, Kanten-AO an Wandecken, Distanznebel
- **Texturierter Boden und Decke** per Floor-/Ceiling-Casting (perspektivisch korrekt)
- **Partikelsystem**: Funken und Rauch an Einschlägen, Blut bei Treffern, Mündungsfeuer, Pickup-Blitze
- **Waffen-Viewmodels** mit Händen, Rückstoß, Schlitten-/Pump-Animation und sternförmigem Mündungsfeuer
- **Bildschirmeffekte**: Vignette, feine Scanlines, Wackeln bei Schüssen und Treffern
- Figuren mit Lauf-Animation, Bodenschatten und sauber gesetzten Namensschildern
- Automatische Qualitätsanpassung: wird das Gerät zu langsam, sinkt die Strahlenauflösung

**Technik**

- **Serverautoritativ**: Der Server besitzt Position, Treffer, Munition und Punkte. Clients senden nur Eingaben.
- **Client-Vorhersage** für die eigene Bewegung (identische Physikfunktion auf Server und Client)
- **Interpolation** fremder Spieler (110 ms Puffer) für flüssige Bewegung trotz 20 Snapshots/s
- **Lag-Kompensation**: Treffer werden gegen die Position geprüft, die der Schütze tatsächlich gesehen hat
- **Robuste Fehlerbehandlung**: Reconnect mit Backoff, "Server voll", Versionsprüfung, Heartbeat, Rate-Limit
- **Desktop und Smartphone** in einem Client – Touch-UI erscheint automatisch, wenn keine Tastatur erkannt wird
- Läuft ohne Build-Tools direkt im Browser; nur der Server braucht Node.js (≥ 18)

<p align="center">
  <img src="docs/screenshot-players.png" alt="Gegner mit Namensschild und Munitionskisten" width="620">
</p>

---

## Schnellstart

Voraussetzung: [Node.js](https://nodejs.org) 18 oder neuer.

```bash
git clone https://github.com/Pankraz-code/doom-arena.git
cd doom-arena
npm install        # installiert nur eine Abhängigkeit: ws
npm start
```

Der Server gibt beim Start alle Adressen aus:

```
  Lokal:      http://localhost:3000
  Netzwerk:   http://192.168.1.42:3000   (WLAN)
```

1. **Host**: Browser auf dem Server-Rechner öffnen → `http://localhost:3000`
2. **Mitspieler**: im gleichen WLAN dieselbe **Netzwerk-Adresse** öffnen
3. Namen eingeben, **SERVER BEITRETEN** – fertig.

Andere Ports oder Hosts:

```bash
PORT=8080 npm start          # Linux/macOS
$env:PORT=8080; npm start    # Windows PowerShell
HOST=0.0.0.0 npm start       # alle Netzwerkschnittstellen (Standard)
```

> **Wichtig:** Die Seite muss über den Server geöffnet werden. `client/index.html` direkt per
> Doppelklick zu öffnen funktioniert nicht, weil dann kein WebSocket-Server erreichbar ist.
> Wer den Client auf einer anderen Website hosten will, nutzt die fertige Datei in
> [`html/`](#auf-einer-anderen-website-hosten-html) – sie verbindet sich automatisch mit dem
> eingetragenen Server.

**Im Internet spielen:** Server starten und den Port (Standard 3000) im Router weiterleiten bzw. den
Server hinter einen Reverse-Proxy mit WebSocket-Unterstützung stellen. Für HTTPS-Seiten muss der
Client automatisch `wss://` verwenden – das erkennt er an der Seiten-URL.

---

## Ein Server für alle (ohne eigenes Setup)

Standardmäßig verbindet sich der Client mit **dem Host, von dem die Seite geladen wurde**.
Wer nicht selbst `npm start` ausführen will, betreibt **einen einzigen öffentlichen Server**
und trägt dessen Adresse einmalig in [`shared/config.js`](shared/config.js) ein:

```js
// Aktueller Stand: der öffentliche Server ist bereits eingetragen.
DEFAULT_SERVER: 'wss://doom-arena.onrender.com/ws', // eingetragen: ein Server für alle
AUTO_JOIN: true,                                    // beim Laden sofort beitreten
```

Danach gilt für alle Besucher der Website: Seite öffnen → Namen wählen → **SPIELEN**.
Ein Server-Feld gibt es nicht mehr – die Adresse kommt aus der Konfiguration, für Sonderfälle
lässt sie sich weiterhin per URL-Parameter `?server=wss://…` überschreiben.

**Server in 3 Minuten deployen (Render.com, kostenlos):**

1. [render.com](https://render.com) öffnen und mit GitHub anmelden
2. **New +** → **Blueprint** → dieses Repository auswählen → **Apply**
   (die Datei [`render.yaml`](render.yaml) enthält Build-, Start- und Health-Check-Befehl)
3. Nach dem Deploy die Adresse kopieren, z. B. `https://doom-arena.onrender.com`
4. Diese Adresse als `DEFAULT_SERVER` in `shared/config.js` eintragen – als `wss://…/ws` –
   committen und pushen. Fertig: alle landen automatisch auf demselben Server.

Der kostenlose Plan schläft nach rund 15 Minuten ohne Spieler ein; der erste Aufruf danach
dauert ~30 Sekunden. Der Client versucht es in dieser Zeit automatisch erneut (Reconnect mit
Backoff) und zeigt dabei einen Hinweis an. `GET /health` liefert `{ ok, players, uptimeSec }`
für Health-Checks und Monitoring.

> Ohne `DEFAULT_SERVER` bleibt alles beim alten Verhalten: Der Server liefert Client und
> WebSocket aus, Mitspieler öffnen einfach die Netzwerk-Adresse des Server-Rechners.

---

## Steuerung

### Desktop

Die **Maus ist das primäre Zielgerät**. Maus nach rechts = nach rechts sehen, Maus nach oben = nach
oben sehen. **Ein Klick ins Spielfeld** übernimmt die Maus (Pointer
Lock): Danach lässt sich die Sicht **unbegrenzt** drehen, auch über die Bildränder hinaus, und nichts
läuft nach, wenn man die Maus ruhen lässt. Mit `Esc` gibst du die Maus jederzeit frei – dann dreht
sie weiterhin über ihre Bewegung, nur eben bis zum Bildrand. Nach dem Tod holt der nächste Klick ins
Bild die Maus zurück. Mit den Pfeiltasten lässt sich zusätzlich drehen (links/rechts) und blicken
(hoch/runter) – hoch und runter geht bis fast senkrecht.

| Taste | Funktion |
| --- | --- |
| `W` `A` `S` `D` | Laufen (vorwärts/links/rückwärts/rechts) |
| `←` `→` | Umsehen (drehen) |
| `↑` `↓` | Blickneigung (nur Optik) |
| `Enter` | Schießen (halten = Dauerfeuer im Waffenrhythmus) |
| `1` `2` `3` | Waffe wechseln (Pistole / Sturmgewehr / Schrotflinte) |
| `R` | Nachladen |
| `Shift` | Sprinten |
| `Rechtsklick` | **Zielen** (Zoom, weniger Streuung, halbes Tempo) |
| `Linksklick` | Feuern (halten = Dauerfeuer im Waffenrhythmus) |
| `Esc` | Maus freigeben (danach dreht sie bis zum Bildrand) |

### Touch (Smartphone/Tablet)

| Geste/Element | Funktion |
| --- | --- |
| Joystick unten links | Laufen |
| Wischen auf der rechten Bildschirmhälfte | Umsehen |
| `FEUER` unten rechts | **Dauerfeuer**, solange der Finger liegt – bei jeder Waffe im Rhythmus der Waffe |
| `ZIEL` unten rechts (antippen) | **Schalter**: einmal tippen = zielen an, nochmal tippen = aus. dabei weiter feuern und umsehen |
| Finger leicht verrutschen | bricht das Feuer nicht ab (Zeiger wird am Knopf gehalten) |
| Buttons mit Waffensymbolen | Waffe wechseln |
| `R` | Nachladen |
| 🔇 / 📱 oben | Ton an/aus, Steuerung umschalten |

Die Touch-Steuerung **erscheint automatisch**, wenn kein präziser Zeiger bzw. keine Tastatur erkannt
wird (Media-Query `pointer: coarse` / `maxTouchPoints`). Wird danach eine echte Taste gedrückt,
schaltet das Spiel automatisch auf Tastatur/Maus um. Über den 📱-Button lässt sich jederzeit manuell
umschalten – auch im Menü.

<p align="center">
  <img src="docs/screenshot-mobile.png" alt="Touch-Steuerung auf dem Smartphone" width="300">
</p>

---

## Waffen

Jeder Spieler besitzt alle drei Waffen gleichzeitig.

| # | Waffe | Schaden | Feuerrate | Magazin | Munition | Besonderheit |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **Pistole** | 24 | 0,17 s | 14 | unbegrenzt | Startwaffe, präzise, immer einsatzbereit |
| 2 | **Sturmgewehr** | 11 | 0,095 s | 35 | 70 (max. 245) | Dauerfeuer, hoher Schadensausstoß |
| 3 | **Schrotflinte** | 9 × 13 | 0,9 s | 6 | 18 (max. 48) | 9 Kugeln pro Schuss, Nahkampf-Monster, langsames Nachladen |

- **Treffererkennung:** Hitscan (sofortiger Strahl). Der Server castet pro Kugel einen Strahl in
  Blickrichtung, prüft Wände und Figuren und wendet den Schaden an.
- **Schadensabfall:** Nur die Schrotflinte verliert auf Distanz Schaden (auf 16 Zellen bleiben 20 %).
- **Nachladen** passiert automatisch beim Feuern mit leerem Magazin oder manuell per `R`.
- **Munitionskisten** (`AR` = Sturmgewehr, `SG` = Schrotflinte) füllen den Vorrat auf und
  verschwinden für 12 Sekunden.
- Bei jedem Schuss: eigener Sound je Waffe, Mündungsfeuer und Rückstoß; Treffer werden mit einem
  Klick quittiert, Abschüsse mit einem Doppelton.

---

## Gameplay & Karte

- **Modus:** Deathmatch, keine Teams, keine Zeitbegrenzung. Ein Abschuss = 1 Punkt.
- **Tod:** Bei 0 HP endet die Runde sofort und die Seite springt zurück ins Namen-Menü; dort steht,
  wer einen erledigt hat, und ein **Countdown von 15 Sekunden** läuft. Erst danach lässt sich
  **WIEDER EINSTEIGEN** (gleicher Name) drücken; der Server prüft die Wartezeit ebenfalls und holt
  denselben Spieler samt Punkten zurück: volle Gesundheit, Pistole, volle Munition, Spawnpunkt mit
  maximalem Abstand zu Gegnern. Anderer Name = neuer Spieler. Bots respawnen nach 3 Sekunden;
  wer tot im Menü bleibt, gibt den Platz nach 3 Minuten frei.
- **Spawn-Schutz:** 15 Sekunden Unverwundbarkeit nach dem Einsteigen (Badge SCHUTZ über dem Kopf).
- **Trefferrichtung:** Ein roter Bogen um das Fadenkreuz zeigt für etwa 1 Sekunde, woher der Treffer kam.
- **Karte:** 48 × 48 Zellen (rund 2,3× so groß wie vorher): vier Eckräume (Ziegel, Metall, Tech, Hof),
  zwei Hallen im Norden und Süden, Zentralbunker mit vier Türen und Innenpfeiler, ein durchgehender
  Außenring als Schnellweg, Zwischenwände mit Durchbrüchen, Säulen und Ecken als Deckung.
  Wandtypen: Stein, Metall, Tech, Ziegel. 22 Spawnpunkte, 14 Munitionskisten.
  Ein Test stellt sicher, dass die Karte geschlossen, vollständig erreichbar und jeder Spawnpunkt frei ist.
- **Sicht:** Raycasting mit Sichtweite 30 Zellen, Distanznebel und perspektivisch texturiertem
  Boden und Decke.

---

## Wie der Netcode funktioniert

```
Client                          Server (autoritativ)
  │  input (60/s)                 │
  ├──────────────────────────────▶│  60 Hz Simulation: Bewegung, Wände,
  │                               │  Feuerrate, Munition, Treffer, Respawn
  │  snapshot (20/s)              │
  │◀──────────────────────────────┤  Weltzustand + eigener Zustand (ack)
  │                               │
  │  eigene Bewegung:             │
  │  sofort lokal (Prediction)    │
  │  fremde Spieler:              │
  │  Interpolation 110 ms zurück  │
```

- **Serverautoritativ:** Der Client kann Position, Treffer und Munition nicht fälschen. Der Server
  klemmt alle Eingaben (`NaN`, `Infinity`, ungültige Waffenindizes), prüft Feuerraten selbst und
  ignoriert veraltete Sequenznummern.
- **Client-Vorhersage:** Die eigene Bewegung rechnet der Client mit **derselben Funktion**
  (`shared/movement.js`) wie der Server. Kleine Abweichungen werden über ~100 ms weich ausgeglichen,
  große (z. B. Respawn) sofort übernommen – dadurch keine Ruckler, aber der Server behält recht.
- **Interpolation:** Fremde Spieler werden um `110 ms` verzögert zwischen zwei Snapshots interpoliert
  (Position linear, Blickwinkel über den kürzesten Weg). Große Sprünge (> 3,5 Zellen, z. B. Respawn)
  werden nicht interpoliert, sondern gesprungen.
- **Lag-Kompensation:** Beim Schuss spult der Server die Gegner auf den Zeitpunkt zurück, den der
  Schütze gesehen hat: `110 ms + halbe gemessene Laufzeit` (maximal 260 ms). Dafür hält jeder Spieler
  einen Positionsverlauf von 1,5 Sekunden.
- **Fehlerbehandlung:** Heartbeat alle 2 s erkennt tote Verbindungen, ein Rate-Limit (360 Nachrichten/s)
  schützt vor Flooding, das Protokoll hat eine Versionsnummer (`PROTOCOL_VERSION`), der Client
  verbindet sich bei Abbruch bis zu dreimal mit steigender Wartezeit neu und zeigt danach einen
  Klartext-Fehler mit "Erneut versuchen".

### Protokoll (JSON über WebSocket, Pfad `/ws`)

**Client → Server**

| Typ | Felder | Bedeutung |
| --- | --- | --- |
| `join` | `name`, `version` | Beitritt; falsche Version wird abgelehnt |
| `input` | `seq`, `forward`, `strafe`, `yaw`, `pitch`, `fire`, `sprint`, `weapon` | Eingabezustand |
| `reload` | – | Nachladen anfordern |
| `ping` | `ts` | Laufzeitmessung |
| `rtt` | `rtt` | Gemessene Laufzeit (Basis der Lag-Kompensation) |

**Server → Client**

| Typ | Inhalt |
| --- | --- |
| `welcome` | `id`, `name`, `color`, `version`, `serverTime`, `maxPlayers` |
| `snap` | `ts`, `players[]`, `crates[]`, `you{...}` (eigener Zustand, Munition, `ack`) |
| `shot` | `id`, `weapon`, `x`, `z`, `yaw` – für Schussgeräusche der Mitspieler |
| `hit` | `target`, `dmg`, `killed` – nur an den Schützen |
| `damaged` | `from`, `fromName`, `dmg`, `hp` – nur an das Opfer |
| `kill` | `killerId`, `killer`, `victimId`, `victim`, `weapon` |
| `pickup` | `weapon`, `amount`, `crate` |
| `respawned` | – |
| `join` / `leave` | `id`, `name`, `color` |
| `pong` | `ts` |
| `error` | `code` (`version`, `server_full`, `rate_limit`, `bad_json`, `join_timeout`), `message` |

---

## Projektstruktur

```text
doom-arena/
├── server/
│   ├── index.js          HTTP-Server (statische Dateien) + WebSocket + Tick-Loop
│   └── game.js           Autoritative Simulation: Bewegung, Treffer, Munition, Punkte
├── client/
│   ├── index.html        HUD, Menü, Touch-Steuerung
│   ├── css/style.css     Layout für Desktop und Touch
│   └── js/
│       ├── main.js       Startpunkt: Menü, Verbindung, Verdrahtung
│       ├── game.js       Prediction, Interpolation, Effekte, Spielschleife
│       ├── renderer.js   Raycasting-Renderer (Wände, Sprites, Waffe, Namensschilder)
│       ├── textures.js   Prozedurale Texturen und Figuren (keine Bilddateien)
│       ├── input.js      Tastatur, Maus, Touch – inkl. automatischer Umschaltung
│       ├── hud.js        HUD, Score-Liste, Killfeed, Meldungen
│       ├── audio.js      Web-Audio-Sounds
│       └── net.js        WebSocket-Client mit Reconnect und Ping
├── shared/               identisch auf Server und Client
│   ├── config.js         Spielkonstanten (Ticks, Tempo, Limits)
│   ├── weapons.js        Waffendaten und Schadensabfall
│   ├── map.js            Kartenraster, Raycast, Kollision, Spawns, Kisten
│   └── movement.js       Bewegungsphysik (Server + Client-Vorhersage)
├── tests/
│   ├── map.test.js       Karte: rechteckig, geschlossen, erreichbar, Spawns frei
│   ├── game.test.js      Simulation: Bewegung, Wände, Waffen, Treffer, Respawn, Kisten
│   └── integration.test.js  HTTP + WebSocket + Kill/Respawn über die echte Leitung
├── tools/e2e.js          Browser-End-to-End-Test (Puppeteer) + Screenshots
├── tools/build-standalone.js  Baut html/index.html (eine eigenständige Datei)
├── html/                 Fertige, eigenständige HTML-Version zum Hochladen
│   ├── index.html        (generiert – nicht direkt bearbeiten)
│   └── README.md         Kurzanleitung für diese Datei
├── docs/                 Screenshots für die README
├── package.json
├── LICENSE               MIT
└── .gitignore
```

---

## Auf einer anderen Website hosten (`html/`)

Wenn das Spiel nicht über den eigenen Node-Server, sondern über eine andere Website
(GitHub Pages, Netlify, Vercel, Schulhomepage, eigener Webspace …) erreichbar sein soll,
gibt es dafür eine **fertige, eigenständige HTML-Datei**: `html/index.html` – eine einzige Datei,
kein Build, keine externen Assets (≈ 140 kB).

```bash
npm run build:standalone      # erzeugt html/index.html neu aus dem Quellcode
```

**Wichtig:** Diese Datei enthält nur den Client. Der Spielserver muss weiterhin irgendwo laufen
(`npm start` auf einem Rechner mit öffentlicher Adresse oder bei einem Node-Hosting-Dienst).
Seine Adresse trägt man im Spiel ein:

1. Seite öffnen – sie verbindet sich automatisch mit dem in `shared/config.js` eingetragenen
   Server (`DEFAULT_SERVER`).
2. Namen eintragen → **SPIELEN**.
3. Nur für einen eigenen Server: Adresse als URL-Parameter anhängen, z. B.
   `…/index.html?server=wss://mein-server.onrender.com`. `host:port` und `https://…` werden
   automatisch in die richtige WebSocket-Adresse umgewandelt.

**HTTPS-Regel:** Wird die Seite über HTTPS ausgeliefert, muss der Spielserver ebenfalls TLS
sprechen (`wss://`). Ein `ws://`-Server wird von Browsern als Mixed Content blockiert.
Für lokal getestete Setups ohne TLS einfach beide Seiten über `http://` benutzen.

### GitHub Pages (bereits eingerichtet)

Das Repository bringt dafür einen Workflow mit: [`.github/workflows/pages.yml`](.github/workflows/pages.yml)
baut `html/index.html` bei jedem Push neu und veröffentlicht den Ordner `html/`.

- **Live-Adresse:** <https://pankraz-code.github.io/doom-arena/>
- Aktivieren/deaktivieren: **Settings → Pages → Build and deployment → Source: GitHub Actions**
- Der Workflow läuft bei Änderungen an `html/`, `client/`, `shared/` oder dem Build-Skript
  und lässt sich unter **Actions → Eigenständige HTML-Version auf GitHub Pages → Run workflow**
  auch manuell starten.

> GitHub Pages kann als Branch-Ordner nur `/` oder `/docs` veröffentlichen, deshalb der Weg
> über Actions – so bleibt der Ordner `html/` wie gewünscht erhalten.

### Andere Hoster (Netlify, Vercel, eigener Webspace)

Dort einfach den Ordner `html` als „Publish directory" hochladen – kein Build-Kommando nötig,
`html/index.html` ist bereits fertig. Nach Änderungen am Code `npm run build:standalone` ausführen
und die Datei erneut hochladen (oder den Build-Befehl `npm run build:standalone` beim Hoster
als Build-Schritt hinterlegen).

---

## Tests

```bash
npm test
```

Das startet die Testsuite mit dem eingebauten Node-Test-Runner (36 Tests, ca. 5 Sekunden):

- **Karte:** Rastergröße, geschlossener Rand, Flood-Fill-Erreichbarkeit, freie Spawn- und Kistenpositionen,
  Raycast-Distanzen, Wandkollision.
- **Simulation:** Spawnzustand, Server-voll, Namensbereinigung, Vorwärts-/Seitwärtsbewegung, Wände,
  Sprint, Waffenwechsel, Feuerrate, Munition und Nachladen (auch leerer Vorrat), Treffer,
  Wand blockiert Schüsse, Schrotflinten-Schaden, Kill/Score/Respawn, Spawn-Schutz, Munitionskisten,
  Lag-Kompensation, Snapshot-Inhalt, manipulierte Eingaben (`NaN`, `Infinity`, unbekannte Waffe).
- **Integration:** statische Auslieferung inkl. Path-Traversal-Schutz, Beitritt zweier Clients,
  gegenseitige Sichtbarkeit, Bewegung über die echte Leitung, Schuss → Treffer → Kill → Respawn,
  Versionsmismatch, voller Server, kaputtes JSON.

**Browser-Test (optional, prüft Rendering und Touch-Steuerung wirklich):**

```bash
npm install
npm i --no-save puppeteer-core
node tools/e2e.js        # Server muss parallel laufen (npm start)
```

Der Test steuert einen echten Headless-Browser, prüft Laden ohne Konsolenfehler, Bewegung mit `W`,
Umsehen mit `→`, Schießen mit `Enter`, Waffenwechsel mit `1/2/3`, Joystick, Wisch-Umsehen und
Feuer-Button auf einem emulierten Smartphone – und schreibt die Screenshots nach `docs/`.

---

## Anpassen

| Was | Wo |
| --- | --- |
| Waffen (Schaden, Feuerrate, Munition, Streuung) | `shared/weapons.js` |
| Karte (Raster, Spawnpunkte, Kisten) | `shared/map.js` – Zeichen: `.` frei, `#` Stein, `=` Metall, `+` Tech, `B` Ziegel |
| Spieltempo, HP, Respawn-Zeit, Limits, FOV | `shared/config.js` |
| Anzahl Spieler | `MAX_PLAYERS` in `shared/config.js` |
| Optik der Wände | `client/js/textures.js` (prozedurale Texturen) |
| HUD-Farben | CSS-Variablen oben in `client/css/style.css` |

Nach Änderungen an `shared/*` immer **Server neu starten** und im Browser `Strg+F5` drücken –
die Versionsprüfung verhindert sonst stille Fehler zwischen altem Client und neuem Server
(`PROTOCOL_VERSION` in `shared/config.js` erhöhen, wenn sich das Protokoll ändert).

---

## Probleme & Lösungen

| Problem | Ursache / Lösung |
| --- | --- |
| „Server voll (12 Spieler)" | Limit in `shared/config.js` (`MAX_PLAYERS`) erhöhen |
| „Client und Server haben unterschiedliche Versionen" | Seite mit `Strg+F5` neu laden (alter Cache) |
| Mitspieler kommt nicht rein | Gleiches WLAN? Firewall des Hosts muss Node.js/Port 3000 erlauben |
| Port belegt | `PORT=8081 npm start` |
| Keine Verbindung nach Serverneustart | Der Client verbindet sich bis zu dreimal automatisch neu, danach „Erneut versuchen" |
| Touch-UI fehlt auf dem Tablet | 📱-Button drücken (manuelles Umschalten) |
| Ruckelige Bewegung bei hohem Ping | Interpolation in `shared/config.js` (`INTERPOLATION_DELAY_MS`) erhöhen |
| Schwache Handy-GPU | Renderauflösung passt sich automatisch an; `RENDER_COLUMNS` senken hilft weiter |

---

## Auf GitHub veröffentlichen

```bash
# 1. Repository lokal initialisieren
git init
git add .
git commit -m "Doom Arena: browserbasierter Multiplayer-3D-Shooter"

# 2. Leeres Repository auf GitHub anlegen (ohne README/Lizenz, die gibt es schon)
#    https://github.com/new  →  Name z. B. "doom-arena"

# 3. Remote verbinden und hochladen
git branch -M main
git remote add origin https://github.com/Pankraz-code/doom-arena.git
git push -u origin main
```

Tipps für das Repository:

- **Beschreibung:** "Browserbasierter Multiplayer-3D-Shooter (Raycasting) mit Node.js/WebSocket-Server – spielbar auf Desktop und Smartphone."
- **Topics:** `game`, `javascript`, `multiplayer`, `websocket`, `raycasting`, `three-d`, `shooter`, `canvas`
- **Screenshots** liegen in `docs/` und werden oben in dieser README angezeigt; bei Bedarf einfach ersetzen.
- Wer selbst hosten will, braucht nur Node.js – kein Build, keine Datenbank.

---

## Lizenz

[MIT](LICENSE) – frei nutzbar, veränderbar und weitergebbar.

Alle Texturen, Figuren und Sounds werden zur Laufzeit erzeugt; es werden keine fremden Assets
mitgeliefert. Als einzige Laufzeitabhängigkeit wird [`ws`](https://github.com/websockets/ws) (MIT)
für den WebSocket-Server verwendet.
