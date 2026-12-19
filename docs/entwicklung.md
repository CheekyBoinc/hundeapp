# Entwicklung und Releases

## Lokal starten

```bash
npm install
npm run dev   # http://localhost:5173
```

Ohne eingerichteten Abgleich speichert die App nur auf dem Gerät. Beim ersten
Start sind Beispieldaten eingespielt (zwei Trainingseinträge von vor einer und
vor zwei Wochen, dazu die Kommando-Übersicht).

| Befehl           | Wirkung                                                     |
| ---------------- | ----------------------------------------------------------- |
| `npm run build`  | Typecheck und Produktions-Build nach `dist/`                |
| `npm test`       | Unit-Tests mit Vitest                                       |
| `npm run lint`   | ESLint                                                      |
| `npm run assets` | Icons und Splash-Screens aus dem Pfoten-Icon                |
| `npm run icons`  | Icons, Splash-Bilder und Store-Grafiken aus dem Pfoten-Icon |
| `npm run texts`  | Sichtbare Texte der Oberfläche als JSON ausgeben            |

`npm run assets` bleibt bewusst außerhalb der Abhängigkeiten: Das Werkzeug von
Capacitor zieht einen alten Abhängigkeitsbaum mit. Stattdessen ist seine Version
im Skript festgenagelt (3.0.5); der Aufruf holt sie bei Bedarf aus der Registry.

Für Node gilt `.nvmrc` mit Version 22 — im Projektordner genügt `nvm use`.
Node ab 25 bringt ein eigenes globales `localStorage` mit, das happy-dom in den
Tests nicht ersetzt; `vite.config.ts` setzt deshalb für die Test-Prozesse
`--no-experimental-webstorage` und macht die Suite unter beiden Node-Versionen
lauffähig.

## Zugangsdaten des Sync-Dienstes

Der Abgleich über den Dienst läuft über ein Supabase-Projekt. Zwei Werte landen
im Build und stehen deshalb in `.env` (nicht im Repo; Vorlage: `.env.example`):

```
VITE_SUPABASE_URL=https://<projekt>.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…
VITE_CLOUD_SYNC=1
```

Der Schlüssel ist öffentlich gedacht und für den Client bestimmt; die
Zugriffsregeln schützen die Daten. Der **Secret-Key** (`sb_secret_…`) gehört
ausschließlich in die Supabase-Secrets und niemals in die App; die
Serverfunktionen lesen ihn dort aus `SUPABASE_SERVICE_ROLE_KEY`.

Das Repo ist öffentlich (GitHub Pages braucht das für die Rechtsseiten).
Persönliche Notizen, Zugangsdaten und Schlüssel gehören deshalb nicht hinein –
sie liegen außerhalb des Repos, zum Beispiel in `~/hundeapp-signing/`.

Ohne `VITE_CLOUD_SYNC=1` erscheint der Dienst nirgends in der Oberfläche – der
Weg über GitHub bleibt unberührt.

Der Dienst selbst (Tabellen, Regeln, Serverfunktionen) wird mit
`npx supabase@latest db push` und `npx supabase@latest functions deploy`
ausgerollt; `supabase/test-sync.sh` prüft ihn anschließend von außen: Konto und
Freischaltung, Schreiben mit Revisionsprüfung, Lesen ohne Freischaltung, das
Größenlimit, die Erreichbarkeit der `health`-Funktion und das Löschen des
Kontos. Ein Abbruch räumt das Testkonto auf.

Das Gratis-Projekt pausiert nach etwa einer Woche ohne Anfragen; danach ist der
Dienst nicht erreichbar, bis es im Supabase-Dashboard reaktiviert wird. Dagegen
läuft `.github/workflows/supabase-keepalive.yml`: Er ruft Montag und Donnerstag
die `health`-Funktion auf und meldet sich bei einem Ausfall.

### Anmeldemails

Die Anmeldung läuft über einen sechsstelligen Code per E-Mail, nicht über
einen Link. Dafür müssen im Supabase-Dashboard **beide** Vorlagen auf den Code
umgestellt sein, denn Supabase wählt sie danach aus, ob das Konto neu ist:

| Vorlage        | Verwendung        |
| -------------- | ----------------- |
| Confirm signup | neues Konto       |
| Magic link     | bestehendes Konto |

Beide enthalten `{{ .Token }}`; die Länge steht unter Authentication → Providers
(6 Ziffern). Der Mailversand läuft über das eigene Postfach (SMTP), nicht über
den eingebauten Versand von Supabase.

## Technik

