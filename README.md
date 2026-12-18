# Hesi Rush – Online-Server

Mit diesem Paket läuft Hesi Rush auf deinem eigenen Server. Jeder mit dem Link kann mitfahren, ohne Anmeldung.

## Was ist drin

| Datei | Wofür |
|---|---|
| `index.html` | das Spiel |
| `map.json`, `keil.json` | Chemnitz-Karte und Keil-90-Modell |
| `server.js` | der Server: liefert das Spiel aus, verteilt die Positionen live, hält die Bestenliste |
| `package.json` | sagt dem Hoster, was installiert und gestartet wird |

## 1. Dateien zu GitHub hochladen

1. Die ZIP-Datei entpacken.
2. Auf github.com oben rechts auf **+** → **New repository**.
3. Als Namen z. B. `hesi-rush` eintragen → **Create repository**.
4. Auf der leeren Repository-Seite auf den Link **uploading an existing file** klicken.
5. Alle sechs Dateien (nicht den Ordner) ins Fenster ziehen → unten **Commit changes**.

## 2. Server bei Render starten

1. Auf render.com registrieren. Am einfachsten mit „Sign in with GitHub“.
2. Im Dashboard oben rechts **+ New** → **Web Service**.
3. Falls gefragt, GitHub verbinden. Dann das Repository `hesi-rush` auswählen → **Connect**.
4. Im Formular:
   - **Name:** z. B. `hesi-rush` (steht später im Link)
   - **Region:** Frankfurt (EU Central), falls angeboten
   - **Branch:** `main`
   - **Language:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** **Free**
5. Unten auf **Deploy** klicken. Nach 1–3 Minuten steht oben **Live**.
6. Oben auf der Seite des Dienstes steht dein Link, z. B. `https://hesi-rush-xxxx.onrender.com`. Das ist dein Spiel.

## 3. Spielen und teilen

- Link öffnen und an Freunde schicken. Rechts im HUD steht „🌐 ONLINE · X FAHRER“.
- Trag im Startmenü deinen Namen ein. Andere Spieler siehst du mit Namensschild (pinker Streifen = gerade im Run) und als hellblaue Punkte auf der Minimap.
- Andere Autos sind Geister: Man fährt durch sie hindurch. So gibt es keine unfairen Rempler durch die Verzögerung im Netz.
- Ihr seht euch, wenn ihr in derselben Welt seid: Autobahn, dieselbe Backroad-Variante, dieselbe Rennstrecke oder Chemnitz.
- Tageszeit, Wetter und Verkehr laufen bei jedem für sich.

## 4. Gut zu wissen (kostenloser Tarif)

- Nach 15 Minuten ohne Spieler schläft der Server ein. Der erste Aufruf danach dauert etwa eine Minute (Render zeigt so lange eine Ladeseite).
- Die Online-Bestenliste liegt im Speicher des Servers. Beim Einschlafen oder Neustart wird sie geleert. Deine eigenen Bestzeiten bleiben im Browser gespeichert.
- Pro Monat gibt es 750 kostenlose Stunden. Das reicht für einen Server rund um die Uhr.

## 5. Updates einspielen

Wenn das Spiel weiterentwickelt wird, bekommst du eine neue `index.html`:

1. Im Repository auf **Add file** → **Upload files**.
2. Die neue `index.html` reinziehen → **Commit changes**.
3. Render baut danach normalerweise von selbst neu. Falls nicht: im Render-Dashboard **Manual Deploy** → **Deploy latest commit**.

## Lokal testen (optional)

Node.js installieren, dann im Ordner:

```
npm install
npm start
```

Danach im Browser `http://localhost:3000` öffnen. Mit einem zweiten Tab siehst du dich selbst als zweiten Spieler.
