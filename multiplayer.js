(() => {
  "use strict";
  const SERVER = "https://aerodynamiklabor.onrender.com";
  let socket = null, currentRoom = null, inviteCode = "", lastSentAt = 0;
  const remotePlayers = new Map();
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
        id: meta.id, name: "Fahrer", color: colorFor(meta.id),
        current: null, target: null, updatedAt: 0,
        lastFrame: performance.now(), wheel: 0
      };
    }
    player.name = meta.name || player.name;
    remotePlayers.set(meta.id, player);
    if (meta.state) setRemoteState(meta.id, meta.state);
    return player;
  }
  function setRemoteState(id, state) {
    if (!id || id === socket?.id || !state) return;
    const fields = ["x", "y", "z", "yaw", "speed"];
    if (!fields.every(key => Number.isFinite(state[key]))) return;
    const player = upsertPlayer({ id });
    if (!player) return;
    player.target = {
      x: state.x, y: state.y, z: state.z,
      yaw: state.yaw, speed: Math.max(0, state.speed)
    };
    if (!player.current) player.current = { ...player.target };
    player.updatedAt = performance.now();
  }
  function syncPlayers(players) {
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
      if (!player.target || !player.current) continue;
      if (now - player.updatedAt > 10000) { remotePlayers.delete(id); continue; }
      const elapsed = Math.max(0, now - (player.lastFrame || now));
      const alpha = 1 - Math.exp(-elapsed / 90);
      const a = player.current, b = player.target;
      a.x += (b.x - a.x) * alpha;
      a.y += (b.y - a.y) * alpha;
      a.z += (b.z - a.z) * alpha;
      const yawDiff = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
      a.yaw += yawDiff * alpha;
      a.speed += (b.speed - a.speed) * alpha;
      player.lastFrame = now;
      player.wheel = (player.wheel + a.speed * elapsed / 1000 / .34) % (Math.PI * 2);
      cars.push({
        x: a.x, y: a.y, z: a.z, psi: a.yaw,
        dreh: player.wheel, lenk: 0, farbe: player.color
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
  window.R1Multiplayer = { sendState, getRemoteCars };

  const style = document.createElement("style");
  style.textContent =
    "#r1mp-open{background:#ffab24;color:#14100a;border:0;padding:7px 12px;font:600 14px system-ui;cursor:pointer}\\n" +
    "#r1mp-panel{position:fixed;z-index:10000;inset:5vh max(12px,calc((100vw - 520px)/2));max-height:90vh;overflow:auto;background:#111820;color:#e4eaf0;border:1px solid #394653;border-radius:12px;padding:18px;box-shadow:0 18px 70px #000b;font:14px/1.45 system-ui}\\n" +
    "#r1mp-panel[hidden]{display:none}\\n" +
    "#r1mp-panel h2{margin:0 0 12px;font-size:20px}#r1mp-panel label{display:block;margin:10px 0 4px;color:#aebdca}\\n" +
    "#r1mp-panel input,#r1mp-panel select{width:100%;padding:9px;background:#202a34;color:#fff;border:1px solid #465462;border-radius:6px}\\n" +
    "#r1mp-panel button{padding:9px 12px;border:0;border-radius:6px;background:#ffab24;color:#17120a;font-weight:700;cursor:pointer;margin:5px 5px 5px 0}\\n" +
    "#r1mp-panel button.secondary{background:#2b3946;color:#e4eaf0}#r1mp-status{color:#aebdca;min-height:22px}\\n" +
    "#r1mp-rooms{display:grid;gap:7px;margin-top:8px}.r1mp-room{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px;background:#202a34;border-radius:7px}\\n" +
    "#r1mp-players{padding-left:20px}.r1mp-code{font-size:20px;letter-spacing:3px;color:#ffbd55}\\n" +
    "#r1mp-mode-description{color:#aebdca;font-size:13px}";
  document.head.append(style);
  const panel = document.createElement("section");
  panel.id = "r1mp-panel"; panel.hidden = true;
  panel.innerHTML = [
    "<h2>R1 Multiplayer</h2>",
    "<div id=\"r1mp-status\">Noch nicht verbunden.</div>",
    "<div id=\"r1mp-setup\">",
    "<label for=\"r1mp-name\">Dein Fahrername</label><input id=\"r1mp-name\" maxlength=\"20\" value=\"Fahrer\">",
    "<label for=\"r1mp-mode\">Spielmodus</label><select id=\"r1mp-mode\"><option value=\"free\">Freie Fahrt</option><option value=\"race\">Rennen</option></select>",
    "<label for=\"r1mp-visibility\">Lobby</label><select id=\"r1mp-visibility\"><option value=\"public\">Öffentlich</option><option value=\"private\">Privat (Einladungscode)</option></select>",
    "<button id=\"r1mp-create\">Lobby erstellen</button>",
    "<label for=\"r1mp-code\">Mit Einladungscode beitreten</label><input id=\"r1mp-code\" maxlength=\"6\" placeholder=\"6-stelliger Code\">",
    "<button id=\"r1mp-join-code\" class=\"secondary\">Beitreten</button>",
    "<h3>Öffentliche Lobbys</h3><div id=\"r1mp-rooms\">Lade Lobbys …</div>",
    "</div>",
    "<div id=\"r1mp-inside\" hidden>",
    "<p>Du bist in einer Lobby. Spieler: <strong id=\"r1mp-count\">1/20</strong></p>",
    "<p id=\"r1mp-mode-description\"></p>",
    "<p id=\"r1mp-invite\" hidden>Einladungscode: <span class=\"r1mp-code\" id=\"r1mp-invite-code\"></span></p>",
    "<ul id=\"r1mp-players\"></ul>",
    "<button id=\"r1mp-start\">Spiel starten</button>",
    "<button id=\"r1mp-leave\" class=\"secondary\">Lobby verlassen</button>",
    "</div>",
    "<button id=\"r1mp-close\" class=\"secondary\">Schließen</button>"
  ].join("");
  document.body.append(panel);
  const $ = id => document.getElementById(id);
  function status(message) { $("r1mp-status").textContent = message; }
  function showRoom(data) {
    if (!data?.room) return;
    currentRoom = data.room;
    syncPlayers(data.players || []);
    $("r1mp-setup").hidden = true; $("r1mp-inside").hidden = false;
    $("r1mp-count").textContent = data.room.playerCount + "/" + data.room.maxPlayers;
    $("r1mp-mode-description").textContent = data.room.mode === "race"
      ? "Rennen: Waldring · 3 Runden. Alle Spieler starten über „Spiel starten“."
      : "Freie Fahrt: offene Welt. Alle Spieler starten über „Spiel starten“.";
    $("r1mp-players").replaceChildren();
    (data.players || []).forEach(p => {
      const li = document.createElement("li");
      li.textContent = p.name + (p.id === data.room.hostId ? " (Host)" : "");
      $("r1mp-players").append(li);
    });
    const isPrivate = data.room.visibility === "private";
    $("r1mp-invite").hidden = !isPrivate;
    if (isPrivate && inviteCode) $("r1mp-invite-code").textContent = inviteCode;
  }
  function renderRooms(rooms) {
    const root = $("r1mp-rooms"); root.replaceChildren();
    if (!rooms?.length) { root.textContent = "Noch keine öffentlichen Lobbys vorhanden."; return; }
    rooms.forEach(room => {
      const row = document.createElement("div"); row.className = "r1mp-room";
      const info = document.createElement("span");
      info.textContent = room.name + " · " + (room.mode === "race" ? "Rennen" : "Freifahrt") + " · " + room.playerCount + "/" + room.maxPlayers;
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
        currentRoom = null; inviteCode = ""; remotePlayers.clear();
        $("r1mp-setup").hidden = false; $("r1mp-inside").hidden = true;
        status("Wieder verbunden. Bitte tritt deiner Lobby erneut bei.");
      } else status("Verbunden. Öffentliche Lobbys werden geladen.");
      socket.emit("rooms:request");
    });
    socket.on("connect_error", e => status("Verbindung fehlgeschlagen: " + e.message));
    socket.on("disconnect", () => {
      remotePlayers.clear();
      status("Verbindung unterbrochen – bitte nach dem Wiederverbinden erneut beitreten.");
    });
    socket.on("rooms:list", renderRooms);
    socket.on("room:state", showRoom);
    socket.on("player:left", data => {
      if (data?.playerId) remotePlayers.delete(data.playerId);
      if (currentRoom) socket.emit("rooms:request");
    });
    socket.on("player:joined", player => upsertPlayer(player));
    socket.on("player:state", data => setRemoteState(data?.playerId, data?.state));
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
    socket.emit("room:join", { ...args, playerName: $("r1mp-name").value.trim() || "Fahrer", vehicle: "r1" }, res => {
      if (!res?.ok) status(res?.error || "Beitritt fehlgeschlagen.");
      else {
        currentRoom = res.room; inviteCode = args.code || "";
        status("Lobby beigetreten. Ihr könnt jetzt gemeinsam starten.");
      }
    });
  }

  const header = document.querySelector("header");
  if (header) { const btn = document.createElement("button"); btn.id = "r1mp-open"; btn.type = "button"; btn.textContent = "Multiplayer"; header.append(btn); }
  $("r1mp-open").addEventListener("click", () => { panel.hidden = false; connect(); });
  $("r1mp-close").addEventListener("click", () => panel.hidden = true);
  $("r1mp-create").addEventListener("click", () => {
    if (!socket?.connected) return status("Noch nicht verbunden.");
    socket.emit("room:create", {
      mode: $("r1mp-mode").value, visibility: $("r1mp-visibility").value,
      playerName: $("r1mp-name").value.trim() || "Fahrer", vehicle: "r1", maxPlayers: 20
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
  $("r1mp-start").addEventListener("click", () => {
    if (!currentRoom) return status("Du bist gerade in keiner Lobby.");
    if (typeof window.r1MultiplayerPrepareGame !== "function") return status("Die Spielintegration ist noch nicht geladen.");
    panel.hidden = true;
    window.r1MultiplayerPrepareGame(currentRoom.mode);
  });
  $("r1mp-leave").addEventListener("click", () => {
    socket?.emit("room:leave"); currentRoom = null; inviteCode = ""; remotePlayers.clear();
    $("r1mp-setup").hidden = false; $("r1mp-inside").hidden = true;
    status("Lobby verlassen."); socket?.emit("rooms:request");
  });
})();