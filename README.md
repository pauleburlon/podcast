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
- „Neu“: alle ungehörten Folgen aller Abos, die neueste zuerst; mit dem Häkchen verschwindet eine Folge (Rückgängig im Hinweis)
- Abos, Warteschlange
- Player: ±15/30 s, Geschwindigkeit, Sleep-Timer, Shownotes
- Sperrbildschirm-/Kontrollzentrum-/AirPods-Steuerung (Media Session API). iOS friert eine pausierte Home-Bildschirm-App
  im Hintergrund nach wenigen Sekunden ein, dann täte die Play-Taste nichts. Deshalb hält ein unhörbarer Web-Audio-Ton
  die App nach einer Pause 30 Minuten wach (`AWAKE_AFTER_PAUSE`); danach übernimmt iOS Play/Pause selbst.
- Fortschritt pro Folge wird gespeichert und fortgesetzt
- Downloads für offline: Folge mit dem Pfeil aufs Gerät holen (IndexedDB), Tab „Downloads“ mit Speicherbelegung,
  „Gehörte löschen“ und automatischem Löschen nach dem Hören
- Die 5 neuesten ungehörten Folgen werden automatisch geladen (eine nach der anderen, nur bei offener App);
  gehörte oder nachgerückte automatische Downloads werden wieder gelöscht
- Automatisch geladen wird nur im Heim-WLAN: Safari verrät einer Web-App nicht, ob sie über WLAN oder Mobilfunk
  läuft. Deshalb merkt sich die App das Netz, das man im Tab „Downloads“ als Heim-WLAN festlegt (`/api/net` liefert
  einen anonymen Hash der Adresse bzw. des IPv6-/64-Präfixes). Ändert der Anbieter die Adresse, dort neu festlegen.
- Eingefügte Werbung überspringen (`public/ads.js`): Im Heim-WLAN holt die App jede geladene Folge ein- bis zweimal
  neu (`/api/media?…&v=2`/`v=3`, mit anderem User-Agent) und vergleicht die MP3-Frames. Hoster wie Podigee setzen
  pro Hörer andere Spots ein; was sich unterscheidet, ist Werbung und wird nur beim Abspielen der geladenen Datei
  übersprungen („Anhören“ im Hinweis spielt sie doch). Gesprochene Werbung der Moderatoren bleibt.

## Stil

Die Oberfläche nutzt das Designsystem **Raw** (Charter, Browserfarben, eckig, keine Icons). Die Dateien in
`public/raw/` sind aus dem Raw-Designsystem kopiert: `css/tokens.css`, `css/fonts.css`, `css/bundle.css`
(im System `components/bundle.css`) und `fonts/` samt `licenses.md`. Ändert sich Raw, diese Dateien neu kopieren.
`public/style.css` enthält nur das Layout der App. Das App-Symbol ist wie bei To-do und Cineville der Name in Charter Bold, als Link gesetzt (blau, unterstrichen, zentriert).

## Aufbau

- `server.js` – liefert die App aus und leitet Suche, RSS-Feeds und Downloads weiter (Feeds und Audio-CDNs haben meist kein CORS)
- `public/app.js` – die gesamte App-Logik
- `public/ads.js` – Werbesuche: MP3-Frames zweier Kopien vergleichen
- `public/sw.js` – Service Worker (App-Shell-Cache)
