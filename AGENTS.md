# Regeln für Coding-Agenten

Dieses Repo ist eine produktive App (Android/iOS), die von `main` aus
veröffentlicht wird. Diese Regeln sind verbindlich; Abläufe und Hintergründe
stehen in `docs/entwicklung.md`.

- **Sprache:** Antworten und Commit-Nachrichten auf Deutsch. Ein Commit pro
  Thema; die Nachricht benennt, was sich ändert und warum.
- **Git:** Gearbeitet wird direkt auf `main`. Kein Force-Push, keine
  Änderungen an der Git-Historie. Vor dem Commit `git status` und `git fetch`
  prüfen; uncommittete oder fremde Änderungen nie überschreiben.
- **Node:** Immer zuerst `nvm use` — das Projekt nutzt Node 22 (`.nvmrc`).
  Dank `test.execArgv` in `vite.config.ts` laufen die Tests auch unter
  Node 25 und neuer.
- **Vor jedem Commit grün:** `npm run lint && npm test && npm run build`.
  Die CI führt genau das bei jedem Push aus.
- **Android-Bundles nie von Hand bauen:** Immer `npm run release:android`
  benutzen (versionCode-Disziplin; Play lehnt bereits benutzte versionCodes
  ab). Ein Release verbraucht einen versionCode — nur nach ausdrücklichem Go
  des Nutzers. Vorab mit `-- --dry-run` prüfen.
- **Keine Debug-Schalter in Releases:** Kein Build mit gesetzten
  `VITE_DEBUG_*`-Variablen; `npm run build` und das Release-Skript brechen
  ohnehin ab.
- **Geheimnisse bleiben draußen:** Inhalte von `.env*` und
  `android/keystore.properties` nie ausgeben. Die Signatur liegt außerhalb des
  Repos in `~/hundeapp-signing/`.
- **Datenmodell:** Neue Felder immer optional, flach und unter 20.000
  Zeichen, sonst gehen sie beim Abgleich mit älteren App-Versionen verloren
  (Details in `docs/entwicklung.md`).
- **Abhängigkeiten:** Updates mit `npx -y npm@11 update`; `npm update` stürzt
  mit npm 10 ab.
- **Tests:** Server-Attrappen müssen sich wie der echte Server verhalten
  (z. B. Revisionsprüfung beim Schreiben), sonst bleiben Sync-Fehler
  unbemerkt.
- **Dependabot-PRs und Remote-Aktionen** (schließen, mergen) nur nach
  Rücksprache mit dem Nutzer.
