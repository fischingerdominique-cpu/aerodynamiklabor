import crypto from "node:crypto";
import express from "express";
import http from "node:http";
import { Server } from "socket.io";

const PORT = Number(process.env.PORT || 3001);
const MAX_PLAYERS = 20;
const POSITION_INTERVAL_MS = 50;
const rooms = new Map();

const app = express();
app.disable("x-powered-by");
app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "r1-multiplayer", rooms: rooms.size });
});

const httpServer = http.createServer(app);
const allowedOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:8000,http://127.0.0.1:8000")
  .split(",").map((value) => value.trim()).filter(Boolean);
const io = new Server(httpServer, {
  cors: { origin: allowedOrigins, methods: ["GET", "POST"] },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 10_000
});

const randomId = (bytes = 9) => crypto.randomBytes(bytes).toString("base64url");
const makeCode = () => crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 6);
const cleanName = (value) => String(value || "Fahrer").replace(/[<>\\u0000-\\u001f]/g, "").trim().slice(0, 20) || "Fahrer";

function publicPlayer(player) {
  return { id: player.id, name: player.name, vehicle: player.vehicle, state: player.state };
}
function publicRoom(room) {
  return {
    id: room.id, name: room.name, mode: room.mode,
    visibility: room.visibility, playerCount: room.players.size,
    maxPlayers: room.maxPlayers, hostId: room.hostId
  };
}
function publishRooms() {
  io.emit("rooms:list", [...rooms.values()]
    .filter((room) => room.visibility === "public")
    .map(publicRoom));
}
function leaveRoom(socket) {
  const player = socket.data.player;
  if (!player) return;
  const room = rooms.get(player.roomId);
  socket.leave(player.roomId);
  socket.data.player = null;
  if (!room) return;
  room.players.delete(socket.id);
  io.to(room.id).emit("player:left", { playerId: socket.id });
  if (room.players.size === 0) {
    rooms.delete(room.id);
  } else {
    if (room.hostId === socket.id) room.hostId = room.players.keys().next().value;
    io.to(room.id).emit("room:state", {
      room: publicRoom(room),
      players: [...room.players.values()].map(publicPlayer)
    });
  }
  publishRooms();
}

io.on("connection", (socket) => {
  socket.emit("rooms:list", [...rooms.values()]
    .filter((room) => room.visibility === "public").map(publicRoom));
  socket.on("rooms:request", () => {
    socket.emit("rooms:list", [...rooms.values()]
      .filter((room) => room.visibility === "public").map(publicRoom));
  });

  socket.on("room:create", (input = {}, ack = () => {}) => {
    if (socket.data.player) return ack({ ok: false, error: "Leave deine aktuelle Lobby zuerst." });
    const mode = input.mode === "race" ? "race" : input.mode === "free" ? "free" : null;
    const visibility = input.visibility === "private" ? "private" : input.visibility === "public" ? "public" : null;
    if (!mode || !visibility) return ack({ ok: false, error: "Ungültiger Lobby-Typ." });
    const room = {
      id: randomId(), code: makeCode(), name: cleanName(input.name || (mode === "race" ? "Renn-Lobby" : "Freie Fahrt")),
      mode, visibility, maxPlayers: Math.min(MAX_PLAYERS, Math.max(2, Number(input.maxPlayers) || MAX_PLAYERS)),
      hostId: socket.id, players: new Map()
    };
    const player = {
      id: socket.id, roomId: room.id, name: cleanName(input.playerName),
      vehicle: String(input.vehicle || "r1").slice(0, 24), state: null
    };
    room.players.set(socket.id, player);
    rooms.set(room.id, room);
    socket.data.player = player;
    socket.join(room.id);
    ack({ ok: true, room: { ...publicRoom(room), code: visibility === "private" ? room.code : undefined }, playerId: socket.id });
    io.to(room.id).emit("room:state", { room: publicRoom(room), players: [...room.players.values()].map(publicPlayer) });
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
    if (room.players.size >= room.maxPlayers) return ack({ ok: false, error: "Diese Lobby ist voll." });
    const player = {
      id: socket.id, roomId: room.id, name: cleanName(input.playerName),
      vehicle: String(input.vehicle || "r1").slice(0, 24), state: null
    };
    room.players.set(socket.id, player);
    socket.data.player = player;
    socket.join(room.id);
    ack({ ok: true, room: publicRoom(room), playerId: socket.id });
    socket.to(room.id).emit("player:joined", publicPlayer(player));
    io.to(room.id).emit("room:state", { room: publicRoom(room), players: [...room.players.values()].map(publicPlayer) });
    publishRooms();
  });

  socket.on("room:leave", () => leaveRoom(socket));

  socket.on("player:state", (state) => {
    const player = socket.data.player;
    if (!player || !state || typeof state !== "object") return;
    const now = Date.now();
    if (now - (socket.data.lastPositionAt || 0) < POSITION_INTERVAL_MS) return;
    socket.data.lastPositionAt = now;
    const fields = ["x", "y", "z", "yaw", "speed"];
    if (!fields.every((key) => Number.isFinite(state[key]) && Math.abs(state[key]) <= 1_000_000)) return;
    player.state = {
      x: state.x, y: state.y, z: state.z, yaw: state.yaw,
      speed: Math.max(0, Math.min(1500, state.speed))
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
