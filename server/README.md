# R1 Aerodynamiklabor – Multiplayer-Server

Dieser Dienst ist die erste technische Grundlage für den Mehrspieler-Modus. Das bestehende Spiel bleibt eine statische GitHub-Pages-Anwendung; der WebSocket-Server muss separat bei einem Node.js-Host betrieben werden.

## Aktueller Umfang

- Öffentliche und private Lobbys
- Lobby-Modi `free` (Freifahrt) und `race` (Rennen)
- Bis zu **20 Spieler je Lobby**
- Private Lobbys erhalten einen sechsstelligen Einladungscode
- Beitreten, Verlassen, Host-Übergabe und öffentliche Lobby-Liste
- Spielerzustände werden mit maximal 20 Updates pro Sekunde weitergeleitet
- Health-Endpunkt unter `/health`

Die Fahrphysik ist in dieser ersten Ausbaustufe noch nicht serverautoritativ. Der Dienst vermittelt Lobby-Mitgliedschaften und Fahrzeugzustände; Rennregeln, Anti-Cheat und die Darstellung der fremden Fahrzeuge werden in den nächsten Integrationsschritten ergänzt.

## Lokal starten

Voraussetzung: Node.js 20 oder neuer.

```bash
npm install
CLIENT_ORIGIN=http://localhost:8000 npm run dev
```

Das Spiel kann lokal z. B. über einen statischen HTTP-Server auf Port 8000 geöffnet werden. Der Server läuft standardmäßig auf Port 3001.

## Deployment

GitHub Pages kann keinen dauerhaften Node.js-/WebSocket-Prozess ausführen. Diesen Ordner daher bei einem Node.js-Host (z. B. Render, Railway oder Fly.io) als eigenen Dienst bereitstellen und dort setzen:

- `NODE_VERSION=20`
- `CLIENT_ORIGIN=https://fischingerdominique-cpu.github.io`
- Startbefehl: `npm start`

Die spätere Browser-Integration benötigt die öffentliche HTTPS-Adresse dieses Dienstes (Socket.IO verbindet dann über WebSocket bzw. HTTP-Long-Polling).

## Geplante nächste Schritte

1. Server-URL konfigurierbar machen und Lobby-Menü in `index.html` integrieren.
2. Remote-Fahrzeuge in der 3D-Szene darstellen und Zustände interpolieren.
3. Rennstart, Runden-/Zielstatus und Ergebnisse serverseitig koordinieren.
4. Lasttests mit mehreren Clients sowie Reconnect-/Abbruchtests.
