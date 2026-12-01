# Podcasts – Web-App (PWA)

Ein schlanker Podcast-Player als installierbare Web-App. Keine Abhängigkeiten, kein Build-Schritt.

## Starten

```bash
node server.js
```

Dann <http://localhost:3000> öffnen.

## Online

- **App:** https://pauleburlon.github.io/podcast/ – GitHub Pages, Repo `pauleburlon/podcast`. Jeder Push auf `main`
  veröffentlicht `public/` neu (`.github/workflows/pages.yml`).
- **Proxy:** https://podcast-proxy.pauleburlon.workers.dev – Cloudflare Worker (`worker/`). Holt Suche, Feeds und
  Downloads, weil viele Podcast-Server den direkten Abruf aus dem Browser sperren. Neu ausrollen:
  `cd worker && npx wrangler deploy`.
- **Zugangsschlüssel:** Der Worker antwortet nur mit dem Schlüssel, sonst wäre er ein offener Proxy für jeden.
  Der Schlüssel liegt als Secret `ACCESS_KEY` bei Cloudflare und als Kopie in `.access-key` auf dem Mac (nicht im Repo).
  Die App fragt ihn auf jedem Gerät einmal ab. Neuer Schlüssel: `.access-key` ändern, dann
  `cd worker && npx wrangler secret put ACCESS_KEY < ../.access-key`.

## Auf dem iPhone installieren

1. In Safari https://pauleburlon.github.io/podcast/ öffnen.
2. **Teilen → Zum Home-Bildschirm**, dann die App vom Home-Bildschirm aus starten.
3. Den Zugangsschlüssel einfügen (am Mac `pbcopy < .access-key`, dann am iPhone einsetzen – geht über die
   gemeinsame Zwischenablage).

Lokal läuft die App weiter mit `node server.js` (ohne Schlüssel, der lokale Server ersetzt den Worker).

## Funktionen

- Suche im Apple-Podcast-Verzeichnis (Ersatz: fyyd.de) oder direkte RSS-URL
- „Neu“: alle ungehörten Folgen aller Abos, die neueste zuerst; mit „Fertig“ verschwindet eine Folge (Rückgängig im Hinweis)
- Abos, Warteschlange
- Player: ±15/30 s, Geschwindigkeit, Sleep-Timer, Shownotes
- Sperrbildschirm-/Kontrollzentrum-/AirPods-Steuerung (Media Session API)
- Fortschritt pro Folge wird gespeichert und fortgesetzt
- Downloads für offline: Folge mit „Laden“ aufs Gerät holen (IndexedDB), Tab „Downloads“ mit Speicherbelegung,
  „Gehörte löschen“ und automatischem Löschen nach dem Hören
- Die 5 neuesten ungehörten Folgen werden automatisch geladen (eine nach der anderen, nur bei offener App);
  gehörte oder nachgerückte automatische Downloads werden wieder gelöscht

## Stil

Die Oberfläche nutzt das Designsystem **Raw** (Charter, Browserfarben, eckig, keine Icons). Die Dateien in
`public/raw/` sind aus dem Raw-Designsystem kopiert: `css/tokens.css`, `css/fonts.css`, `css/bundle.css`
(im System `components/bundle.css`) und `fonts/` samt `licenses.md`. Ändert sich Raw, diese Dateien neu kopieren.
`public/style.css` enthält nur das Layout der App. Das App-Symbol ist wie bei To-do und Cineville der Name in Charter Bold, als Link gesetzt (blau, unterstrichen, zentriert).

## Aufbau

- `server.js` – liefert die App aus und leitet Suche, RSS-Feeds und Downloads weiter (Feeds und Audio-CDNs haben meist kein CORS)
- `public/app.js` – die gesamte App-Logik
- `public/sw.js` – Service Worker (App-Shell-Cache)
