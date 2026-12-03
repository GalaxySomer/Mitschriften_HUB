# HUB

Der HUB installiert, aktualisiert und startet Apps aus ihren GitHub-Repositorys, ähnlich wie eine App-Suite. Die erste App ist [Skriva](https://github.com/GalaxySomer/Skriva).

## Für Benutzer

1. `HUB.exe` aus den [Releases](https://github.com/GalaxySomer/Mitschriften_HUB/releases) laden und starten.
2. Bei Skriva die gewünschten Features ankreuzen und **Installieren** klicken.
3. **Öffnen** startet die App mit einem kurzen Startbildschirm.

Der HUB findet Updates der Apps und von sich selbst. Je App gibt es **Einstellungen** für Design und Passwortschutz.

## Aufbau

```
main.js             Hauptprozess: Fenster, Installation, Start der Apps, Selbst-Update, App-Einstellungen
hub.html            Oberfläche des HUB (Alle Apps, Updates, Über den HUB, App-Seiten)
splash.html         Startbildschirm vor dem Start einer App
apps.json           Apps, die der HUB kennt (Name, Repository, Zweig, Farbe); neue Apps hier eintragen
assets/<id>.svg/png Symbol je App, assets/hub.svg Symbol des HUB
lib/installer.js    lädt die Dateien einer App aus GitHub, prüft Prüfsummen, installiert/entfernt Features
lib/assemble.js     setzt die Startseite einer App aus den installierten Features zusammen
lib/selfupdate.js   Selbst-Update über GitHub-Releases dieses Repositorys
preload.js          Brücke für die laufende App (Dialoge, PDF, avrdude, Design)
```

Eine App braucht in ihrem Repository `app/manifest.json` (Version, Features, Dateien mit SHA-256) und `app/index.template.html`, wie bei Skriva (`tools/build.js` dort erzeugt das Manifest).

## Bauen (Windows-exe)

```
npm install
npx electron-builder --win portable --x64
node build-seticon.cjs
npx electron-builder --win portable --x64 --prepackaged dist/win-unpacked
```

`build-seticon.cjs` setzt Symbol und Versionsinfo. Ergebnis: `dist/HUB.exe`.

## Neue HUB-Version veröffentlichen

1. In `package.json` die `version` erhöhen (z. B. 2.3.0), ebenso in `build-seticon.cjs`.
2. HUB.exe bauen (siehe oben).
3. Ein Release mit dem Tag `hub-v2.3.0` anlegen und `HUB.exe` als Datei anhängen.
4. Im Skriva-Repository in `tools/hub.json` die neue Version eintragen. Dann zeigen auch ältere HUBs ohne Selbst-Update einen Hinweis.

Installierte HUBs ab 2.2.0 finden das Release beim nächsten Start und bieten **HUB aktualisieren** an.
