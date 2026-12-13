import { appendSnapshot, sampleSnapshots, SNAPSHOT_BUFFER_MS } from "./remote-motion.js";

(() => {
  "use strict";
  const SERVER = "https://aerodynamiklabor.onrender.com";
  let socket = null, currentRoom = null, inviteCode = "", lastSentAt = 0, countdownInterval = null, isPreparing = false, pendingCountdownEndsAt = null, startOverlay = null, raceStandings = [];
  const catalog = window.R1VehicleCatalog || { current: "r1", options: { r1: "R1 Rennstrecke" } };
  const vehicleNames = catalog.options || {};
  const storedVehicle = localStorage.getItem("aerolabor.fahrzeug");
  const storedColor = localStorage.getItem("r1mp.color") || "#1f6f8b";
  let localColor = /^#[0-9a-f]{6}$/i.test(storedColor) ? storedColor : "#1f6f8b";
  const profileId = (() => {
    const key = "r1mp.profileId";
    let id = localStorage.getItem(key);
    if (!/^[a-z0-9_-]{12,64}$/i.test(id || "")) {
      id = window.crypto?.randomUUID?.() || ("r1-" + Math.random().toString(36).slice(2) + Date.now().toString(36));
      localStorage.setItem(key, id);
    }
    return id;
  })();
  let localVehicle = Object.hasOwn(vehicleNames, storedVehicle) ? storedVehicle : catalog.current;
  const remotePlayers = new Map();
  let playerOrder = [];
  const PLAYER_COLORS = [
    [.12, .68, .95], [.95, .62, .12], [.68, .35, .92],
    [.15, .82, .48], [.95, .3, .48], [.78, .82, .88]
  ];

  function colorFor(id) {
    let hash = 0;
    for (const char of String(id)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return PLAYER_COLORS[hash % PLAYER_COLORS.length];
  }
  function upsertPlayer(meta) {
    if (!meta || !meta.id || meta.id === socket?.id) return null;
    let player = remotePlayers.get(meta.id);
    if (!player) {
      player = {
        id: meta.id, name: "Fahrer", color: "#1f6f8b",
        snapshots: [],
        lastFrame: performance.now(), wheel: 0
      };
    }
    player.name = meta.name || player.name;
    player.vehicle = meta.vehicle || player.vehicle || "r1";
    player.color = /^#[0-9a-f]{6}$/i.test(meta.color || "") ? meta.color : (player.color || "#1f6f8b");
    player.paused = !!meta.paused;
    remotePlayers.set(meta.id, player);
    if (meta.state) setRemoteState(meta.id, meta.state);
    return player;
  }
  function setRemoteState(id, state) {
    if (!id || id === socket?.id || !state) return;
    const fields = ["x", "y", "z", "yaw", "speed"];
    if (!fields.every(key => Number.isFinite(state[key]))) return;
    if (state.rpm != null && (!Number.isFinite(state.rpm) || state.rpm < 0 || state.rpm > 20000)) return;
    if (state.throttle != null && (!Number.isFinite(state.throttle) || state.throttle < 0 || state.throttle > 1)) return;
    const player = upsertPlayer({ id });
    if (!player) return;
    const snapshot = {
      x: state.x, y: state.y, z: state.z,
      yaw: state.yaw, speed: Math.max(0, state.speed),
      rpm: state.rpm == null ? 900 : state.rpm,
      throttle: state.throttle == null ? 0 : state.throttle
    };
    appendSnapshot(player, snapshot, performance.now());
  }
  function syncPlayers(players) {
    playerOrder = (players || []).map(item => item.id).filter(Boolean);
    const active = new Set();
    for (const item of players || []) {
      if (!item.id || item.id === socket?.id) continue;
      active.add(item.id);
      upsertPlayer(item);
    }
    for (const id of remotePlayers.keys()) if (!active.has(id)) remotePlayers.delete(id);
  }
  function getRemoteCars() {
    const now = performance.now(), cars = [];
    for (const [id, player] of remotePlayers) {
      if (!player.snapshots?.length) continue;
      // Keep the last known car position while its owner is paused or idle.
      // Presence is removed only by the authoritative player:left/room:state list.
      const elapsed = Math.max(0, now - player.lastFrame);
      const a = sampleSnapshots(player.snapshots, now - SNAPSHOT_BUFFER_MS);
      if (!a) continue;
      const renderAt = now - SNAPSHOT_BUFFER_MS;
      let before = null, after = null;
      for (const snapshot of player.snapshots) {
        if (snapshot.receivedAt <= renderAt) before = snapshot;
        if (snapshot.receivedAt >= renderAt) { after = snapshot; break; }
      }
      if (!before) before = player.snapshots[0];
      if (!after) after = player.snapshots.at(-1);
      const span = (after.receivedAt - before.receivedAt) / 1000;
      const motion = span > .02 ? {
        vx: Math.max(-200, Math.min(200, (after.x - before.x) / span)),
        vz: Math.max(-200, Math.min(200, (after.z - before.z) / span)),
        yawRate: Math.max(-4, Math.min(4, Math.atan2(Math.sin(after.yaw - before.yaw), Math.cos(after.yaw - before.yaw)) / span))
      } : { vx: Math.cos(a.yaw) * a.speed, vz: Math.sin(a.yaw) * a.speed, yawRate: 0 };
      while (player.snapshots.length > 2 && player.snapshots[1].receivedAt <= now - SNAPSHOT_BUFFER_MS) player.snapshots.shift();
      player.lastFrame = now;
      player.wheel = (player.wheel + a.speed * elapsed / 1000 / .34) % (Math.PI * 2);
      cars.push({
        id,
        x: a.x, y: a.y, z: a.z, psi: a.yaw,
        ...motion, speed: a.speed,
        rpm: a.rpm ?? 900, throttle: a.throttle ?? 0,
        mass: catalog.details?.[player.vehicle]?.mass || 1400,
        electric: catalog.details?.[player.vehicle]?.engine === "Elektro",
        paused: player.paused,
        dreh: player.wheel, lenk: 0,
        vehicle: player.vehicle,
        farbe: [1,3,5].map(i => parseInt(player.color.slice(i,i+2),16)/255)
      });
    }
    return cars;
  }
  function sendState(state) {
    if (!socket?.connected || !currentRoom) return;
    const now = performance.now();
    if (now - lastSentAt < 50) return;
    lastSentAt = now;
    socket.volatile.emit("player:state", state);
  }
  window.R1Multiplayer = { sendState, getRemoteCars, sendRaceProgress: data => { if (socket?.connected && currentRoom) socket.emit("player:race-progress", data); }, getRaceStandings: () => raceStandings.slice(), getLocalPlayerId: () => socket?.id || null, getPitSlot: () => { const i = playerOrder.indexOf(socket?.id); return i < 0 ? 0 : Math.min(19, i); }, isMultiplayer: false, beginCountdown: null, releaseCountdown: null, worldReady: () => { if (isPreparing && socket?.connected) { if (pendingCountdownEndsAt) window.R1Multiplayer.beginCountdown?.(pendingCountdownEndsAt); socket.emit("room:ready"); } }, getLocalColor: () => [1,3,5].map(i => parseInt(localColor.slice(i,i+2),16)/255), setPaused: paused => { if (socket?.connected && currentRoom) socket.emit("player:status", { paused: !!paused }); } };

  const style = document.createElement("style");
  style.textContent =
    "#r1mp-open{background:#ffab24;color:#14100a;border:0;padding:7px 12px;font:600 14px system-ui;cursor:pointer}\n" +
    "#r1mp-panel{position:fixed;z-index:10000;inset:5vh max(12px,calc((100vw - 520px)/2));max-height:90vh;overflow:auto;background:#111820;color:#e4eaf0;border:1px solid #394653;border-radius:12px;padding:18px;box-shadow:0 18px 70px #000b;font:14px/1.45 system-ui}\n" +
    "#r1mp-panel[hidden]{display:none}\n" +
    "#r1mp-panel h2{margin:0 0 12px;font-size:20px}#r1mp-panel label{display:block;margin:10px 0 4px;color:#aebdca}\n" +
    "#r1mp-panel input,#r1mp-panel select{width:100%;padding:9px;background:#202a34;color:#fff;border:1px solid #465462;border-radius:6px}\n" +
    "#r1mp-panel button{padding:9px 12px;border:0;border-radius:6px;background:#ffab24;color:#17120a;font-weight:700;cursor:pointer;margin:5px 5px 5px 0}\n" +
    "#r1mp-panel button.secondary{background:#2b3946;color:#e4eaf0}#r1mp-status{color:#aebdca;min-height:22px}\n" +
    "#r1mp-rooms{display:grid;gap:7px;margin-top:8px}.r1mp-room{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px;background:#202a34;border-radius:7px}\n" +
    "#r1mp-players{padding-left:20px}.r1mp-code{font-size:20px;letter-spacing:3px;color:#ffbd55}\n" +
    "#r1mp-chat{border:1px solid #394653;border-radius:8px;padding:10px;margin:12px 0}#r1mp-chat-log{height:150px;overflow:auto;display:flex;flex-direction:column;gap:6px;margin:8px 0;padding:7px;background:#0d141b;border-radius:6px}#r1mp-chat-log p{margin:0;overflow-wrap:anywhere}#r1mp-chat-log b{color:#ffbd55}#r1mp-chat-form{display:flex;gap:6px}#r1mp-chat-form input{flex:1;min-width:0}#r1mp-chat-form button{margin:0}\n" +
    "#r1mp-mode-description{color:#aebdca;font-size:13px}#r1mp-host-config{border:1px solid #394653;border-radius:8px;padding:10px;margin:12px 0}#r1mp-countdown-view{font-size:28px;font-weight:800;text-align:center;color:#ffbd55;padding:12px}" +
    "#r1mp-vehicle-details,#r1mp-room-vehicle-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:7px 0 12px;padding:10px;background:#18222c;border:1px solid #354453;border-radius:8px;font-size:12px;color:#aebdca}#r1mp-vehicle-details strong,#r1mp-room-vehicle-details strong{display:block;color:#f1f5f8;font-size:13px}#r1mp-vehicle-details .r1mp-spec-title,#r1mp-room-vehicle-details .r1mp-spec-title{grid-column:1/-1;color:#ffbd55;font-weight:700;font-size:13px}" +
    "#r1mp-start-overlay{position:fixed;z-index:20000;inset:0;display:flex;align-items:center;justify-content:center;background:#071019dd;color:#ffbd55;font:800 clamp(30px,7vw,72px)/1.2 system-ui;text-align:center;padding:24px;pointer-events:all}" +
    "#r1mp-start-overlay[hidden]{display:none}";
  document.head.append(style);
  const panel = document.createElement("section");
  panel.id = "r1mp-panel"; panel.hidden = true;
  panel.innerHTML = [
    "<h2>R1 Multiplayer</h2>",
    "<div id=\"r1mp-status\">Noch nicht verbunden.</div>",
    "<div id=\"r1mp-setup\">",
    "<label for=\"r1mp-name\">Dein Fahrername</label><input id=\"r1mp-name\" maxlength=\"20\" value=\"Fahrer\">",
    "<label for=\"r1mp-vehicle\">Dein Auto</label><select id=\"r1mp-vehicle\"></select><div id=\"r1mp-vehicle-details\" aria-live=\"polite\"></div>",
    "<label for=\"r1mp-color\">Deine Lackfarbe</label><input id=\"r1mp-color\" type=\"color\" value=\"#1f6f8b\">",
    "<p id=\"r1mp-car-note\">Jeder fährt sein eigenes Auto. Bei einem Modellwechsel wird die Seite einmal neu geladen.</p>",
    "<label for=\"r1mp-mode\">Spielmodus</label><select id=\"r1mp-mode\"><option value=\"free\">Freie Fahrt</option><option value=\"race\">Rennen</option></select>",
    "<label for=\"r1mp-map\">Map</label><select id=\"r1mp-map\"><option value=\"offen\">Offene Welt</option><option value=\"autobahn\">Autobahn</option><option value=\"berlin\">Berlin-Mitte (OSM)</option><option value=\"waldring\">Waldring</option><option value=\"bergkurs\">Bergkurs</option><option value=\"seenschleife\">Seenschleife</option><option value=\"hochland\">Hochland</option><option value=\"grossring\">Großer Ring</option><option value=\"flugfeld\">Flugfeld</option><option value=\"speedring\">Speedring</option><option value=\"kuestenpass\">Küstenpass</option><option value=\"wuestenpiste\">Wüstenpiste</option><option value=\"schneepass\">Schneepass</option><option value=\"stadtkurs\">Stadtkurs</option><option value=\"waldsprint\">Waldsprint</option><option value=\"kuestenring\">Küstenring</option><option value=\"eissee\">Eissee-Rallye</option><option value=\"dschungelpfad\">Dschungelpfad</option><option value=\"duenenrallye\">Dünenrallye</option></select><label for=\"r1mp-weather\">Wetter</label><select id=\"r1mp-weather\"><option value=\"trocken\">Trocken</option><option value=\"nass\">Nasse Fahrbahn</option><option value=\"regen\">Regen</option><option value=\"stark\">Starkregen</option><option value=\"nebel\">Nebel</option><option value=\"schnee\">Schneefall</option><option value=\"sand\">Sandsturm</option></select>",
    "<label for=\"r1mp-laps\">Runden</label><select id=\"r1mp-laps\"><option value=\"3\">3 Runden</option><option value=\"5\">5 Runden</option><option value=\"10\">10 Runden</option><option value=\"20\">20 Runden</option></select>",
    "<label for=\"r1mp-countdown\">Start-Countdown</label><select id=\"r1mp-countdown\"><option value=\"5\">5 Sekunden</option><option value=\"10\">10 Sekunden</option></select>",
    "<label for=\"r1mp-visibility\">Lobby</label><select id=\"r1mp-visibility\"><option value=\"public\">Öffentlich</option><option value=\"private\">Privat (Einladungscode)</option></select>",
    "<button id=\"r1mp-create\">Lobby erstellen</button>",
    "<label for=\"r1mp-code\">Mit Einladungscode beitreten</label><input id=\"r1mp-code\" maxlength=\"6\" placeholder=\"6-stelliger Code\">",
    "<button id=\"r1mp-join-code\" class=\"secondary\">Beitreten</button>",
    "<h3>Öffentliche Lobbys</h3><div id=\"r1mp-rooms\">Lade Lobbys …</div>",
    "<h3>Ranglisten</h3><label for=\"r1mp-lb-type\">Kategorie</label><select id=\"r1mp-lb-type\"><option value=\"xp\">Erfahrungspunkte</option><option value=\"wins\">Siege</option><option value=\"best-times\">Bestzeiten</option></select><button id=\"r1mp-lb-load\" class=\"secondary\">Rangliste laden</button><ol id=\"r1mp-lb-list\"></ol>",
    "</div>",
    "<div id=\"r1mp-inside\" hidden>",
    "<p>Du bist in einer Lobby. Spieler: <strong id=\"r1mp-count\">1/20</strong></p>",
    "<p id=\"r1mp-mode-description\"></p>",
    "<div id=\"r1mp-own-car\"><h3>Dein Auto</h3><label for=\"r1mp-room-vehicle\">Fahrzeugmodell</label><select id=\"r1mp-room-vehicle\"></select><div id=\"r1mp-room-vehicle-details\" aria-live=\"polite\"></div><label for=\"r1mp-room-color\">Fahrzeugfarbe</label><input id=\"r1mp-room-color\" type=\"color\" value=\"#1f6f8b\"></div>",
    "<div id=\"r1mp-host-config\"><label for=\"r1mp-room-mode\">Spielmodus (nur Host)</label><select id=\"r1mp-room-mode\"><option value=\"free\">Freie Fahrt</option><option value=\"race\">Rennen</option></select><label for=\"r1mp-room-map\">Map (nur Host)</label><select id=\"r1mp-room-map\"><option value=\"offen\">Offene Welt</option><option value=\"autobahn\">Autobahn</option><option value=\"berlin\">Berlin-Mitte (OSM)</option><option value=\"waldring\">Waldring</option><option value=\"bergkurs\">Bergkurs</option><option value=\"seenschleife\">Seenschleife</option><option value=\"hochland\">Hochland</option><option value=\"grossring\">Großer Ring</option><option value=\"flugfeld\">Flugfeld</option><option value=\"speedring\">Speedring</option><option value=\"kuestenpass\">Küstenpass</option><option value=\"wuestenpiste\">Wüstenpiste</option><option value=\"schneepass\">Schneepass</option><option value=\"stadtkurs\">Stadtkurs</option><option value=\"waldsprint\">Waldsprint</option><option value=\"kuestenring\">Küstenring</option><option value=\"eissee\">Eissee-Rallye</option><option value=\"dschungelpfad\">Dschungelpfad</option><option value=\"duenenrallye\">Dünenrallye</option></select><label for=\"r1mp-room-weather\">Wetter (nur Host)</label><select id=\"r1mp-room-weather\"><option value=\"trocken\">Trocken</option><option value=\"nass\">Nasse Fahrbahn</option><option value=\"regen\">Regen</option><option value=\"stark\">Starkregen</option><option value=\"nebel\">Nebel</option><option value=\"schnee\">Schneefall</option><option value=\"sand\">Sandsturm</option></select><label for=\"r1mp-room-laps\">Runden</label><select id=\"r1mp-room-laps\"><option value=\"3\">3 Runden</option><option value=\"5\">5 Runden</option><option value=\"10\">10 Runden</option><option value=\"20\">20 Runden</option></select><label for=\"r1mp-room-countdown\">Countdown</label><select id=\"r1mp-room-countdown\"><option value=\"5\">5 Sekunden</option><option value=\"10\">10 Sekunden</option></select></div><p id=\"r1mp-config-readonly\" hidden></p><p id=\"r1mp-countdown-view\" hidden></p>",
    "<p id=\"r1mp-invite\" hidden>Einladungscode: <span class=\"r1mp-code\" id=\"r1mp-invite-code\"></span> <button type=\"button\" id=\"r1mp-copy-invite\">Code kopieren</button></p>",
    "<ul id=\"r1mp-players\"></ul>",
    "<section id=\"r1mp-chat\"><h3>Lobby-Chat</h3><div id=\"r1mp-chat-log\" role=\"log\" aria-live=\"polite\"></div><form id=\"r1mp-chat-form\"><input id=\"r1mp-chat-input\" maxlength=\"240\" placeholder=\"Nachricht schreiben …\" autocomplete=\"off\"><button type=\"submit\">Senden</button></form></section>",
    "<button id=\"r1mp-start\">Spiel starten</button>",
    "<button id=\"r1mp-leave\" class=\"secondary\">Lobby verlassen</button>",
    "</div>",
    "<button id=\"r1mp-close\" class=\"secondary\">Schließen</button>"
  ].join("");
  const OSM_MAPS = [["berlin", "Berlin-Mitte (OSM)"], ["hamburg", "Hamburg (OSM)"], ["munich", "München (OSM)"], ["amsterdam", "Amsterdam (OSM)"]], OPEN_MAPS = ["offen", "autobahn", ...OSM_MAPS.map(([id]) => id)];
  for (const id of ["r1mp-map", "r1mp-room-map"]) for (const [value, label] of OSM_MAPS.slice(1)) panel.querySelector("#" + id)?.append(Object.assign(document.createElement("option"), { value, textContent: label }));
  document.body.append(panel);
  const $ = id => document.getElementById(id);
  function status(message) { $("r1mp-status").textContent = message; }
  function renderVehicleDetails(id, targetId) {
    const root = $(targetId);
    if (!root) return;
    root.replaceChildren();
    const data = catalog.details?.[id];
    if (!data) return;
    const title = document.createElement("div");
    title.className = "r1mp-spec-title";
    title.textContent = vehicleNames[id] || "Fahrzeugdaten";
    root.append(title);
    const specs = [
      ["Motor", data.engine],
      ["Gewicht", data.mass.toLocaleString("de-DE") + " kg"],
      ["Luftwiderstand", "Cw " + data.drag.toFixed(3)],
      ["Stirnfläche", data.area.toFixed(2).replace(".", ",") + " m²"],
      ["Serienreifen", data.tires]
    ];
    if (data.drivetrain) specs.push(["Serienantrieb", data.drivetrain === "allrad" ? "Allrad" : data.drivetrain]);
    for (const [label, value] of specs) {
      const item = document.createElement("div");
      const heading = document.createElement("span");
      heading.textContent = label;
      const strong = document.createElement("strong");
      strong.textContent = value;
      item.append(heading, strong);
      root.append(item);
    }
    const tune = catalog.getTuning?.(id) || (id === catalog.current ? catalog.tuning : null);
    if (tune) {
      const heading = document.createElement("div");
      heading.className = "r1mp-spec-title";
      heading.textContent = tune.customized ? "Dein Setup für dieses Auto" : "Serien-Setup";
      root.append(heading);
      const z = (value, digits = 0) => value.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
      const time = value => value === null ? "–" : z(value, 1) + " s";
      const tuneSpecs = [
        ["Leistung", z(tune.power) + " PS"],
        ["Leistung in kW", z(tune.powerKw) + " kW"],
        ["Höchstleistung bei", z(tune.powerRpm) + " /min"],
        ["Drehmoment", z(tune.torque) + " Nm"],
        ...(tune.displacement ? [["Hubraum", z(tune.displacement) + " cm³"]] : []),
        ["Drehzahlgrenze", z(tune.redline) + " /min"],
        ["Fahrzeuggewicht", z(tune.mass) + " kg"],
        ["Schwerpunkthöhe", z(tune.centerOfGravity * 100, 1) + " cm"],
        ["Leistungsgewicht", z(tune.powerToWeight, 2) + " kg/PS"],
        ["0–100 km/h", time(tune.t100)],
        ["0–200 km/h", time(tune.t200)],
        ["Höchstgeschwindigkeit", z(tune.vmax) + " km/h"],
        ["Wankneigung", z(tune.wankGradient, 2) + " °/g"],
        ["Motor", tune.engine + " · " + tune.engineType],
        ...(tune.charger ? [[tune.engine === "Turbolader" ? "Turbolader" : "Aufladung", tune.charger]] : []),
        ...(tune.boost ? [["Ladedruck", tune.boost]] : []),
        ...(tune.fuel ? [["Kraftstoff", tune.fuel]] : []),
        ...(tune.map ? [["Motorkennfeld", tune.map]] : []),
        ...(tune.exhaust ? [["Abgasanlage", tune.exhaust]] : []),
        ["Getriebe", tune.gearbox],
        ["Antrieb", tune.drivetrain],
        ["Reifen", tune.tires],
        ["Fahrwerk", tune.suspension],
        ["Fahrzeughöhe", tune.rideHeight],
        ["Reifendruck", tune.tirePressure],
        ["Sturz", tune.camber],
        ["Differenzialsperre", tune.differential]
      ];
      for (const [label, value] of tuneSpecs) {
        const item = document.createElement("div");
        const heading = document.createElement("span");
        heading.textContent = label;
        const strong = document.createElement("strong");
        strong.textContent = value;
        item.append(heading, strong);
        root.append(item);
      }
    }
  }
  function showRoom(data) {
    if (!data?.room) return;
    currentRoom = data.room;
    raceStandings = (data.players || []).map(p => ({ ...p, race: p.race || { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false } }));
    syncPlayers(data.players || []);
    $("r1mp-setup").hidden = true; $("r1mp-inside").hidden = false;
    $("r1mp-count").textContent = data.room.playerCount + "/" + data.room.maxPlayers;
    const mapNames = { offen:"Offene Welt", autobahn:"Autobahn", waldring:"Waldring", bergkurs:"Bergkurs", seenschleife:"Seenschleife", hochland:"Hochland", grossring:"Großer Ring", flugfeld:"Flugfeld", speedring:"Speedring", kuestenpass:"Küstenpass", wuestenpiste:"Wüstenpiste", schneepass:"Schneepass", stadtkurs:"Stadtkurs", berlin:"Berlin-Mitte (OSM)", hamburg:"Hamburg (OSM)", munich:"München (OSM)", amsterdam:"Amsterdam (OSM)", waldsprint:"Waldsprint", kuestenring:"Küstenring", eissee:"Eissee-Rallye", dschungelpfad:"Dschungelpfad", duenenrallye:"Dünenrallye" };
    const isHost = data.room.hostId === socket?.id;
    const mapName = mapNames[data.room.map] || data.room.map;
    const weatherNames = { trocken: "Trocken", nass: "Nasse Fahrbahn", regen: "Regen", stark: "Starkregen", nebel: "Nebel", schnee: "Schneefall", sand: "Sandsturm" };
    const weatherName = weatherNames[data.room.weather] || "Trocken";
    $("r1mp-mode-description").textContent = (data.room.mode === "race" ? "Rennen" : "Freie Fahrt") + " · " + mapName + " · Wetter: " + weatherName + (data.room.mode === "race" ? " · " + data.room.laps + " Runden" : "") + " · Start-Countdown: " + data.room.countdownSeconds + " Sekunden";
    $("r1mp-host-config").hidden = !isHost || !!data.room.preparing || !!data.room.started || !!data.room.countdownEndsAt;
    $("r1mp-config-readonly").hidden = isHost || !!data.room.preparing || !!data.room.countdownEndsAt || !!data.room.started;
    $("r1mp-config-readonly").textContent = "Lobby-Einstellungen: " + (data.room.mode === "race" ? "Rennen" : "Freie Fahrt") + " · " + mapName + " · Wetter: " + weatherName + (data.room.mode === "race" ? " · " + data.room.laps + " Runden" : "") + " · " + data.room.countdownSeconds + " Sekunden Countdown. Nur der Host kann das ändern.";
    $("r1mp-room-mode").value = data.room.mode;
    $("r1mp-room-map").value = data.room.map;
    $("r1mp-room-weather").value = data.room.weather || "trocken";
    $("r1mp-room-laps").value = String(data.room.laps || 3);
    $("r1mp-room-countdown").value = String(data.room.countdownSeconds || 5);
    $("r1mp-start").hidden = !isHost || !!data.room.preparing || !!data.room.started || !!data.room.countdownEndsAt;
    $("r1mp-own-car").hidden = !!data.room.preparing || !!data.room.countdownEndsAt || !!data.room.started;
    $("r1mp-room-vehicle").value = localVehicle;
    $("r1mp-room-color").value = localColor;
    renderVehicleDetails(localVehicle, "r1mp-room-vehicle-details");
    renderVehicleDetails(localVehicle, "r1mp-vehicle-details");
    $("r1mp-room-vehicle").disabled = !!data.room.preparing || !!data.room.countdownEndsAt || !!data.room.started;
    $("r1mp-room-color").disabled = !!data.room.preparing || !!data.room.countdownEndsAt || !!data.room.started;
    renderChatMessages(data.chatMessages || []);
    $("r1mp-players").replaceChildren();
    (data.players || []).forEach(p => {
      const li = document.createElement("li");
      const color = /^#[0-9a-f]{6}$/i.test(p.color || "") ? p.color : "#1f6f8b";
      const swatch = document.createElement("span");
      swatch.style.cssText = "display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:7px;background:" + color + ";border:1px solid #fff8";
      const name = document.createElement("span");
      name.textContent = p.name + (p.id === data.room.hostId ? " (Host)" : "") + (p.paused ? " · pausiert" : "") + " · " + (vehicleNames[p.vehicle] || "R1");
      li.append(swatch, name);
      $("r1mp-players").append(li);
    });
    const isPrivate = data.room.visibility === "private";
    $("r1mp-invite").hidden = !isPrivate;
    if (isPrivate && inviteCode) $("r1mp-invite-code").textContent = inviteCode;
  }
  function appendChatMessage(message) {
    if (!message || typeof message.text !== "string") return;
    const log = $("r1mp-chat-log");
    const line = document.createElement("p");
    const author = document.createElement("b");
    author.textContent = (message.name || "Fahrer") + ": ";
    const body = document.createElement("span");
    body.textContent = message.text;
    line.append(author, body);
    log.append(line);
    while (log.children.length > 50) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight;
  }
  function renderChatMessages(messages) {
    const log = $("r1mp-chat-log");
    if (!log) return;
    log.replaceChildren();
    (messages || []).slice(-30).forEach(appendChatMessage);
  }
  async function loadLeaderboard() {
    const root = $("r1mp-lb-list");
    root.textContent = "Lade Rangliste …";
    try {
      const type = $("r1mp-lb-type").value;
      const response = await fetch(SERVER + "/leaderboard?type=" + encodeURIComponent(type));
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Rangliste nicht verfügbar.");
      root.replaceChildren();
      if (!data.entries?.length) { root.textContent = "Noch keine Ergebnisse vorhanden."; return; }
      data.entries.forEach((entry) => {
        const item = document.createElement("li");
        let detail = "";
        if (type === "xp") detail = (entry.xp || 0) + " XP";
        else if (type === "wins") detail = (entry.wins || 0) + " Siege";
        else {
          const time = ((entry.best_time_ms || 0) / 1000).toFixed(2).replace(".", ",") + " s";
          detail = time + " · " + entry.map + " · " + entry.laps + " Runden";
        }
        item.textContent = (entry.name || "Fahrer") + " — " + detail;
        root.append(item);
      });
    } catch (error) {
      root.textContent = error.message || "Rangliste konnte nicht geladen werden. Datenbankverbindung prüfen.";
    }
  }
  function renderRooms(rooms) {
    const root = $("r1mp-rooms"); root.replaceChildren();
    if (!rooms?.length) { root.textContent = "Noch keine öffentlichen Lobbys vorhanden."; return; }
    rooms.forEach(room => {
      const row = document.createElement("div"); row.className = "r1mp-room";
      const info = document.createElement("span");
      const mapNames = { offen:"Offene Welt", berlin:"Berlin-Mitte (OSM)", hamburg:"Hamburg (OSM)", munich:"München (OSM)", amsterdam:"Amsterdam (OSM)", waldsprint:"Waldsprint", kuestenring:"Küstenring", eissee:"Eissee-Rallye", dschungelpfad:"Dschungelpfad", duenenrallye:"Dünenrallye" };
      const mapName = mapNames[room.map] || room.map;
      const weatherNames = { trocken: "Trocken", nass: "Nass", regen: "Regen", stark: "Starkregen", nebel: "Nebel", schnee: "Schnee", sand: "Sand" };
      info.textContent = room.name + " · " + (room.mode === "race" ? "Rennen" : "Freifahrt") + " · " + mapName + " · " + (weatherNames[room.weather] || "Trocken") + " · " + room.playerCount + "/" + room.maxPlayers;
      const btn = document.createElement("button"); btn.textContent = "Beitreten"; btn.disabled = room.playerCount >= room.maxPlayers;
      btn.addEventListener("click", () => join({ roomId: room.id }));
      row.append(info, btn); root.append(row);
    });
  }
  function initSocket() {
    if (socket) return;
    socket = window.io(SERVER, { transports: ["websocket", "polling"], reconnection: true });
    socket.on("connect", () => {
      if (currentRoom) {
        currentRoom = null; inviteCode = ""; remotePlayers.clear(); raceStandings = [];
        $("r1mp-setup").hidden = false; $("r1mp-inside").hidden = true;
        status("Wieder verbunden. Bitte tritt deiner Lobby erneut bei.");
      } else status("Verbunden. Öffentliche Lobbys werden geladen.");
      socket.emit("rooms:request");
    });
    socket.on("connect_error", e => status("Verbindung fehlgeschlagen: " + e.message));
    socket.on("disconnect", () => {
      remotePlayers.clear(); raceStandings = [];
      status("Verbindung unterbrochen – bitte nach dem Wiederverbinden erneut beitreten.");
    });
    socket.on("rooms:list", renderRooms);
    socket.on("room:state", showRoom);
    socket.on("room:race-state", data => { raceStandings = data?.players || []; });
    socket.on("room:chat-message", message => appendChatMessage(message));
    socket.on("room:preparing", data => {
      if (!currentRoom || !data?.config || typeof window.r1MultiplayerPrepareGame !== "function") return;
      isPreparing = true;
      window.R1Multiplayer.isMultiplayer = true;
      currentRoom = data.config;
      panel.hidden = true;
      window.r1MultiplayerPrepareGame(data.config);
    });
    socket.on("room:countdown", data => {
      if (!currentRoom || !data?.endsAt) return;
      pendingCountdownEndsAt = data.endsAt;
      currentRoom = { ...currentRoom, ...(data.config || {}), countdownEndsAt: data.endsAt };
      panel.hidden = true;
      window.R1Multiplayer.beginCountdown?.(data.endsAt);
      $("r1mp-host-config").hidden = true;
      $("r1mp-config-readonly").hidden = true;
      $("r1mp-start").hidden = true;
      $("r1mp-countdown-view").hidden = false;
      if (!startOverlay) {
        startOverlay = document.createElement("div");
        startOverlay.id = "r1mp-start-overlay";
        startOverlay.setAttribute("role", "status");
        document.body.append(startOverlay);
      }
      startOverlay.hidden = false;
      if (countdownInterval) clearInterval(countdownInterval);
      const update = () => {
        const left = Math.max(0, Math.ceil((data.endsAt - Date.now()) / 1000));
        const text = left > 0 ? "Start in " + left + " …" : "Warte auf andere Spieler …";
        startOverlay.textContent = text;
        $("r1mp-countdown-view").textContent = text;
      };
      update(); countdownInterval = setInterval(update, 100);
      status("Countdown läuft bereits während des Weltaufbaus.");
    });
    socket.on("room:waiting", () => {
      if (startOverlay) startOverlay.textContent = "Warte auf andere Spieler …";
      $("r1mp-countdown-view").textContent = "Warte auf andere Spieler …";
    });
    socket.on("room:start-cancelled", data => {
      if (countdownInterval) clearInterval(countdownInterval);
      countdownInterval = null;
      isPreparing = false;
      pendingCountdownEndsAt = null;
      if (startOverlay) startOverlay.remove();
      startOverlay = null;
      window.R1Multiplayer.isMultiplayer = false;
      $("r1mp-countdown-view").hidden = true;
      status(data?.reason || "Start abgebrochen.");
      if (currentRoom) socket.emit("rooms:request");
    });
    socket.on("room:started", data => {
      if (countdownInterval) clearInterval(countdownInterval);
      countdownInterval = null;
      $("r1mp-countdown-view").hidden = true;
      isPreparing = false;
      pendingCountdownEndsAt = null;
      if (startOverlay) startOverlay.remove();
      startOverlay = null;
      window.R1Multiplayer.releaseCountdown?.();
      if (!data?.config) return status("Spielstart konnte nicht bestätigt werden.");
      currentRoom = data.config;
    });
    socket.on("player:left", data => {
      if (data?.playerId) remotePlayers.delete(data.playerId);
      if (currentRoom) socket.emit("rooms:request");
    });
    socket.on("player:joined", player => upsertPlayer(player));
    socket.on("player:state", data => setRemoteState(data?.playerId, data?.state));
    socket.on("player:status", data => { const player = remotePlayers.get(data?.playerId); if (player) player.paused = !!data.paused; });
  }
  function connect() {
    if (socket) {
      if (socket.connected) { status("Verbunden mit dem Multiplayer-Server."); socket.emit("rooms:request"); }
      else status("Verbindung wird aufgebaut …");
      return;
    }
    status("Verbinde mit Render …");
    if (window.io) { initSocket(); return; }
    const script = document.createElement("script");
    script.src = SERVER + "/socket.io/socket.io.js";
    script.onload = initSocket;
    script.onerror = () => status("Socket.IO-Client konnte nicht geladen werden.");
    document.head.append(script);
  }
  function join(args) {
    if (!socket?.connected) return status("Noch nicht mit dem Server verbunden.");
    socket.emit("room:join", { ...args, profileId, playerName: $("r1mp-name").value.trim() || "Fahrer", vehicle: localVehicle, color: localColor }, res => {
      if (!res?.ok) status(res?.error || "Beitritt fehlgeschlagen.");
      else {
        currentRoom = res.room; inviteCode = args.code || "";
        status("Lobby beigetreten. Ihr könnt jetzt gemeinsam starten.");
      }
    });
  }

  const header = document.querySelector("header");
  if (header) { const btn = document.createElement("button"); btn.id = "r1mp-open"; btn.type = "button"; btn.textContent = "Multiplayer"; header.append(btn); }
  const vehicleSelect = $("r1mp-vehicle"), roomVehicleSelect = $("r1mp-room-vehicle");
  Object.entries(vehicleNames).forEach(([id, name]) => {
    const option = document.createElement("option"); option.value = id; option.textContent = name; vehicleSelect.append(option);
    const roomOption = document.createElement("option"); roomOption.value = id; roomOption.textContent = name; roomVehicleSelect.append(roomOption);
  });
  vehicleSelect.value = localVehicle;
  $("r1mp-color").value = localColor;
  renderVehicleDetails(localVehicle, "r1mp-vehicle-details");
  renderVehicleDetails(localVehicle, "r1mp-room-vehicle-details");
  roomVehicleSelect.value = localVehicle;
  $("r1mp-room-color").value = localColor;
  vehicleSelect.addEventListener("change", () => {
    renderVehicleDetails(vehicleSelect.value, "r1mp-vehicle-details");
    if (currentRoom) { status("Bitte Lobby zuerst verlassen, um das Auto zu wechseln."); vehicleSelect.value = catalog.current; return; }
    localStorage.setItem("aerolabor.fahrzeug", vehicleSelect.value);
    status("Auto wird übernommen … die Seite lädt einmal neu.");
    window.location.reload();
  });
  $("r1mp-color").addEventListener("input", () => {
    localColor = $("r1mp-color").value;
    $("r1mp-room-color").value = localColor;
    localStorage.setItem("r1mp.color", localColor);
  });
  function updateOwnCar() {
    if (!currentRoom || currentRoom.started || currentRoom.preparing || currentRoom.countdownEndsAt) return;
    const chosen = roomVehicleSelect.value;
    if (!Object.hasOwn(vehicleNames, chosen)) return;
    if (typeof window.r1SetMultiplayerVehicle === "function" && !window.r1SetMultiplayerVehicle(chosen)) return status("Fahrzeug konnte nicht gewechselt werden.");
    localVehicle = chosen;
    localColor = $("r1mp-room-color").value;
    localStorage.setItem("aerolabor.fahrzeug", localVehicle);
    localStorage.setItem("r1mp.color", localColor);
    socket.emit("player:update-vehicle", { vehicle: localVehicle, color: localColor }, res => { if (!res?.ok) status(res?.error || "Fahrzeug konnte nicht gespeichert werden."); });
    status("Dein Auto wurde aktualisiert.");
  }
  roomVehicleSelect.addEventListener("change", () => { updateOwnCar(); renderVehicleDetails(roomVehicleSelect.value, "r1mp-room-vehicle-details"); });
  $("r1mp-room-color").addEventListener("input", updateOwnCar);
  $("r1mp-open").addEventListener("click", () => { panel.hidden = false; connect(); });
  $("r1mp-close").addEventListener("click", () => panel.hidden = true);
  $("r1mp-create").addEventListener("click", () => {
    if (!socket?.connected) return status("Noch nicht verbunden.");
    socket.emit("room:create", {
      mode: $("r1mp-mode").value, map: $("r1mp-map").value, weather: $("r1mp-weather").value, laps: $("r1mp-laps").value,
      countdownSeconds: Number($("r1mp-countdown").value), visibility: $("r1mp-visibility").value,
      playerName: $("r1mp-name").value.trim() || "Fahrer", vehicle: $("r1mp-vehicle").value,
      color: localColor, profileId, maxPlayers: 20
    }, res => {
      if (!res?.ok) status(res?.error || "Lobby konnte nicht erstellt werden.");
      else {
        currentRoom = res.room; inviteCode = res.room.code || "";
        status("Lobby erstellt. Lade Mitspieler ein.");
        if (inviteCode) { $("r1mp-invite").hidden = false; $("r1mp-invite-code").textContent = inviteCode; }
      }
    });
  });
  $("r1mp-join-code").addEventListener("click", () => join({ code: $("r1mp-code").value.trim() }));
  $("r1mp-lb-load").addEventListener("click", loadLeaderboard);
  $("r1mp-copy-invite").addEventListener("click", async () => {
    if (!inviteCode) return;
    try {
      await navigator.clipboard.writeText(inviteCode);
      status("Einladungscode wurde kopiert.");
    } catch {
      status("Kopieren nicht möglich. Bitte den angezeigten Code manuell teilen.");
    }
  });
  $("r1mp-chat-form").addEventListener("submit", event => {
    event.preventDefault();
    const text = $("r1mp-chat-input").value.trim();
    if (!text || !socket?.connected || !currentRoom) return;
    socket.emit("room:chat-send", { text }, result => {
      if (!result?.ok) status(result?.error || "Nachricht konnte nicht gesendet werden.");
      else $("r1mp-chat-input").value = "";
    });
  });

  function updateRoomConfig() {
    if (!currentRoom || currentRoom.hostId !== socket?.id) return;
    socket.emit("room:update-config", {
      mode: $("r1mp-room-mode").value,
      map: $("r1mp-room-map").value,
      weather: $("r1mp-room-weather").value,
      laps: $("r1mp-room-laps").value,
      countdownSeconds: Number($("r1mp-room-countdown").value)
    }, res => { if (!res?.ok) status(res?.error || "Einstellungen konnten nicht gespeichert werden."); });
  }
  ["r1mp-room-mode", "r1mp-room-map", "r1mp-room-weather", "r1mp-room-laps", "r1mp-room-countdown"].forEach(id => {
    $(id).addEventListener("change", () => {
      if (id === "r1mp-room-mode" && $("r1mp-room-mode").value === "race" && OPEN_MAPS.includes($("r1mp-room-map").value)) {
        $("r1mp-room-map").value = "waldring";
      } else if (id === "r1mp-room-map" && $("r1mp-room-mode").value === "race" && OPEN_MAPS.includes($("r1mp-room-map").value)) {
        $("r1mp-room-mode").value = "free";
      }
      updateRoomConfig();
    });
  });
  $("r1mp-mode").addEventListener("change", () => {
    $("r1mp-map").value = $("r1mp-mode").value === "race" ? "waldring" : "offen";
  });

  $("r1mp-start").addEventListener("click", () => {
    if (!currentRoom) return status("Du bist gerade in keiner Lobby.");
    if (currentRoom.hostId !== socket?.id) return status("Nur der Host kann das Spiel starten.");
    socket.emit("room:start", {}, res => { if (!res?.ok) status(res?.error || "Start konnte nicht ausgelöst werden."); });
  });
  $("r1mp-leave").addEventListener("click", () => {
    socket?.emit("room:leave"); currentRoom = null; inviteCode = ""; remotePlayers.clear();
    isPreparing = false; pendingCountdownEndsAt = null;
    window.R1Multiplayer.isMultiplayer = false;
    if (countdownInterval) clearInterval(countdownInterval);
    countdownInterval = null;
    if (startOverlay) startOverlay.remove();
    startOverlay = null;
    $("r1mp-countdown-view").hidden = true;
    $("r1mp-setup").hidden = false; $("r1mp-inside").hidden = true;
    status("Lobby verlassen."); socket?.emit("rooms:request");
  });
})();
