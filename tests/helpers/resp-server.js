import net from "node:net";

function encodeSimpleString(value) {
  return Buffer.from(`+${value}\r\n`, "utf8");
}

function encodeError(message) {
  return Buffer.from(`-${message}\r\n`, "utf8");
}

function encodeInteger(value) {
  return Buffer.from(`:${value}\r\n`, "utf8");
}

function encodeBulkString(value, respVersion = 2) {
  if (value === null || value === undefined) {
    return Buffer.from(respVersion === 3 ? "_\r\n" : "$-1\r\n", "utf8");
  }
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), "utf8");
  return Buffer.concat([Buffer.from(`$${buf.length}\r\n`, "utf8"), buf, Buffer.from("\r\n", "utf8")]);
}

function encodeValue(item, respVersion = 2) {
  if (Buffer.isBuffer(item)) return item;
  if (typeof item === "number") return encodeInteger(item);
  if (typeof item === "boolean") return Buffer.from(`#${item ? "t" : "f"}\r\n`, "utf8");
  if (Array.isArray(item)) return encodeArray(item, respVersion);
  return encodeBulkString(item, respVersion);
}

function encodeArray(items, respVersion = 2) {
  if (items === null || items === undefined) {
    return Buffer.from(respVersion === 3 ? "_\r\n" : "*-1\r\n", "utf8");
  }
  const parts = [Buffer.from(`*${items.length}\r\n`, "utf8")];
  for (const item of items) {
    parts.push(encodeValue(item, respVersion));
  }
  return Buffer.concat(parts);
}

function encodePush(items, respVersion = 2) {
  const prefix = respVersion === 3 ? ">" : "*";
  const parts = [Buffer.from(`${prefix}${items.length}\r\n`, "utf8")];
  for (const item of items) {
    parts.push(encodeValue(item, respVersion));
  }
  return Buffer.concat(parts);
}

function encodeMap(entries, respVersion = 3) {
  if (respVersion !== 3) {
    const flat = [];
    for (const [k, v] of entries) flat.push(k, v);
    return encodeArray(flat, respVersion);
  }
  const parts = [Buffer.from(`%${entries.length}\r\n`, "utf8")];
  for (const [k, v] of entries) {
    parts.push(encodeValue(k, respVersion), encodeValue(v, respVersion));
  }
  return Buffer.concat(parts);
}

function parseCommands(buffer) {
  const commands = [];
  let offset = 0;

  while (offset < buffer.length) {
    const crlf = buffer.indexOf("\r\n", offset);
    if (crlf === -1) break;

    if (buffer[offset] !== 0x2a /* '*' */) {
      const line = buffer.slice(offset, crlf).toString("utf8").trim();
      offset = crlf + 2;
      if (line) commands.push(line.split(/\s+/));
      continue;
    }

    const argCount = Number.parseInt(buffer.slice(offset + 1, crlf).toString("ascii"), 10);
    if (!Number.isInteger(argCount) || argCount < 0) {
      offset = crlf + 2;
      continue;
    }

    let cursor = crlf + 2;
    const args = [];
    let incomplete = false;

    for (let i = 0; i < argCount; i += 1) {
      if (cursor >= buffer.length || buffer[cursor] !== 0x24 /* '$' */) {
        incomplete = true;
        break;
      }
      const lenEnd = buffer.indexOf("\r\n", cursor);
      if (lenEnd === -1) {
        incomplete = true;
        break;
      }
      const len = Number.parseInt(buffer.slice(cursor + 1, lenEnd).toString("ascii"), 10);
      const dataStart = lenEnd + 2;
      if (len < 0) {
        args.push(null);
        cursor = dataStart;
        continue;
      }
      const dataEnd = dataStart + len;
      if (dataEnd + 2 > buffer.length) {
        incomplete = true;
        break;
      }
      args.push(buffer.slice(dataStart, dataEnd).toString("utf8"));
      cursor = dataEnd + 2;
    }

    if (incomplete) break;
    commands.push(args);
    offset = cursor;
  }

  return {
    commands,
    remaining: offset > 0 ? buffer.slice(offset) : buffer,
  };
}

