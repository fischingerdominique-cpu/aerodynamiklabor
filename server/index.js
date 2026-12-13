import crypto from "node:crypto";
import express from "express";
import http from "node:http";
import { Server } from "socket.io";
import { cleanName } from "./validation.js";
import pg from "pg";

const { Pool } = pg;

const PORT = Number(process.env.PORT || 3001);
const MAX_PLAYERS = 20;
const POSITION_INTERVAL_MS = 50;
const COUNTDOWN_OPTIONS = new Set([5, 10]);
const MAPS = new Set([
  "offen", "autobahn", "berlin", "hamburg", "munich", "amsterdam", "waldring", "bergkurs", "seenschleife",
  "hochland", "grossring", "flugfeld", "speedring",
  "kuestenpass", "wuestenpiste", "schneepass", "stadtkurs", "waldsprint", "kuestenring", "eissee", "dschungelpfad", "duenenrallye"
]);
const WEATHER = new Set(["trocken", "nass", "regen", "stark", "nebel", "schnee", "sand"]);
const VEHICLES = new Set(["r1", "g9", "s4", "e5", "m8", "l3", "h2", "x1", "fr1", "t9", "e9", "i7", "j7", "d7", "o9", "tw1", "ms1", "motoS", "motoN", "motoA"]);
const cleanVehicle = (value) => VEHICLES.has(String(value)) ? String(value) : "r1";
const cleanColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value).toLowerCase() : "#1f6f8b";
const rooms = new Map();
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
const databaseReady = pool ? (async () => {
  try {
    await pool.query("CREATE TABLE IF NOT EXISTS player_profiles (profile_id TEXT PRIMARY KEY, name TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, races INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    await pool.query("CREATE TABLE IF NOT EXISTS race_results (id BIGSERIAL PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES player_profiles(profile_id), player_name TEXT NOT NULL, map TEXT NOT NULL, laps INTEGER NOT NULL, total_time_ms INTEGER NOT NULL, place INTEGER NOT NULL, xp_earned INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    return true;
  } catch (error) {
    console.error("R1 database initialization failed:", error.message);
    return false;
  }
})() : Promise.resolve(false);

const app = express();
app.disable("x-powered-by");
app.get("/health", async (_req, res) => {
  res.json({ ok: true, service: "r1-multiplayer", rooms: rooms.size, database: await databaseReady });
});

const httpServer = http.createServer(app);
const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:8000,http://127.0.0.1:8000")
  .split(",").map((value) => value.trim()).filter(Boolean);

app.get("/leaderboard", async (req, res) => {
  const origin = req.get("origin");
  if (origin && allowedOrigins.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  if (!await databaseReady) return res.status(503).json({ ok: false, error: "Ranglisten-Datenbank ist noch nicht verbunden." });
  const type = String(req.query.type || "xp");
  try {
    let result;
    if (type === "best-times") {
      result = await pool.query("SELECT profile_id AS id, player_name AS name, map, laps, MIN(total_time_ms)::INTEGER AS best_time_ms FROM race_results GROUP BY profile_id, player_name, map, laps ORDER BY best_time_ms ASC LIMIT 20");
    } else if (type === "wins") {
      result = await pool.query("SELECT profile_id AS id, name, xp, wins, races FROM player_profiles ORDER BY wins DESC, xp DESC, name ASC LIMIT 20");
    } else if (type === "xp") {
      result = await pool.query("SELECT profile_id AS id, name, xp, wins, races FROM player_profiles ORDER BY xp DESC, wins DESC, name ASC LIMIT 20");
    } else {
      return res.status(400).json({ ok: false, error: "Unbekannte Ranglisten-Kategorie." });
    }
    res.json({ ok: true, type, entries: result.rows });
  } catch (error) {
    console.error("R1 leaderboard query failed:", error.message);
    res.status(500).json({ ok: false, error: "Rangliste konnte nicht geladen werden." });
  }
});
/* Schutz vor Missbrauch: nur erlaubte Seiten, begrenzte Verbindungen je Adresse, begrenzte Ereignisrate */
const MAX_CONNECTIONS_PER_IP = Number(process.env.MAX_CONNECTIONS_PER_IP || 8);
const MAX_EVENTS_PER_SECOND = Number(process.env.MAX_EVENTS_PER_SECOND || 60);
const connectionsByIp = new Map();
const clientIp = (req) => String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
const io = new Server(httpServer, {
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin || !allowedOrigins.includes(origin)) return callback("Herkunft nicht erlaubt", false);
    if ((connectionsByIp.get(clientIp(req)) || 0) >= MAX_CONNECTIONS_PER_IP) return callback("Zu viele Verbindungen", false);
    callback(null, true);
  },
  cors: { origin: allowedOrigins, methods: ["GET", "POST"] },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 10_000
});

const randomId = (bytes = 9) => crypto.randomBytes(bytes).toString("base64url");
const makeCode = () => crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
const cleanProfileId = (value) => /^[a-zA-Z0-9_-]{12,64}$/.test(String(value || "")) ? String(value) : randomId();

function chatSensitiveReason(value) {
  const text = String(value || "");
  const compact = text.replace(/[\s().-]/g, "");
  const checks = [
    [/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/i, "E-Mail-Adressen sind im Lobby-Chat nicht erlaubt."],
    [/(?:\+|00)?(?:\d[\s()./-]*){9,15}/, "Telefonnummern sind im Lobby-Chat nicht erlaubt."],
    [/(?:https?:\/\/|www\.)\S+/i, "Links sind im Lobby-Chat nicht erlaubt."],
    [/\b(passwort|password|kennwort|login|zugangsdaten|api[- ]?key|secret|token)\b\s*[:=]?/i, "Zugangsdaten oder Passwörter dürfen nicht geteilt werden."],
    [/\b(iban|bic|kreditkarte|kreditkartennummer|kontonummer|cvv|cvc|pin)\b/i, "Bank- und Kreditkartendaten dürfen nicht geteilt werden."],
    [/\b(wohnhaft|meine adresse|straße|strasse|plz|postleitzahl|hausnummer|wohne in)\b/i, "Persönliche Adressen dürfen nicht geteilt werden."],
    [/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/i, "Bankdaten dürfen nicht geteilt werden."],
    [/\b[\p{L}.-]*(?:straße|strasse|weg|allee|platz|gasse)\s+\d+[a-z]?\b/iu, "Persönliche Adressen dürfen nicht geteilt werden."]
  ];
  for (const [pattern, reason] of checks) if (pattern.test(text)) return reason;
  if (/^\d{13,19}$/.test(compact)) return "Lange Nummernfolgen wie Karten- oder Kontonummern dürfen nicht geteilt werden.";
  return "";
}

const cleanConfig = (input = {}, fallbackMode = "free") => {
  const mode = input.mode === "race" ? "race" : input.mode === "free" ? "free" : fallbackMode;
  const fallbackMap = mode === "race" ? "waldring" : "offen";
  const requestedMap = MAPS.has(input.map) ? input.map : fallbackMap;
  const map = mode === "race" && ["offen", "autobahn", "berlin", "hamburg", "munich", "amsterdam"].includes(requestedMap) ? "waldring" : requestedMap;
  const laps = ["3", "5", "10", "20"].includes(String(input.laps)) ? String(input.laps) : "3";
  const countdownSeconds = Math.max(5, COUNTDOWN_OPTIONS.has(Number(input.countdownSeconds)) ? Number(input.countdownSeconds) : 5);
  const weather = WEATHER.has(input.weather) ? input.weather : "trocken";
  return { mode, map, weather, laps, countdownSeconds };
};

function publicPlayer(player) {
  return { id: player.id, name: player.name, vehicle: player.vehicle, color: player.color, state: player.state, paused: !!player.paused, race: player.race || { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false } };
}
function publicRoom(room) {
  return {
    id: room.id, name: room.name, mode: room.mode, map: room.map, weather: room.weather,
    laps: room.laps, countdownSeconds: room.countdownSeconds,
    countdownEndsAt: room.countdownEndsAt, preparing: room.preparing, started: room.started,
    visibility: room.visibility, playerCount: room.players.size,
    maxPlayers: room.maxPlayers, hostId: room.hostId
  };
}
function publishRooms() {
  io.emit("rooms:list", [...rooms.values()]
    .filter((room) => room.visibility === "public")
    .map(publicRoom));
}
function publishRoomState(room) {
  io.to(room.id).emit("room:state", {
    room: publicRoom(room),
    players: [...room.players.values()].map(publicPlayer),
    chatMessages: room.chatMessages.slice(-30)
  });
}
function publishRaceState(room) {
  const players = [...room.players.values()].map(publicPlayer).sort((a, b) => {
    const x = a.race || {}, y = b.race || {};
    if (!!x.finished !== !!y.finished) return x.finished ? -1 : 1;
    if (x.finished && y.finished) return (x.totalTime || 0) - (y.totalTime || 0);
    return (y.lap || 0) - (x.lap || 0) || (y.progress || 0) - (x.progress || 0);
  });
  io.to(room.id).emit("room:race-state", { players });
}
async function saveRoomResults(room) {
  if (!pool || room.resultsSaved || room.mode !== "race" || room.players.size === 0) return;
  const players = [...room.players.values()];
  if (players.some((player) => !player.race?.finished)) return;
  room.resultsSaved = true;
  if (!await databaseReady) { room.resultsSaved = false; return; }
  const sorted = players.sort((a, b) => (a.race.totalTime || 0) - (b.race.totalTime || 0));
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    for (let index = 0; index < sorted.length; index += 1) {
      const player = sorted[index];
      const place = index + 1;
      const xp = Math.max(25, 100 - (place - 1) * 10);
      const profileId = cleanProfileId(player.profileId);
      const totalTimeMs = Math.max(0, Math.round((player.race.totalTime || 0) * 1000));
      await client.query("INSERT INTO player_profiles (profile_id, name, xp, wins, races) VALUES ($1, $2, $3, $4, 1) ON CONFLICT (profile_id) DO UPDATE SET name = EXCLUDED.name, xp = player_profiles.xp + EXCLUDED.xp, wins = player_profiles.wins + EXCLUDED.wins, races = player_profiles.races + 1, updated_at = NOW()", [profileId, player.name, xp, place === 1 ? 1 : 0]);
      await client.query("INSERT INTO race_results (profile_id, player_name, map, laps, total_time_ms, place, xp_earned) VALUES ($1, $2, $3, $4, $5, $6, $7)", [profileId, player.name, room.map, Number(room.laps) || 3, totalTimeMs, place, xp]);
    }
    await client.query("COMMIT");
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    room.resultsSaved = false;
    console.error("R1 race result persistence failed:", error.message);
  } finally {
    client?.release();
  }
}

