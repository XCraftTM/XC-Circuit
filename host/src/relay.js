// WebSocket message protocol: live-session relay rooms, device pairing, and secrets vault.
"use strict";

const fs = require("node:fs");
const { LIMITS, PROJECT } = require("./config.js");
const { random } = require("./store.js");

function createRelay({ mode, options, store, projects, sockets, revokeDeviceTokens, clearSetupCode }) {
  const rooms = new Map(); // room → { host: Socket, guests: Map<id, Socket> }

  /// The session is the host's: without them it is over.
  function closeRoom(room) {
    clearTimeout(room.away);
    for (const guest of room.guests.values()) {
      guest.room = null;
      guest.send({ t: "closed" });
    }
    rooms.delete(room.id);
  }

  /// A socket leaves its room: on purpose (`quitting`), or because its
  /// connection is gone. A host whose connection dropped gets a minute to
  /// come back (`reopen`) before the room closes; the guests wait.
  function leave(socket, quitting) {
    if (!socket.room) return;
    const room = rooms.get(socket.room);
    socket.room = null;
    if (!room) return;
    if (room.host === socket) {
      if (quitting) return closeRoom(room);
      room.host = null;
      room.away = setTimeout(() => closeRoom(room), LIMITS.hostAwaySeconds * 1000);
      room.away.unref();
      for (const guest of room.guests.values()) guest.send({ t: "away" });
    } else {
      room.guests.delete(socket.id);
      if (room.host) room.host.send({ t: "peer", id: socket.id, on: false });
      else room.left.add(socket.id);
    }
  }

  function handle(socket, m) {
    const refuse = (why) => socket.send({ t: "error", re: m.t, why });
    switch (m.t) {
      case "ping":
        return socket.send({ t: "pong" });

      // ---- live sessions: passed on, never read, never kept ----
      case "open": {
        if (mode === "full" && options.relayAuth && !socket.device) return refuse("Pair this device first.");
        if (socket.room) return refuse("You are in a session already.");
        const mine = [...rooms.values()].filter((r) => r.address === socket.address).length;
        if (mine >= LIMITS.roomsPerAddress) return refuse("Too many sessions from this address.");
        const id = random(12);
        const key = random(16);
        rooms.set(id, { id, key, address: socket.address, host: socket, guests: new Map(), away: null, left: new Set() });
        socket.room = id;
        socket.id = "host";
        return socket.send({ t: "opened", room: id, key });
      }
      case "reopen": {
        if (mode === "full" && options.relayAuth && !socket.device) return refuse("Pair this device first.");
        if (socket.room) return refuse("You are in a session already.");
        const room = rooms.get(String(m.room || ""));
        if (!room || room.key !== String(m.key || "")) return refuse("That session isn't open (any more).");
        if (room.host && room.host !== socket) {
          const old = room.host;
          old.room = null;
          old.close(1001, "taken over");
        }
        clearTimeout(room.away);
        room.away = null;
        room.host = socket;
        room.address = socket.address;
        socket.room = room.id;
        socket.id = "host";
        socket.send({ t: "opened", room: room.id, key: room.key });
        for (const id of room.left) socket.send({ t: "peer", id, on: false });
        room.left.clear();
        for (const guest of room.guests.values()) guest.send({ t: "back" });
        return;
      }
      case "join": {
        if (socket.room) return refuse("You are in a session already.");
        const room = rooms.get(String(m.room || ""));
        if (!room) return refuse("That session isn't open (any more).");
        if (room.guests.size >= LIMITS.guests) return refuse("That session is full.");
        socket.room = room.id;
        socket.id = random(6);
        room.guests.set(socket.id, socket);
        socket.send({ t: "joined", you: socket.id });
        if (!room.host) return socket.send({ t: "away" });
        return room.host.send({ t: "peer", id: socket.id, on: true });
      }
      case "to": {
        const room = rooms.get(socket.room || "");
        if (!room) return refuse("You are in no session.");
        if (room.host !== socket) return room.host ? room.host.send({ t: "from", id: socket.id, data: m.data }) : undefined;
        if (m.id != null) {
          const guest = room.guests.get(String(m.id));
          return guest ? guest.send({ t: "from", id: "host", data: m.data }) : undefined;
        }
        for (const guest of room.guests.values()) guest.send({ t: "from", id: "host", data: m.data });
        return;
      }
      case "kick": {
        const room = rooms.get(socket.room || "");
        if (!room || room.host !== socket) return refuse("Only the session's host can do that.");
        const guest = room.guests.get(String(m.id));
        if (guest) {
          guest.send({ t: "closed" });
          leave(guest, true);
        }
        return;
      }
      case "leave":
        return leave(socket, true);
    }

    if (mode !== "full") return refuse("This host only passes live sessions on.");

    // ---- pairing: how a device gets in ----
    if (m.t === "pair") {
      const device = store.pair(m.code, m.name, m.key);
      if (!device) return refuse("That code isn't right, or it ran out.");
      clearSetupCode();
      socket.device = { id: device.id, name: String(m.name || "Device") };
      return socket.send({ t: "paired", device: device.id, token: device.token });
    }
    if (m.t === "hello") {
      const device = store.device(m.token);
      if (!device) return refuse("This device isn't paired with the host (any more).");
      socket.device = device;
      return socket.send({ t: "welcome", device: device.id, name: device.name });
    }
    if (!socket.device) return refuse("Pair this device first.");

    switch (m.t) {
      case "invite":
        return socket.send({ t: "invited", code: store.invite(), minutes: LIMITS.codeMinutes });
      case "devices":
        return socket.send({ t: "devices", devices: store.devices(), you: socket.device.id });
      case "device.remove": {
        const removed = store.remove(String(m.id));
        revokeDeviceTokens(m.id);
        for (const other of sockets) if (other.device && other.device.id === m.id) other.close(1008, "removed");
        return socket.send({ t: "device.removed", id: m.id, ok: removed });
      }
      // ---- the vault: secrets, encrypted by the devices ----
      case "vault.get": {
        if (!PROJECT.test(String(m.project))) return refuse("That isn't a project's id.");
        const row = store.vault(m.project);
        return socket.send({ t: "vault", project: m.project, blob: row ? row.blob : null, rev: row ? row.rev : 0 });
      }
      case "vault.put": {
        if (!PROJECT.test(String(m.project))) return refuse("That isn't a project's id.");
        if (typeof m.blob !== "string" || m.blob.length > LIMITS.vaultBlob) return refuse("That is too much for the vault.");
        const rev = store.putVault(m.project, m.blob, Number(m.rev) || 0);
        if (rev == null) return refuse("Another device stored newer secrets: get them first.");
        return socket.send({ t: "vault.kept", project: m.project, rev });
      }
      case "key.put": {
        if (typeof m.blob !== "string" || m.blob.length > LIMITS.keyBlob) return refuse("That is too much for a key.");
        if (!store.putKey(String(m.for), socket.device.id, m.blob)) return refuse("That device isn't paired, or too many keys wait for it.");
        for (const other of sockets) if (other.device && other.device.id === m.for) other.send({ t: "keys", keys: store.takeKeys(m.for) });
        return socket.send({ t: "key.kept", for: m.for });
      }
      case "key.get":
        return socket.send({ t: "keys", keys: store.takeKeys(socket.device.id) });
      case "projects": {
        const names = fs.readdirSync(projects).filter((n) => n.endsWith(".git")).map((n) => n.slice(0, -4));
        return socket.send({ t: "projects", projects: names });
      }
      default:
        return refuse("The host doesn't know that message.");
    }
  }

  return { handle, leave };
}

module.exports = { createRelay };
