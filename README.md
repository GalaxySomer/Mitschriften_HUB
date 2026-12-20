# HUB

Der HUB installiert, aktualisiert und startet Apps aus ihren GitHub-Repositorys, ähnlich wie eine App-Suite oder ein Spiele-Launcher. Dabei sind [Skriva](https://github.com/GalaxySomer/Skriva) (Mitschriften), [Diaplot](https://github.com/GalaxySomer/Diaplot) (Diagramme und Grafiken) [Codia](https://github.com/GalaxySomer/Codia) (Python-IDE), [Assemblix](https://github.com/GalaxySomer/Assemblix) (AVR-Assembler, Arduino-Simulation und echter Arduino) und [Librario](https://github.com/GalaxySomer/Librario) (Browser mit Downloads in den Projektordner).

## Für Benutzer

1. `HUB.exe` aus den [Releases](https://github.com/GalaxySomer/Mitschriften_HUB/releases) laden und starten.
2. Bei Skriva die gewünschten Features ankreuzen und **Installieren** klicken.
3. **Öffnen** startet die App mit einem kurzen Startbildschirm.

Der HUB findet Updates der Apps und von sich selbst. Je App gibt es **Einstellungen** für Design und Passwortschutz.

**Läuft im Hintergrund (wie Steam):** Der HUB erkennt, welche Apps geöffnet sind (grünes **Läuft**, **Anzeigen** statt Öffnen, kein zweites Fenster). Schließen schickt ihn in den Infobereich neben der Uhr; dort startet man Apps, holt sie nach vorne, beendet sie oder den HUB. Einstellbar unter **Über den HUB → Hintergrund** (auch **Mit Windows starten**).

**Apps arbeiten zusammen:** Der HUB vermittelt zwischen den App-Fenstern. Skriva schickt eine Grafik mit **◆ Diaplot** zum Bearbeiten, der HUB startet Diaplot bei Bedarf und bringt jede Änderung zurück in den richtigen Block.

## Aufbau

```
main.js             Hauptprozess: Fenster, Installation, Start der Apps, Selbst-Update, App-Einstellungen
hub.html            Oberfläche des HUB (Alle Apps, Updates, Über den HUB, App-Seiten)
splash.html         Startbildschirm vor dem Start einer App
apps.json           App-Katalog (Name, Repository, Zweig, Farben, host = Adresse app://<host>/). Der HUB lädt ihn beim Start von GitHub (main)
assets/<id>.svg/png Symbol je App, assets/hub.svg Symbol des HUB
lib/installer.js    lädt die Dateien einer App aus GitHub, prüft Prüfsummen, installiert/entfernt Features
lib/assemble.js     setzt die Startseite einer App aus den installierten Features zusammen
lib/catalog.js      App-Katalog von GitHub laden und prüfen
lib/requires.js     Abhängigkeiten (Mindestversion des HUB oder anderer Apps)
lib/selfupdate.js   Selbst-Update über GitHub-Releases dieses Repositorys
lib/python.js       Python finden oder laden, Umgebung .venv anlegen, pip, reine Pakete für Pyodide (für Codia und Skriva)
lib/arduino.js      Arduino am PC: Anschlüsse finden, Board prüfen und hochladen mit avrdude, serielle Verbindung (für Assemblix)
preload.js          Brücke für die laufenden Apps (Dialoge, PDF, Arduino, Design, hubLink, hubFile und hubBus für die Verbindung zwischen den Apps, hubWeb für Browser-Apps)
```

Eine App braucht in ihrem Repository `app/manifest.json` (Version, Features, Dateien mit SHA-256) und `app/index.template.html`, wie bei Skriva (`tools/build.js` dort erzeugt das Manifest aus `app/features.json`).

## Was ohne neue HUB-Version geht

- **Neue Features und Updates einer App:** Der HUB liest Featureliste und Dateien bei jeder Prüfung aus `app/manifest.json` im App-Repository. Dafür braucht es nie eine neue HUB-Version.
- **Neue Apps:** In `apps.json` hier auf `main` eintragen. Ab HUB 2.4.0 lädt der HUB den Katalog beim Start und bei **Prüfen** von GitHub, die neue App erscheint dann sofort. Ihr Symbol kommt aus dem App-Repository:

  ```json
  { "id": "neueapp", "name": "Neue App", "repo": "GalaxySomer/NeueApp", "branch": "main", "tagline": "…", "category": "…",
    "color": "#14a89e", "color2": "#3a6cf4", "icon": { "svg": "app/icon.svg", "png": "app/icon.png" }, "minHub": "2.4.0" }
  ```

  `minHub` ist für Apps, die etwas brauchen, was erst ein neuerer HUB kann. Ältere HUBs zeigen dann „braucht HUB …“ und **HUB aktualisieren**.

Eine neue HUB-Version braucht es nur noch, wenn der HUB selbst etwas Neues können muss, zum Beispiel eine neue Schnittstelle für die Apps.

## Abhängigkeiten zwischen Updates

In `app/features.json` einer App (und damit im Manifest) lässt sich festlegen, was eine Version oder ein Feature voraussetzt:

```json
{ "app": "Diaplot", "requires": { "hub": "2.3.0", "apps": { "skriva": "2.3.0" } },
  "features": [ { "id": "vorlagen", "requires": { "hub": "2.5.0" }, … } ] }
```

- `requires` oben gilt für die ganze App-Version, `requires` an einem Feature nur, wenn es installiert wird.
- **HUB zu alt:** Der HUB installiert die Version nicht und bietet **HUB aktualisieren** an. Features, die einen neueren HUB brauchen, lassen sich nicht ankreuzen. Die installierte Version läuft weiter.
- **Andere App fehlt oder ist zu alt:** Der HUB fragt nach und installiert oder aktualisiert die andere App zuerst (auch mehrstufig), dann die gewünschte. Gibt es die verlangte Version auf GitHub noch nicht, bricht er mit einer Meldung ab. Läuft eine der Apps, bittet er, sie zu schließen.
- **Deinstallieren:** Brauchen andere installierte Apps die App, steht das in der Rückfrage.

HUBs vor 2.4.0 kennen `requires` noch nicht und ignorieren es.

## Bauen (Windows-exe)

```
npm install
npx electron-builder --win portable --x64
node build-seticon.cjs
npx electron-builder --win portable --x64 --prepackaged dist/win-unpacked
```

`build-seticon.cjs` setzt Symbol und Versionsinfo. Ergebnis: `dist/HUB.exe`.

## Neue HUB-Version veröffentlichen

1. In `package.json` die `version` erhöhen (z. B. 2.5.0), ebenso in `build-seticon.cjs`.
2. HUB.exe bauen (siehe oben).
3. Ein Release mit dem Tag `hub-v2.5.0` anlegen und `HUB.exe` als Datei anhängen.
4. In den App-Repositorys (Skriva, Diaplot) in `tools/hub.json` die neue Version eintragen. Dann zeigen auch ältere HUBs ohne Selbst-Update einen Hinweis.

Installierte HUBs ab 2.2.0 finden das Release beim nächsten Start und bieten **HUB aktualisieren** an.

## Verbindung zwischen den Apps

Jede App bekommt in `window.hubLink` (aus `preload.js`):

| Aufruf | Zweck |
|---|---|
| `edit(appId, { block, name, note })` | Block in einer anderen App bearbeiten lassen. Der HUB startet sie bei Bedarf; Antwort `{ ok, job }` |
| `onResult(fn)` | Ergebnis `{ job, block }` kommt zurück (bei Live bei jeder Änderung) |
| `onEdit(fn)`, `ready()` | Ziel-App: Aufträge empfangen; `ready()` holt Aufträge ab, die beim Start schon warteten |
| `reply(job, block)` | Ziel-App: geänderten Block an die Quelle zurückgeben |
| `onSourceClosed(fn)` | Ziel-App: Quellfenster wurde geschlossen |
| `update(job, payload)`, `onUpdate(fn)` | ab 2.5.0: Quelle schickt Änderungen an die Ziel-App (Live in beide Richtungen, z. B. Code aus Skriva nach Codia) |
| `dragging(json)`, `takeDrag()` | Ersatzweg für Drag & Drop zwischen den Fenstern |

`edit` nimmt zusätzlich `data` (beliebige Zusatzdaten, z. B. die Datei-Blöcke der Mitschrift für Codia) mit.
Die Blöcke haben das Format der Skriva-Blöcke (`{ type: "chart", chart: {...} }` usw.).

## Entpack-Ordner der portablen exe

`build.portable.unpackDirName` steht auf `true`. Damit entpackt jeder Start von HUB.exe in einen eigenen temporären Ordner.
Mit einem festen Namen (früher `HUB`) teilten sich alle Starts denselben Ordner unter `%TEMP%`. Ein zweiter Doppelklick
auf HUB.exe, während der HUB im Hintergrund lief (oder das Selbst-Update), löschte beim Beenden die Programmdateien des
laufenden HUB. Neue App-Fenster zeigten dann den Seitenkopf und Skripte als Text, weil Chromiums Grundstile fehlten.

## App-Umschalter

Jede App setzt einen leeren Platzhalter `<span id="hub-switcher"></span>` in ihre Kopfzeile. Der HUB füllt ihn über `preload.js`
mit einem Knopf, der alle installierten Apps und „HUB öffnen“ zeigt (mit Hinweis auf Updates). So wechselt man zu einer
anderen App, ohne die aktuelle zu schließen. Ältere HUB-Versionen lassen den Platzhalter leer, die App setzt ihn per CSS
auf `display: none`, solange er nicht die Klasse `on` hat.

## Automatische Update-Prüfung

Beim Start, alle 5 Minuten (auch im Hintergrund) und sobald man den HUB oder eine App nach vorne holt (frühestens eine
Minute nach der letzten Prüfung). Anfragen an die GitHub-API laufen mit ETag, unveränderte Antworten zählen nicht gegen
das Limit. Neue Updates meldet der HUB einmal als Windows-Benachrichtigung und im Infobereich.

## Verknüpfung auf dem Desktop

Unter „Über den HUB“ oder im Infobereich lässt sich eine Verknüpfung `HUB.lnk` auf dem Desktop anlegen. Sie zeigt auf HUB.exe.
Das Selbst-Update ersetzt HUB.exe an derselben Stelle, und bei jedem Start frischt der HUB die Verknüpfung auf (falls HUB.exe
verschoben wurde). Läuft der HUB schon, holt ein Doppelklick den laufenden HUB nach vorne.

## Apps einzeln starten (ab 2.12.0)

Jede installierte App steht mit eigenem Eintrag im Startmenü (auch der HUB selbst), also auch in der Windows-Suche. Unter **App → Einstellungen → Verknüpfung** lässt sich zusätzlich eine Verknüpfung auf dem Desktop anlegen; eigene Verknüpfungen (z. B. aus dem Startmenü auf den Desktop gezogen) funktionieren genauso.

Alle diese Verknüpfungen starten `HUB.exe --hub-open=<id>`. Ohne HUB öffnet sich keine App. Läuft der HUB schon, öffnet er nur die App. Sonst startet er unsichtbar im Infobereich und öffnet sie. Prüfsummen, „Reparieren“ und Passwortabfrage laufen wie beim Öffnen im HUB.

- Umgesetzt in `lib/shortcuts.js` (Verknüpfungen, ICO aus dem App-Symbol unter `%LOCALAPPDATA%\HUB\icons`) und in `main.js` („Apps einzeln starten“).
- Der HUB frischt die Einträge bei jedem Start, nach Installieren/Deinstallieren und bei einem neuen Katalog auf (HUB.exe verschoben, App umbenannt). Fremde Verknüpfungen gleichen Namens fasst er nicht an. Auf dem Desktop frischt er nur auf, was schon da ist, und löscht nur beim Abwählen oder Deinstallieren.
- Abschalten: **Über den HUB → Apps im Startmenü**.
- App-Fenster bekommen die AppUserModelID `de.hub.app.<id>`. So erscheinen sie in der Taskleiste als eigene App, und **An Taskleiste anheften** startet später die App über den HUB.
- Ohne Hintergrundbetrieb beendet sich ein so gestarteter HUB, sobald die App geschlossen wird.

## Ordnerzugriff für Apps

Apps arbeiten nicht mit der Ordnerauswahl des Browsers (die nach jedem Neustart erneut um Erlaubnis bittet), sondern über
`window.hubFs` aus `preload.js`. Der Nutzer wählt den Ordner einmal im Windows-Dialog, der HUB speichert den Pfad je App in
`hub.json` (`apps.<id>.root`). Alle Zugriffe (`list`, `stat`, `read`, `write`, `mkdir`, `remove`, `move`) sind auf diesen
Ordner beschränkt; Pfade kommen als Liste von Namen, `..` und Trennzeichen werden abgelehnt.

`folderFrom` im Katalog (ab 2.5.0): Die App benutzt den Ordner einer anderen App, solange sie keinen eigenen hat. Codia nimmt so den Mitschriften-Ordner von Skriva.

## Python für Apps (ab 2.5.0)

`window.hubPy` aus `preload.js`, umgesetzt in `main.js` („Python für Apps“) und `lib/python.js`:

| Aufruf | Zweck |
|---|---|
| `status()` | `{ python, env, root }`: gefundenes Python (`source` „system“ oder „hub“) und die Umgebung `.venv` im Ordner der App |
| `setup()` | Umgebung anlegen; ohne Python auf dem PC lädt der HUB einmalig python-build-standalone 3.12 nach `%LOCALAPPDATA%\HUB\python`. Fortschritt über `onLog`, `onProgress` |
| `pip("install" \| "uninstall", [namen], { upgrade, force })` | pip in der Umgebung, nur Paketnamen (mit Versionsangabe), Ausgabe über `onLog` |
| `pip("freeze")`, `pip("outdated")`, `pip("requirements", ["requirements.txt"])` | ab 2.5.1: `{ text }` von pip freeze, `{ list: [{ name, version, latest }] }` veraltete Pakete, Installation aus einer Datei im Ordner |
| `packages()` | installierte Pakete (Name, Version, Beschreibung, reines Python ja/nein) |
| `pureFiles()` | Dateien der reinen Python-Pakete, damit Skriva sie in Pyodide nutzen kann |
| `run({ file \| script, args, cwd, files, extra })` | Skript starten (`python -u`). `file`: Pfad im Ordner; `script: { name, src }`: Quelltext in einem temporären Ordner, `extra` legt weitere Dateien daneben, `$TMP/` in `args` zeigt dorthin. `files`: eigener Arbeitsordner mit diesen Dateien, nach dem Lauf kommen alle Textdateien mit `exit` zurück |
| `input(id, text)`, `stop(id)`, `onEvent(fn)` | Eingabe an stdin, anhalten (mit allen Unterprozessen), Ereignisse `out`, `err`, `exit` |

Läufe enden, wenn das App-Fenster schließt oder der HUB beendet wird.

## Eigene Einstellungen einer App (ab 2.5.1)

Eine App beschreibt Einstellungen in `features.json` unter `settings` (landet im Manifest):
`[{ id, title, desc, default, choices: [{ id, name, desc, preview: { bg, bar, side, text, accent, round, big } }] }]`.
Der HUB zeigt sie unter **App → Einstellungen** als Auswahlkarten mit kleinem Vorschaubild, speichert die Wahl in `hub.json` (`apps.<id>.options`) und gibt sie an die App weiter:

| Aufruf (`window.hubApp`) | Zweck |
|---|---|
| `options()` | aktuelle Wahl, z. B. `{ modus: "profi", design: "dunkel" }` (unbekannte Werte fallen auf `default` zurück) |
| `onOptions(fn)` | wird aufgerufen, sobald im HUB etwas umgestellt wird, während die App läuft |
| `openSettings()` | öffnet im HUB die Einstellungen dieser App |

Codia nutzt das für Einsteiger-/Programmierer-Version und hell/dunkel.

## Arduino für Apps (ab 2.6.0)

`window.hubArduino` aus `preload.js`, umgesetzt in `main.js` („Arduino für Apps“) und `lib/arduino.js`. Assemblix nutzt das für Scan, Hochladen und den seriellen Monitor. `ports`, `check`, `flash`, `tool` und `serialOpen` geben den Wert direkt zurück und werfen bei einem Fehler (das `{ ok, v }` aus `main.js` packt `preload.js` schon aus).

| Aufruf | Zweck |
|---|---|
| `ports()` | Anschlüsse mit `{ port, name, vid, pid, maker, board, kind }`. Windows über WMI (mit USB-Kennung, daraus das Board), Linux `/dev/ttyACM*` und `/dev/ttyUSB*`, macOS `/dev/cu.*` |
| `check({ port, part?, prog?, bauds? })` | avrdude liest nur die Signatur über den Bootloader (das Programm bleibt), probiert 115200 und 57600 Baud. Ergebnis `{ ok, port, baud, signature, chip, supported }` |
| `flash({ port, hex, baud })` | Intel-HEX hochladen (`-U flash:w`), Ausgabe über `onLog` |
| `tool()` | gefundenes avrdude (`{ exe }`) oder `null` |
| `serialOpen({ port, baud })` → `id`, `serialWrite(id, text)`, `serialClose(id)`, `onSerial(fn)` | serielle Verbindung; Ereignisse `{ id, kind: "open" \| "data" \| "error" \| "close", data, text }`, `data` als Latin-1-Text |

avrdude kommt aus dem Ordner `features/*/tools` der aufrufenden App, sonst aus Assemblix, sonst (ältere Skriva-Versionen) aus Skriva; unter Linux und macOS auch aus dem `PATH`. Es läuft immer nur ein avrdude gleichzeitig, und ein Anschluss mit offenem seriellen Monitor wird nicht angefasst. Die serielle Verbindung läuft unter Windows über `System.IO.Ports` in PowerShell (keine nativen Module), unter Linux und macOS über `stty` und das Gerät als Datei. Zum Testen ohne Board nimmt `HUB_ARDUINO_TEST_PORTS=/dev/pts/3` zusätzliche Anschlüsse in die Liste auf.

Die älteren Aufrufe `mitschriftenNative.avrPorts/avrFlash` von Skriva bis 2.6.1 funktionieren weiter.

## Dateien mit der passenden App öffnen (ab 2.6.1)

Jede App kann im Katalog unter `opens` die Dateiendungen nennen, die sie öffnet (Skriva: `mitschrift`, `lernapp`, `pdf`; Codia: `py`, `pyw`; Assemblix: `asm`, `s`, `inc`; Diaplot: `diaplot`). Klickt man im Datei-Explorer einer App eine solche Datei an, reicht die App sie über `window.hubFile` weiter:

| Aufruf | Zweck |
|---|---|
| `target(name)` | Welche andere installierte App öffnet diese Datei? `{ id, name }` oder `null` (die eigene App zählt nicht) |
| `file(parts)` | Datei (Pfad wie bei `hubFs`, ab dem eigenen Ordner) an diese App geben. Der HUB startet sie bei Bedarf (mit Passwortabfrage) und holt sie nach vorne. Antwort `{ ok, app }` oder `{ ok: false, error, outside?, notInstalled? }` |
| `onFile(fn)` | Ziel-App: Datei empfangen, `{ parts, name, source, data? }`. Danach `hubLink.ready()` aufrufen, dann kommen auch Dateien, die beim Start schon warteten |

Hat die Ziel-App einen Ordner (eigenen oder über `folderFrom`), bekommt sie `parts` ab ihrem Ordner und öffnet die echte Datei; liegt die Datei außerhalb, antwortet `file` mit `outside: true`. Hat die Ziel-App keinen Ordner (Diaplot), kommt der Inhalt als `data` mit, `parts` ist `null`. Ältere Online-Kataloge ohne `opens` bekommen die Endungen aus der mitgelieferten `apps.json`.

## Allgemeiner Kanal zwischen den Apps (ab 2.7.0)

Damit neue Verbindungen zwischen den Apps kein neues HUB-Release brauchen, gibt es `window.hubBus`. Der HUB reicht Nachrichten nur weiter und muss ihre Themen nicht kennen. Was eine Nachricht bedeutet, legen die beteiligten Apps fest. Ein neues HUB-Release braucht es nur noch für echte HUB-Fähigkeiten (z. B. ein neues Gerät, eine neue Systemfunktion).

| Aufruf | Zweck |
|---|---|
| `send(app, thema, daten, { launch, focus })` | Nachricht an eine App. `launch: true` startet sie bei Bedarf (mit Passwortabfrage), `focus: true` holt ihr Fenster nach vorne. Antwort `{ ok, delivered }`, `{ ok, queued }` oder `{ ok: false, error, notRunning?, notInstalled? }` |
| `request(app, thema, daten, { launch, focus, timeout })` | Anfrage mit Antwort: `{ ok, data }` oder `{ ok: false, error, timeout?, closed? }` (Standard-Zeitlimit 30 s, höchstens 10 min) |
| `broadcast(thema, daten)` | an alle anderen laufenden Apps |
| `on(fn)` | empfangen: `fn({ topic, data, from, fromName, request? })`, gibt eine Abmelde-Funktion zurück |
| `reply(request, daten, fehler?)` | auf eine Anfrage antworten (`request` aus der Nachricht) |
| `focus(app?)` | eigenes Fenster oder das einer anderen App nach vorne holen |
| `apps()` | alle Apps mit `{ id, name, installed, running, ready }` |

Eine App, die Nachrichten empfängt, meldet sich wie bei `hubLink` mit `hubLink.ready()`. Erst danach werden Nachrichten zugestellt, die beim Start schon warteten. Daten werden wie bei `postMessage` kopiert (Objekte, Listen, Text, `Uint8Array` für Dateien). Themen sind frei wählbar (z. B. `"codia/run"`); am besten mit dem Namen der App davor, die sie versteht.

Für ältere HUB-Versionen fragen Apps vorher `window.hubBus` ab und nutzen sonst ihren bisherigen Weg.

## Browser-Apps (ab 2.8.0, für Librario)

Eine App mit `"browser": true` im Katalog darf Webseiten in `<webview>` zeigen. Die Seiten laufen ohne preload und in der Sandbox, in einer eigenen Sitzung je App (`persist:web-<id>`), ohne „Electron“ im User-Agent.

| `window.hubWeb` | Zweck |
|---|---|
| `onOpen(fn)` | Seite will ein neues Fenster öffnen (`target="_blank"`, `window.open`) → `{ url, disposition, from }`, die App macht einen Tab daraus |
| `onKey(fn)` | Tastenkürzel (Strg+T, Strg+W, Strg+L, F5 …), während eine Webseite den Fokus hat |
| `onDownload(fn)`, `downloads()` | Downloads mit Fortschritt `{ id, name, url, total, received, state, paused, target, saved, parts }` |
| `save(id, where)` | Ziel festlegen: `{ parts, name }` im Ordner der App, `{ pick: true }` mit Dialog, `{ downloads: true }` in „Downloads“. Geht auch, während die Datei noch lädt |
| `cancel/pause/resume/open/reveal/forget(id)` | Download steuern, Datei öffnen oder im Explorer zeigen |
| `clear(["cache", "cookies", "storage"])` | Browserdaten löschen |
| `suggest(engine, q)` | Suchvorschläge der Suchmaschine (ab 2.9.0), holt der HUB |

Downloads laden zuerst in einen Zwischenordner (`userData/web-downloads`), der HUB verschiebt die Datei ans Ziel, sobald beides da ist. Links aus anderen Apps öffnet der HUB in der Browser-App (hubBus-Thema `web/open`), solange deren Einstellung `links` nicht `extern` ist. Neu für alle Apps: `hubApp.setOption(key, value)` ändert eine eigene Einstellung.

**Passwörter (ab 2.9.0):** `window.hubPass` verbindet Browser-Apps mit [KeePassXC](https://keepassxc.org) (Open Source). Der HUB speichert keine Passwörter: `lib/keepassxc.js` startet `keepassxc-proxy` und spricht das Protokoll von keepassxc-browser (NaCl box über `tweetnacl`). Gespeichert wird nur die Verbindung je Datenbank (id und öffentlicher Erkennungsschlüssel) in `userData/keepassxc.json`, mit Electron `safeStorage` verschlüsselt. Aufrufe: `status`, `associate`, `logins(url)`, `save({url, login, password, uuid?})`, `generate`, `totp(uuid)`, `locate` (keepassxc-proxy selbst wählen), `onState`.

**„Im Internet suchen“ (ab 2.9.0):** `preload.js` zeigt in allen Apps unter markiertem Text einen Knopf, wenn eine Browser-App installiert ist und deren Einstellung `markieren` nicht `aus` ist. Ein Klick schickt `web/search` `{ q }` an die Browser-App (ohne Browser-App: DuckDuckGo im normalen Browser).

## Librario daneben (ab 2.10.0)

Wie eine PDF oder Mitschrift daneben lässt sich Librario in jeder anderen App als Spalte rechts öffnen: in Skriva und Codia über die eigene Daneben-Auswahl, in den anderen Apps über den Knopf neben dem App-Umschalter, überall mit `Strg+Umschalt+L`. Wo die App Librario selbst anbietet (Skriva, Codia, Liste `SIDE_IN_APP` in main.js), blendet der HUB seinen Knopf ab 2.13.0 aus. Der HUB legt dafür eine `WebContentsView` mit Librario (`index.html?side=<App>`) über den rechten Rand und lässt die App zusammenrücken (`body` wird schmaler, `innerWidth` passt sich an). „Im Internet suchen“ und Links aus der App landen dann in der Spalte statt im eigenen Librario-Fenster.

| Schnittstelle | Zweck |
|---|---|
| `hubSide.info()` | `{ can, name, open, w }`: gibt es eine Browser-App, ist sie daneben offen |
| `hubSide.open(url?)` / `toggle()` / `close()` | Spalte öffnen, umschalten, schließen |
| Ereignis `hub-side` (`detail` `"open"`/`"closed"`) | Eine eigene Daneben-Spalte der App blendet sich solange aus und kommt beim Schließen zurück |
| in Librario: `hubSide.host`, `width(screenX, fertig)`, `popout(url)` | Spalte erkennen, Breite ziehen, in eigenem Fenster weiter |

## KI für Apps (ab 2.11.0)

Jede App kann eine KI-Funktion als freiwillige Funktion anbieten (`"optional": true` in `features.json`: bei der Installation nicht vorausgewählt, später unter „Funktionen“ zuschaltbar). Den API-Schlüssel (Claude oder OpenAI) trägt man einmal im HUB unter „Über“ → „KI-Assistent“ ein. Er wird mit Electron `safeStorage` verschlüsselt in `hub.json` gespeichert und verlässt den HUB nie: Apps schicken nur den Anfrage-Inhalt, der HUB setzt Modell, Schlüssel und Header selbst.

| Schnittstelle | Zweck |
|---|---|
| `hubAI.status()` | `{ ready, provider, model, openaiApi }` (`openaiApi: "responses"` ab 2.14.0) |
| `hubAI.request(id, provider, body)` | Anfrage an Claude (`/v1/messages`) oder OpenAI (ab 2.14.0 `/v1/responses`, wenn der Body `input` enthält, sonst `/v1/chat/completions`), Antwort als JSON |
| `hubAI.abort(id)` | laufende Anfrage abbrechen |
| `hubAI.openSettings()` | HUB-Fenster bei den KI-Einstellungen öffnen |
| `hubAI.onChange(fn)` | Einstellungen wurden geändert |

Das gemeinsame Panel (`features/ki/js/800-ki.js`, in jeder App gleich) zeigt den Chat und die Zugriffsstufe, die der Benutzer selbst wählt: **Nur Chat**, **Nur ansehen** (KI sieht den Inhalt), **Dokument bearbeiten** (KI darf alles im offenen Dokument erstellen und ändern, was ein Benutzer kann) und **Alle Dateien im Ordner** (zusätzlich Dateien im Ordner der App lesen, anlegen, ändern, löschen). Jede App liefert dazu ein Adapter-Skript mit ihren Werkzeugen. Jede Änderung der KI lässt sich mit „Rückgängig“ zurücknehmen. Öffnen: KI-Knopf neben dem App-Umschalter oder `Strg+Umschalt+K`.