function finishStart(room) {
  if (!room.preparing || !room.countdownElapsed || room.readyPlayers.size < room.players.size || room.players.size === 0) return;
  if (room.countdownTimer) clearTimeout(room.countdownTimer);
  room.countdownTimer = null;
  room.countdownActive = false;
  room.preparing = false;
  room.countdownEndsAt = null;
  room.started = true;
  io.to(room.id).emit("room:started", { config: publicRoom(room), startedAt: Date.now() });
  publishRoomState(room);
  publishRooms();
}
function beginCountdown(room) {
  if (!room.preparing || room.countdownActive || room.players.size === 0) return;
  room.countdownActive = true;
  room.countdownElapsed = false;
  const endsAt = Date.now() + Math.max(5, room.countdownSeconds) * 1000;
  room.countdownEndsAt = endsAt;
  io.to(room.id).emit("room:countdown", { endsAt, seconds: Math.max(5, room.countdownSeconds), config: publicRoom(room) });
  publishRoomState(room);
  room.countdownTimer = setTimeout(() => {
    if (rooms.get(room.id) !== room || !room.countdownActive || room.countdownEndsAt !== endsAt) return;
    room.countdownElapsed = true;
    room.countdownTimer = null;
    if (room.readyPlayers.size < room.players.size) {
      io.to(room.id).emit("room:waiting", { config: publicRoom(room) });
      publishRoomState(room);
    }
    finishStart(room);
  }, Math.max(5, room.countdownSeconds) * 1000);
}
function cancelCountdown(room, reason = "Der Countdown wurde abgebrochen.") {
  if (room.countdownTimer) clearTimeout(room.countdownTimer);
  room.countdownTimer = null;
  room.countdownEndsAt = null;
  room.countdownElapsed = false;
  if (room.countdownActive || room.preparing) {
    room.countdownActive = false;
    room.preparing = false;
    room.readyPlayers.clear();
    io.to(room.id).emit("room:start-cancelled", { reason });
    publishRoomState(room);
  }
}
function leaveRoom(socket) {
  const player = socket.data.player;
  if (!player) return;
  const room = rooms.get(player.roomId);
  socket.leave(player.roomId);
  socket.data.player = null;
  if (!room) return;
  const wasHost = room.hostId === socket.id;
  room.players.delete(socket.id);
  if (room.preparing) room.readyPlayers.delete(socket.id);
  io.to(room.id).emit("player:left", { playerId: socket.id });
  if (room.players.size === 0) {
    if (room.countdownTimer) clearTimeout(room.countdownTimer);
    rooms.delete(room.id);
  } else {
    if (wasHost) room.hostId = room.players.keys().next().value;
    if (room.preparing) finishStart(room);
    publishRoomState(room);
  }
  publishRooms();
}