React, TypeScript und Vite, verpackt mit
[Capacitor](https://capacitorjs.com) als native App für Android und iOS.

Die Daten liegen im `localStorage`. Für den Abgleich gibt es zwei Wege hinter
derselben Schnittstelle in `src/sync/`: das eigene private GitHub-Repo (Contents
API, Base64-kodierte `daten.json`) oder den Dienst (Supabase, Tabelle
`sync_state` mit Revisionsnummer). Zusammengeführt wird pro Objekt nach
`updated_at`. Löschungen bleiben als Tombstones erhalten, damit kein Gerät
gelöschte Einträge zurücklädt.

### Neue Felder im Datenmodell

Neue Felder an bestehenden Datensätzen sind immer optional, flach und ohne neue
Sammlungen. Der Abgleich reicht unbekannte einfache Werte (Text, Zahl,
Wahrheitswert, null) durch, damit neuere Geräte nichts verlieren. Texte bleiben
dabei unter 20.000 Zeichen: Längere unbekannte Werte kappt der Abgleich, und die
Prüfung beim Einspielen würde sonst den ganzen Datensatz verwerfen. Wer ein
längeres Feld braucht wie `photo` beim Hund, muss es in `clean*` prüfen und in
`plausibleRecord` (`src/backup.ts`) von der Längengrenze ausnehmen — dann müssen
alle Geräte die neue Version haben.

### Test-Erinnerung

`VITE_DEBUG_REMINDERS=1 npm run dev` (nur auf der Kommandozeile, nie in `.env`)
blendet in den Einstellungen „Test-Erinnerung in 1 Minute" ein. Der Schalter gilt
nur außerhalb von Produktions-Builds: Das Release-Skript prüft alle `.env*`-Dateien,
und `npm run build` bricht ab, wenn die Variable gesetzt ist. Für iOS gilt
dieselbe Regel — vor dem Archivieren prüfen, dass die Variable nicht gesetzt ist.

### Plugins

Erinnerungen kommen von `@capacitor/local-notifications`, der Bewertungsdialog
von `@capacitor-community/in-app-review`. Nach jedem neuen Plugin einmal
`npx cap sync` für beide Plattformen laufen lassen, sonst fehlt es im
iOS-Projekt. Erinnerungen werden bewusst ohne exakte Alarme geplant
(`isExactNotification: false`) und mit `allowWhileIdle: true`, damit Android
nicht nach der Erlaubnis für „Wecker und Erinnerungen" fragt.

## Bekannte Meldung von npm audit

`npm audit` meldet eine Schwachstelle in `uuid` über `@capacitor/cli` und
`xcode` (GHSA-w5hq-g745-h8pq). Betroffen ist nur das lokale Entwicklerwerkzeug,
kein Code davon landet in der App; bis Capacitor das auflöst, bleibt der
Eintrag bewusst stehen.

Ein weiterer npm-Stolperstein: `npm update` stürzt mit npm 10 ab. Updates der
Abhängigkeiten laufen deshalb mit `npx -y npm@11 update`; Installieren und Bauen
gehen mit npm 10 normal.

## Android (Play Store)

Voraussetzungen: Android Studio und JDK 21
(`brew install --cask temurin@21`; Gradle 8.14 läuft nicht mit dem JDK 25 aus
Android Studio).

```bash
npm run android            # Web-Build, nach android/ kopieren, Android Studio öffnen
npm run cap:sync           # nur Web-Build und Kopieren
```

Ein Release baut ein Befehl: `npm run release:android -- 1.4.5` zählt `versionCode`
hoch, setzt `versionName` auf 1.4.5, gleicht `package.json` und das iOS-Projekt
an, baut das signierte Bundle und legt es unter `store/` ab. Danach das Bundle
in der Play Console hochladen („Testen und veröffentlichen" → Interner Test →
„Neuen Release erstellen") und den Versionssprung committen. Die Versionshinweise
stehen als Abschnitt `## Versionshinweise für Release X.Y.Z` in
`store/store-eintrag.md` (Play erlaubt höchstens 500 Zeichen). Alte Bundles aus
`store/` gehören in den Papierkorb; sie liegen nicht im Repo.

Die Signatur kommt aus `android/keystore.properties`, die auf den
Upload-Schlüssel in `~/hundeapp-signing/` zeigt. Beide liegen nicht im Repo und
gehören gesichert.

## iOS (App Store und TestFlight)

Voraussetzungen: Xcode aus dem Mac App Store, einmal geöffnet, und als
Kommandozeilen-Xcode gesetzt:

```bash
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
```

```bash
npm run ios     # Web-Build, nach ios/ kopieren, Xcode öffnen
```

Einmalig einrichten:

1. Xcode → **Settings → Accounts** → Apple-ID hinzufügen
2. Im Projekt unter **Signing & Capabilities** das Team wählen.
   „Automatically manage signing“ bleibt aktiv.
3. Am iPhone **Einstellungen → Datenschutz & Sicherheit → Entwicklermodus**
   einschalten und das iPhone neu starten.
4. iPhone per Kabel anschließen und einmal von Xcode benutzen. Erst dadurch
   trägt Apple das Gerät im Team ein und stellt die Profile aus. Ohne
   registriertes Gerät bricht der Archive-Build mit
   „No profiles for … were found“ ab.

Release:

1. Als Ziel **Any iOS Device (arm64)** wählen
2. **Product → Archive**
3. Im Organizer **Distribute App → App Store Connect → Upload**
4. In App Store Connect unter **TestFlight** eine interne Testgruppe anlegen,
   Tester hinzufügen und den Build auswählen

Version und Build stehen in `ios/App/App.xcodeproj/project.pbxproj`. Das Paket
nutzt Swift Package Manager, CocoaPods ist nicht nötig.

## Lizenzen

Der eigene Code steht unter „Alle Rechte vorbehalten" (`LICENSE`,
`package.json`: `UNLICENSED`). Die Lizenzen der Open-Source-Bausteine sammelt
beim Build das Plugin `thirdPartyLicenses` in `vite.config.ts`: alle Pakete, die
im Bundle landen, dazu `@capacitor/android` und `@capacitor/ios` und ein Abschnitt
für die Android-Bibliotheken von Google (Apache-2.0). Das Ergebnis liegt als
`dist/licenses.txt` neben der App und erscheint unter „Einstellungen → Über die
App → Lizenzen". Kommt ein neues Paket dazu, steht es nach dem nächsten Build
automatisch darin.

## Git-Workflow

Gearbeitet wird direkt auf `main`. Vor dem Commit `git status` und `git fetch`
ansehen — uncommittete oder fremde Änderungen werden nicht überschrieben. Ein
Commit pro Thema, die Nachricht auf Deutsch und benennt, was sich ändert und
warum. Nach dem Push führt die CI Lint, Tests und Build aus (siehe „Rechtsseiten
und Hosting"); den Lauf verfolgt `gh run list -L 1`. Kein Force-Push, keine
Änderungen an der Git-Historie.

## Rechtsseiten und Hosting

Die Web-Fassung der App wird nicht mehr weiterentwickelt. Der Workflow
`.github/workflows/deploy.yml` prüft bei jedem Push Lint, Tests und Build und
veröffentlicht danach nur noch `site/`: Startseite, Datenschutz,
Nutzungsbedingungen und Kontolöschung. Diese Seiten müssen erreichbar bleiben,
weil beide Stores sie verlangen. GitHub Pages braucht dafür ein öffentliches
Repo; soll das Repo privat werden, veröffentlicht `site/` stattdessen über
Cloudflare Pages, Netlify oder Vercel.

## Mess-Build und Mess-Schalter

Für Messungen am Gerät gibt es einen eigenen Build-Modus. Er schaltet die
Messhilfen in `src/perf.ts` und `src/perfStart.ts` ein (Marken nach
`console.info`, sichtbar in Logcat unter dem Tag `Capacitor/Console`):

```sh
VITE_DEBUG_PERF=1 npx vite build --mode perf && npx cap sync
```

Danach einen Debug-Build aufs Gerät bringen; der Mess-Modus `perf` bleibt
erlaubt, `production` nicht. Zwei Sperren verhindern, dass ein Schalter
ausgeliefert wird: `guardDebugReminders` in `vite.config.ts` prüft im Modus
`production` alle Variablen mit Präfix `VITE_DEBUG_` aus der Umgebung und aus
den `.env*`-Dateien, und `scripts/release-android.mjs` bricht bei jedem solchen
Schalter ab, auch im Probelauf.

Gemessen wird der Kaltstart über fünf Läufe (Median), den ersten Lauf nach einer
Installation verwerfen. Die Marken sind `bisStart`, `modulstart`, `init` und
`render`; daraus ergeben sich `auswerten`, `initDauer`, `renderDauer` und
`gesamt`. Auf Android kommt `chunk` aus dem Resource Timing hinzu, auf iOS
gibt es dafür keine Einträge. Den nativen Teil vor der Navigation misst
`adb shell am start -S -W de.cloudplay.hundeapp/.MainActivity` (`TotalTime`).
