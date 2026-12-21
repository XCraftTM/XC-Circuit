// Minimal RFC 6455 WebSocket framing and connection handler for XC Circuit Host.
"use strict";

const { LIMITS } = require("./config.js");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(opcode, payload) {
  const length = payload.length;
  const head =
    length < 126
      ? Buffer.from([0x80 | opcode, length])
      : length < 65536
        ? Buffer.from([0x80 | opcode, 126, length >> 8, length & 255])
        : Buffer.concat([
            Buffer.from([0x80 | opcode, 127]),
            (() => {
              const b = Buffer.alloc(8);
              b.writeBigUInt64BE(BigInt(length));
              return b;
            })(),
          ]);
  return Buffer.concat([head, payload]);
}

/// One connected app. `onMessage(text)` gets each text message; `onClose()` once.
class Socket {
  constructor(socket, address) {
    this.socket = socket;
    this.address = address;
    this.chunks = [];
    this.buffered = 0;
    this.need = 2;
    this.parts = [];
    this.partsSize = 0;
    this.closed = false;
    this.heard = Date.now();
    this.onMessage = () => {};
    this.onClose = () => {};
    socket.on("data", (chunk) => this.read(chunk));
    socket.on("close", () => this.end());
    socket.on("error", () => this.end());
  }

  send(message) {
    if (this.closed) return;
    // An app that doesn't take what it is sent (a stalled connection
    // watching a busy console) would fill the host's memory: let go.
    if (this.socket.writableLength > LIMITS.slowClient) return this.end();
    this.socket.write(frame(1, Buffer.from(JSON.stringify(message))));
  }

  ping() {
    if (!this.closed) {
      if (this.socket.writableLength > LIMITS.slowClient) return this.end();
      this.socket.write(frame(9, Buffer.alloc(0)));
    }
  }

  /// Says why it closes, then closes: the close frame goes out before the
  /// connection does (ended, not destroyed, unless the app never answers).
  close(code = 1000, why = "") {
    if (this.closed) return;
    const body = Buffer.concat([Buffer.from([code >> 8, code & 255]), Buffer.from(why)]);
    this.closed = true;
    this.socket.end(frame(8, body));
    setTimeout(() => this.socket.destroy(), 2000).unref();
    this.onClose();
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
    this.onClose();
  }

  read(chunk) {
    if (this.closed || !chunk || !chunk.length) return;
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    if (this.buffered > LIMITS.message * 2 + 64) return this.close(1009, "too big");
    if (this.buffered < this.need) return;
    let buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.buffered);
    this.chunks = buf.length ? [buf] : [];
    while (!this.closed) {
      if (buf.length < 2) {
        this.need = 2;
        break;
      }
      const [first, second] = buf;
      const fin = Boolean(first & 128);
      const opcode = first & 15;
      let length = second & 127;
      let at = 2;
      if (length === 126) {
        if (buf.length < 4) {
          this.need = 4;
          break;
        }
        length = buf.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buf.length < 10) {
          this.need = 10;
          break;
        }
        const long = buf.readBigUInt64BE(2);
        if (long > BigInt(LIMITS.message * 2)) return this.close(1009, "too big");
        length = Number(long);
        at = 10;
      }
      // Apps mask what they send; anything else isn't one.
      if (!(second & 128)) return this.close(1002, "not masked");
      // RFC 6455: control frames (close/ping/pong) must not be fragmented and carry <= 125 bytes.
      if (opcode >= 8 && (!fin || length > 125)) return this.close(1002, "bad control frame");
      if (opcode !== 0 && opcode !== 1 && opcode !== 2 && opcode !== 8 && opcode !== 9 && opcode !== 10) return this.close(1002, "bad opcode");
      if (length + this.partsSize > LIMITS.message * 2) return this.close(1009, "too big");
      const frameLen = at + 4 + length;
      if (buf.length < frameLen) {
        this.need = frameLen;
        break;
      }
      const mask = buf.subarray(at, at + 4);
      const payload = Buffer.from(buf.subarray(at + 4, frameLen));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      // All read: let go of the old buffer, not a slice that keeps it.
      buf = buf.length === frameLen ? Buffer.alloc(0) : Buffer.from(buf.subarray(frameLen));
      this.chunks = buf.length ? [buf] : [];
      this.buffered = buf.length;
      this.need = 2;
      this.heard = Date.now();
      if (opcode === 8) return this.close();
      if (opcode === 9) {
        if (this.socket.writableLength > LIMITS.slowClient) return this.end();
        this.socket.write(frame(10, payload));
        continue;
      }
      if (opcode === 10) continue;
      if (opcode === 2) return this.close(1003, "text only");
      if (this.parts.length >= LIMITS.maxParts) return this.close(1009, "too many parts");
      this.parts.push(payload);
      this.partsSize += payload.length;
      if (fin) {
        const text = Buffer.concat(this.parts, this.partsSize).toString("utf8");
        this.parts = [];
        this.partsSize = 0;
        this.onMessage(text);
      }
    }
  }
}

module.exports = { GUID, frame, Socket };