io.on("connection", (socket) => {
  const ip = clientIp(socket.request);
  connectionsByIp.set(ip, (connectionsByIp.get(ip) || 0) + 1);
  socket.on("disconnect", () => {
    const n = (connectionsByIp.get(ip) || 1) - 1;
    if (n <= 0) connectionsByIp.delete(ip); else connectionsByIp.set(ip, n);
  });
  let windowStart = Date.now(), eventCount = 0;
  socket.use((_packet, next) => {
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; eventCount = 0; }
    if (++eventCount > MAX_EVENTS_PER_SECOND) return next(new Error("Zu viele Anfragen"));
    next();
  });
  socket.emit("rooms:list", [...rooms.values()]
    .filter((room) => room.visibility === "public").map(publicRoom));
  socket.on("rooms:request", () => socket.emit("rooms:list", [...rooms.values()]
    .filter((room) => room.visibility === "public").map(publicRoom)));

  socket.on("room:create", (input = {}, ack = () => {}) => {
    if (socket.data.player) return ack({ ok: false, error: "Leave deine aktuelle Lobby zuerst." });
    const config = cleanConfig(input);
    const visibility = input.visibility === "private" ? "private" : input.visibility === "public" ? "public" : null;
    if (!visibility) return ack({ ok: false, error: "Ungültiger Lobby-Typ." });
    const room = {
      id: randomId(), code: makeCode(),
      name: cleanName(input.name || (config.mode === "race" ? "Renn-Lobby" : "Freie Fahrt")),
      ...config, visibility,
      maxPlayers: Math.min(MAX_PLAYERS, Math.max(2, Number(input.maxPlayers) || MAX_PLAYERS)),
      hostId: socket.id, players: new Map(), chatMessages: [], resultsSaved: false,
      countdownTimer: null, countdownEndsAt: null, countdownActive: false, countdownElapsed: false, preparing: false, readyPlayers: new Set(), started: false
    };
    const player = {
      id: socket.id, roomId: room.id, profileId: cleanProfileId(input.profileId), name: cleanName(input.playerName),
      vehicle: cleanVehicle(input.vehicle), color: cleanColor(input.color), state: null, paused: false,
      race: { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false }
    };
    room.players.set(socket.id, player);
    rooms.set(room.id, room);
    socket.data.player = player;
    socket.join(room.id);
    ack({ ok: true, room: { ...publicRoom(room), code: visibility === "private" ? room.code : undefined }, playerId: socket.id });
    publishRoomState(room);
    publishRooms();
  });

  socket.on("room:join", (input = {}, ack = () => {}) => {
    if (socket.data.player) return ack({ ok: false, error: "Leave deine aktuelle Lobby zuerst." });
    const code = String(input.code || "").trim().toUpperCase();
    const room = input.roomId ? rooms.get(String(input.roomId)) :
      [...rooms.values()].find((candidate) => candidate.code === code);
    if (!room || (room.visibility === "private" && room.code !== code)) {
      return ack({ ok: false, error: "Lobby nicht gefunden oder Einladungscode falsch." });
    }
    if (room.preparing || room.countdownActive || room.started) return ack({ ok: false, error: "Das Spiel wird bereits gestartet." });
    if (room.players.size >= room.maxPlayers) return ack({ ok: false, error: "Diese Lobby ist voll." });
    const player = {
      id: socket.id, roomId: room.id, profileId: cleanProfileId(input.profileId), name: cleanName(input.playerName),
      vehicle: cleanVehicle(input.vehicle), color: cleanColor(input.color), state: null,
      race: { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false }
    };
    room.players.set(socket.id, player);
    socket.data.player = player;
    socket.join(room.id);
    ack({ ok: true, room: publicRoom(room), playerId: socket.id });
    socket.to(room.id).emit("player:joined", publicPlayer(player));
    publishRoomState(room);
    publishRooms();
  });

  socket.on("room:update-config", (input = {}, ack = () => {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room) return ack({ ok: false, error: "Du bist in keiner Lobby." });
    if (room.hostId !== socket.id) return ack({ ok: false, error: "Nur der Host darf die Lobby-Einstellungen ändern." });
    if (room.preparing || room.countdownActive || room.started) return ack({ ok: false, error: "Während des Starts sind Änderungen gesperrt." });
    const config = cleanConfig(input, room.mode);
    Object.assign(room, config);
    ack({ ok: true, room: publicRoom(room) });
    publishRoomState(room);
    publishRooms();
  });

  socket.on("player:update-vehicle", (input = {}, ack = () => {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room) return ack({ ok: false, error: "Du bist in keiner Lobby." });
    if (room.preparing || room.countdownActive || room.started) return ack({ ok: false, error: "Die Fahrzeugauswahl ist bereits gesperrt." });
    player.vehicle = cleanVehicle(input.vehicle);
    player.color = cleanColor(input.color);
    ack({ ok: true, player: publicPlayer(player) });
    publishRoomState(room);
  });

  socket.on("room:ready", (_input = {}, ack = () => {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room || !room.preparing) return ack({ ok: false, error: "Es läuft keine Spielvorbereitung." });
    room.readyPlayers.add(socket.id);
    ack({ ok: true });
    finishStart(room);
  });

  socket.on("room:start", (_input = {}, ack = () => {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room) return ack({ ok: false, error: "Du bist in keiner Lobby." });
    if (room.hostId !== socket.id) return ack({ ok: false, error: "Nur der Host kann das Spiel starten." });
    if (room.players.size < 1) return ack({ ok: false, error: "Die Lobby ist leer." });
    if (room.preparing || room.countdownActive || room.started) return ack({ ok: false, error: "Der Start wurde bereits ausgelöst." });
    room.preparing = true;
    for (const p of room.players.values()) p.race = { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false };
    room.readyPlayers.clear();
    room.countdownElapsed = false;
    room.resultsSaved = false;
    io.to(room.id).emit("room:preparing", { config: publicRoom(room) });
    beginCountdown(room);
    publishRoomState(room);
    ack({ ok: true });
  });

  socket.on("room:chat-send", (input = {}, ack = () => {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room) return ack({ ok: false, error: "Du bist in keiner Lobby." });
    const now = Date.now();
    if (now - (socket.data.lastChatAt || 0) < 700) return ack({ ok: false, error: "Bitte kurz warten, bevor du erneut schreibst." });
    const text = String(input.text || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 240);
    if (!text) return ack({ ok: false, error: "Deine Nachricht ist leer." });
    const blockedReason = chatSensitiveReason(text);
    if (blockedReason) return ack({ ok: false, error: blockedReason + " Bitte entferne diese Angaben und versuche es erneut." });
    socket.data.lastChatAt = now;
    const message = { id: randomId(6), playerId: socket.id, name: player.name, text, sentAt: now };
    room.chatMessages.push(message);
    if (room.chatMessages.length > 50) room.chatMessages.shift();
    io.to(room.id).emit("room:chat-message", message);
    ack({ ok: true });
  });

  socket.on("room:leave", () => leaveRoom(socket));

  socket.on("player:status", (status = {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!player || !room || typeof status.paused !== "boolean") return;
    player.paused = status.paused;
    publishRoomState(room);
  });

  socket.on("player:race-progress", (input = {}) => {
    const player = socket.data.player;
    const room = player && rooms.get(player.roomId);
    if (!room || room.mode !== "race" || !room.started || !input || typeof input !== "object") return;
    const lap = Number(input.lap), progress = Number(input.progress), lapTime = Number(input.lapTime), totalTime = Number(input.totalTime);
    if (!Number.isInteger(lap) || lap < 0 || lap > 20 || ![progress, lapTime, totalTime].every(Number.isFinite)) return;
    const old = player.race || { lap: 0, progress: 0, lapTime: 0, totalTime: 0, finished: false };
    if (old.finished || lap < old.lap) return;
    const justFinished = !old.finished && input.finished === true;
    player.race = {
      lap,
      progress: Math.max(0, Math.min(0.9999, progress)),
      lapTime: Math.max(0, Math.min(36000, lapTime)),
      totalTime: Math.max(old.totalTime || 0, Math.min(36000, totalTime)),
      finished: input.finished === true,
    };
    publishRaceState(room);
    if (justFinished) void saveRoomResults(room);
  });

  socket.on("player:state", (state) => {
    const player = socket.data.player;
    if (!player || !state || typeof state !== "object") return;
    const now = Date.now();
    if (now - (socket.data.lastPositionAt || 0) < POSITION_INTERVAL_MS) return;
    socket.data.lastPositionAt = now;
    const fields = ["x", "y", "z", "yaw", "speed"];
    if (!fields.every((key) => Number.isFinite(state[key]) && Math.abs(state[key]) <= 1_000_000)) return;
    if (state.rpm != null && (!Number.isFinite(state.rpm) || state.rpm < 0 || state.rpm > 20_000)) return;
    if (state.throttle != null && (!Number.isFinite(state.throttle) || state.throttle < 0 || state.throttle > 1)) return;
    player.state = {
      x: state.x, y: state.y, z: state.z, yaw: state.yaw,
      speed: Math.max(0, Math.min(1500, state.speed)),
      rpm: state.rpm == null ? 900 : state.rpm,
      throttle: state.throttle == null ? 0 : state.throttle
    };
    socket.to(player.roomId).volatile.emit("player:state", {
      playerId: socket.id, state: player.state, sentAt: now
    });
  });

  socket.on("disconnect", () => leaveRoom(socket));
});

httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`R1 Multiplayer server listening on :${PORT}`);
});
