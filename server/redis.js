import { createClient } from "redis";
import { appConfig, redisConfig } from "./config.js";

let client = null;
let pubClient = null;
let subClient = null;
let initPromise = null;

function buildClientOptions() {
  const socketOptions = {
    reconnectStrategy(retries) {
      return Math.min(retries * 250, 3000);
    },
  };

  if (redisConfig.url) {
    return {
      url: redisConfig.url,
      socket: socketOptions,
    };
  }

  return {
    socket: {
      host: redisConfig.host,
      port: redisConfig.port,
      ...socketOptions,
    },
    ...(redisConfig.password ? { password: redisConfig.password } : {}),
    database: redisConfig.db,
  };
}

function attachErrorLogger(instance, label) {
  let lastLoggedAt = 0;
  instance.on("error", (error) => {
    const now = Date.now();
    if (now - lastLoggedAt < 5000) return;
    lastLoggedAt = now;
    console.error(`Error de Redis (${label}):`, error.code ?? error.message ?? error.name ?? "Error");
  });
}

export async function initRedis() {
  if (!redisConfig.enabled) {
    return { enabled: false, ready: false, pubClient: null, subClient: null };
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const baseClient = createClient(buildClientOptions());
    const adapterPub = baseClient.duplicate();
    const adapterSub = baseClient.duplicate();

    attachErrorLogger(baseClient, "principal");
    attachErrorLogger(adapterPub, "pubsub-pub");
    attachErrorLogger(adapterSub, "pubsub-sub");

    client = baseClient;
    pubClient = adapterPub;
    subClient = adapterSub;

    try {
      await Promise.all([
        baseClient.connect(),
        adapterPub.connect(),
        adapterSub.connect(),
      ]);
      console.log(`Redis conectado en ${redisConfig.url || `${redisConfig.host}:${redisConfig.port}`} (nodo ${appConfig.nodeName}).`);
      return { enabled: true, ready: true, pubClient: adapterPub, subClient: adapterSub };
    } catch (error) {
      console.error("No se pudo conectar a Redis al iniciar (reintentando en segundo plano):", error.code ?? error.message ?? "Error");
      return { enabled: true, ready: false, pubClient: adapterPub, subClient: adapterSub };
    }
  })();

  return initPromise;
}

export function getRedisClient() {
  return client?.isReady ? client : null;
}

export function isRedisReady() {
  return Boolean(client?.isReady && pubClient?.isReady && subClient?.isReady);
}

export async function checkRedisConnection() {
  if (!redisConfig.enabled) return "disabled";
  if (!client?.isReady) return false;
  try {
    const pong = await client.ping();
    return pong === "PONG";
  } catch {
    return false;
  }
}

export async function registerActiveSession({ jti, userId, role, expiresAt }) {
  if (!redisConfig.enabled) return true;
  const active = getRedisClient();
  if (!active) return false;
  const ttlSeconds = Math.max(1, Number(expiresAt) - Math.floor(Date.now() / 1000));
  try {
    await active.set(
      `session:active:${jti}`,
      JSON.stringify({ userId, role, expiresAt }),
      { EX: ttlSeconds },
    );
    return true;
  } catch {
    return false;
  }
}

export async function revokeSession(jti, expiresAt) {
  if (!redisConfig.enabled) return true;
  const active = getRedisClient();
  if (!active) return false;
  const ttlSeconds = Math.max(1, Number(expiresAt) - Math.floor(Date.now() / 1000));
  try {
    await Promise.all([
      active.set(`session:revoked:${jti}`, "1", { EX: ttlSeconds }),
      active.del(`session:active:${jti}`),
    ]);
    return true;
  } catch {
    return false;
  }
}

export async function validateSessionState(jti) {
  if (!redisConfig.enabled) return "valid";
  const active = getRedisClient();
  if (!active) return "unavailable";
  try {
    const [revoked, sessionEntry] = await Promise.all([
      active.get(`session:revoked:${jti}`),
      active.get(`session:active:${jti}`),
    ]);
    if (revoked || !sessionEntry) return "revoked";
    return "valid";
  } catch {
    return "unavailable";
  }
}

export async function claimChatRelay(messageId) {
  const active = getRedisClient();
  if (!active) return null;
  try {
    const acquired = await active.set(`chat:relay:${messageId}`, appConfig.nodeName, {
      EX: 60,
      NX: true,
    });
    return acquired === "OK";
  } catch {
    return null;
  }
}

export async function publishIntegrationEvent(eventType, payload) {
  const active = getRedisClient();
  if (!active) return false;
  try {
    await active.publish(
      redisConfig.eventsChannel,
      JSON.stringify({
        event: eventType,
        node: appConfig.nodeName,
        timestamp: new Date().toISOString(),
        payload,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function closeRedis() {
  const clients = [subClient, pubClient, client].filter(Boolean);
  subClient = null;
  pubClient = null;
  client = null;
  initPromise = null;

  await Promise.all(
    clients.map(async (instance) => {
      try {
        if (instance.isOpen) await instance.quit();
      } catch {
        try {
          instance.disconnect();
        } catch {
          // Ignore disconnect errors during shutdown.
        }
      }
    }),
  );
}