function globToRegExp(pattern) {
  const escaped = String(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexStr = escaped.replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${regexStr}$`);
}

/**
 * Servidor RESP2/RESP3 en memoria para pruebas locales multi-nodo sin requerir
 * demonio Docker/Redis externo. Soporta sesiones, TTL, contadores y Pub/Sub.
 */
export class TestRespServer {
  constructor() {
    this.store = new Map();
    this.sockets = new Set();
    this.channelSubs = new Map();
    this.patternSubs = new Map();
    this.nextClientId = 1;
    this.server = null;
    this.port = 0;
  }

  _getEntry(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry;
  }

  _cleanupSocketSubscriptions(socket) {
    for (const [channel, set] of this.channelSubs.entries()) {
      set.delete(socket);
      if (set.size === 0) this.channelSubs.delete(channel);
    }
    for (const [pattern, set] of this.patternSubs.entries()) {
      for (const item of [...set]) {
        if (item.socket === socket) set.delete(item);
      }
      if (set.size === 0) this.patternSubs.delete(pattern);
    }
  }

  _countSocketSubs(socket) {
    let count = 0;
    for (const set of this.channelSubs.values()) {
      if (set.has(socket)) count += 1;
    }
    for (const set of this.patternSubs.values()) {
      for (const item of set) {
        if (item.socket === socket) count += 1;
      }
    }
    return count;
  }

  _handleCommand(socket, args) {
    if (!args || args.length === 0) return;
    const cmd = String(args[0] ?? "").toUpperCase();
    const rv = socket.respVersion || 2;

    switch (cmd) {
      case "PING":
        socket.write(args[1] !== undefined ? encodeBulkString(args[1], rv) : encodeSimpleString("PONG"));
        return;
      case "ECHO":
        socket.write(encodeBulkString(args[1] ?? "", rv));
        return;
      case "AUTH":
      case "SELECT":
      case "CLIENT":
      case "RESET":
        if (cmd === "CLIENT" && String(args[1] ?? "").toUpperCase() === "ID") {
          socket.write(encodeInteger(socket.clientId));
          return;
        }
        socket.write(encodeSimpleString("OK"));
        return;
      case "QUIT":
        socket.write(encodeSimpleString("OK"));
        socket.end();
        return;
      case "HELLO": {
        const requested = args[1] !== undefined && args[1] !== null
          ? Number.parseInt(String(args[1]), 10)
          : rv;
        if (requested !== 2 && requested !== 3) {
          socket.write(encodeError("NOPROTO unsupported protocol version"));
          return;
        }
        socket.respVersion = requested;
        socket.write(
          encodeMap(
            [
              ["server", "redis"],
              ["version", "7.2.0"],
              ["proto", requested],
              ["id", socket.clientId],
              ["mode", "standalone"],
              ["role", "master"],
              ["modules", []],
            ],
            requested
          )
        );
        return;
      }
      case "INFO":
        socket.write(encodeBulkString("# Server\r\nredis_version:7.2.0\r\n", rv));
        return;
      case "GET": {
        const entry = this._getEntry(args[1]);
        socket.write(encodeBulkString(entry ? entry.value : null, rv));
        return;
      }
      case "MGET": {
        const values = args.slice(1).map((key) => this._getEntry(key)?.value ?? null);
        socket.write(encodeArray(values, rv));
        return;
      }
      case "SET": {
        const key = args[1];
        const value = String(args[2] ?? "");
        const prev = this._getEntry(key);
        let nx = false;
        let xx = false;
        let returnGet = false;
        let expiresAt = null;
        let keepTtl = false;

        for (let i = 3; i < args.length; i += 1) {
          const opt = String(args[i]).toUpperCase();
          if (opt === "NX") nx = true;
          else if (opt === "XX") xx = true;
          else if (opt === "GET") returnGet = true;
          else if (opt === "KEEPTTL") keepTtl = true;
          else if (opt === "EX") {
            expiresAt = Date.now() + Number(args[++i]) * 1000;
          } else if (opt === "PX") {
            expiresAt = Date.now() + Number(args[++i]);
          } else if (opt === "EXAT") {
            expiresAt = Number(args[++i]) * 1000;
          } else if (opt === "PXAT") {
            expiresAt = Number(args[++i]);
          }
        }

        if (keepTtl && prev) expiresAt = prev.expiresAt;
        if ((nx && prev) || (xx && !prev)) {
          socket.write(encodeBulkString(returnGet && prev ? prev.value : null, rv));
          return;
        }

        this.store.set(key, { value, expiresAt });
        socket.write(returnGet ? encodeBulkString(prev ? prev.value : null, rv) : encodeSimpleString("OK"));
        return;
      }
      case "DEL":
      case "UNLINK": {
        let deleted = 0;
        for (const key of args.slice(1)) {
          if (this.store.delete(key)) deleted += 1;
        }
        socket.write(encodeInteger(deleted));
        return;
      }
      case "EXISTS": {
        let found = 0;
        for (const key of args.slice(1)) {
          if (this._getEntry(key)) found += 1;
        }
        socket.write(encodeInteger(found));
        return;
      }
      case "TTL":
      case "PTTL": {
        const entry = this._getEntry(args[1]);
        if (!entry) {
          socket.write(encodeInteger(-2));
          return;
        }
        if (entry.expiresAt === null) {
          socket.write(encodeInteger(-1));
          return;
        }
        const ms = Math.max(0, entry.expiresAt - Date.now());
        socket.write(encodeInteger(cmd === "TTL" ? Math.ceil(ms / 1000) : ms));
        return;
      }
      case "EXPIRE":
      case "PEXPIRE": {
        const entry = this._getEntry(args[1]);
        if (!entry) {
          socket.write(encodeInteger(0));
          return;
        }
        const amount = Number(args[2]);
        entry.expiresAt = Date.now() + (cmd === "EXPIRE" ? amount * 1000 : amount);
        socket.write(encodeInteger(1));
        return;
      }
      case "INCR":
      case "DECR":
      case "INCRBY": {
        const key = args[1];
        const delta = cmd === "INCR" ? 1 : cmd === "DECR" ? -1 : Number(args[2] ?? 0);
        const entry = this._getEntry(key);
        const current = entry ? Number.parseInt(entry.value, 10) || 0 : 0;
        const next = current + delta;
        this.store.set(key, { value: String(next), expiresAt: entry ? entry.expiresAt : null });
        socket.write(encodeInteger(next));
        return;
      }
      case "SUBSCRIBE": {
        for (const channel of args.slice(1)) {
          if (!this.channelSubs.has(channel)) this.channelSubs.set(channel, new Set());
          this.channelSubs.get(channel).add(socket);
          socket.write(encodePush(["subscribe", channel, this._countSocketSubs(socket)], rv));
        }
        return;
      }
      case "UNSUBSCRIBE": {
        const channels = args.length > 1 ? args.slice(1) : [...this.channelSubs.keys()];
        if (channels.length === 0) {
          socket.write(encodePush(["unsubscribe", null, this._countSocketSubs(socket)], rv));
          return;
        }
        for (const channel of channels) {
          this.channelSubs.get(channel)?.delete(socket);
          socket.write(encodePush(["unsubscribe", channel, this._countSocketSubs(socket)], rv));
        }
        return;
      }
      case "PSUBSCRIBE": {
        for (const pattern of args.slice(1)) {
          if (!this.patternSubs.has(pattern)) this.patternSubs.set(pattern, new Set());
          const set = this.patternSubs.get(pattern);
          if (![...set].some((item) => item.socket === socket)) {
            set.add({ socket, regex: globToRegExp(pattern) });
          }
          socket.write(encodePush(["psubscribe", pattern, this._countSocketSubs(socket)], rv));
        }
        return;
      }
      case "PUNSUBSCRIBE": {
        const patterns = args.length > 1 ? args.slice(1) : [...this.patternSubs.keys()];
        if (patterns.length === 0) {
          socket.write(encodePush(["punsubscribe", null, this._countSocketSubs(socket)], rv));
          return;
        }
        for (const pattern of patterns) {
          const set = this.patternSubs.get(pattern);
          if (set) {
            for (const item of [...set]) {
              if (item.socket === socket) set.delete(item);
            }
          }
          socket.write(encodePush(["punsubscribe", pattern, this._countSocketSubs(socket)], rv));
        }
        return;
      }
      case "PUBLISH": {
        const channel = String(args[1] ?? "");
        const message = String(args[2] ?? "");
        let delivered = 0;

        const direct = this.channelSubs.get(channel);
        if (direct) {
          for (const sub of direct) {
            if (!sub.destroyed) {
              sub.write(encodePush(["message", channel, message], sub.respVersion || 2));
              delivered += 1;
            }
          }
        }
        for (const [pattern, items] of this.patternSubs.entries()) {
          for (const item of items) {
            if (!item.socket.destroyed && item.regex.test(channel)) {
              item.socket.write(
                encodePush(["pmessage", pattern, channel, message], item.socket.respVersion || 2)
              );
              delivered += 1;
            }
          }
        }
        socket.write(encodeInteger(delivered));
        return;
      }
      case "PUBSUB": {
        socket.write(encodeArray([], rv));
        return;
      }
      default:
        socket.write(encodeError(`ERR unknown command '${cmd}'`));
    }
  }

  async start(port = 0) {
    if (this.server) return this.port;
    this.server = net.createServer((socket) => {
      socket.respVersion = 2;
      socket.clientId = this.nextClientId++;
      this.sockets.add(socket);
      let pending = Buffer.alloc(0);

      socket.on("data", (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        const { commands, remaining } = parseCommands(pending);
        pending = remaining;
        for (const args of commands) {
          this._handleCommand(socket, args);
        }
      });

      const cleanup = () => {
        this.sockets.delete(socket);
        this._cleanupSocketSubscriptions(socket);
      };
      socket.on("close", cleanup);
      socket.on("error", cleanup);
    });

    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => {
        this.port = this.server.address().port;
        resolve();
      });
    });

    return this.port;
  }

  clearAllData() {
    this.store.clear();
  }

  async stop() {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    await new Promise((resolve) => srv.close(() => resolve()));
  }
}
