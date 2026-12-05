import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import {
  LobbyStore,
  type LobbyStoreOptions,
  type PresenceEntry,
  type SignalMessage,
} from "./LobbyStore.js";

export interface LobbyServerOptions extends LobbyStoreOptions {
  /** Taille maximale d'un corps de requête (défaut : 64 Ko). */
  maxBodyBytes?: number;
}

// Lobby de développement : CORS ouvert, aucune authentification.
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, "Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requireStrings(body: unknown, keys: string[]): Record<string, unknown> {
  if (!isObject(body)) throw new HttpError(400, "Body must be an object");
  for (const key of keys) {
    if (typeof body[key] !== "string" || body[key] === "") {
      throw new HttpError(400, `Field "${key}" must be a non-empty string`);
    }
  }
  return body;
}

function send(res: ServerResponse, status: number, data?: unknown): void {
  if (data === undefined) {
    res.writeHead(status, CORS_HEADERS);
    res.end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", ...CORS_HEADERS });
  res.end(JSON.stringify(data));
}

export function createLobbyServer(options: LobbyServerOptions = {}): Server {
  const store = new LobbyStore(options);
  const maxBodyBytes = options.maxBodyBytes ?? 64 * 1024;

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://lobby");
    const method = req.method ?? "GET";

    if (method === "OPTIONS") return send(res, 204);

    try {
      if (method === "POST" && url.pathname === "/announce") {
        const body = requireStrings(await readJson(req, maxBodyBytes), [
          "nodeId",
          "instanceId",
          "userId",
        ]);
        if (typeof body.freeSlots !== "number")
          throw new HttpError(400, "freeSlots must be a number");
        store.announce(body as unknown as PresenceEntry);
        return send(res, 204);
      }
      if (method === "POST" && url.pathname === "/withdraw") {
        const body = requireStrings(await readJson(req, maxBodyBytes), ["nodeId"]);
        store.withdraw(body.nodeId as string);
        return send(res, 204);
      }
      if (method === "GET" && url.pathname === "/list") {
        return send(res, 200, store.list());
      }
      if (method === "POST" && url.pathname === "/signal") {
        const body = requireStrings(await readJson(req, maxBodyBytes), [
          "from",
          "to",
          "sessionId",
          "kind",
        ]);
        store.signal(body as unknown as SignalMessage);
        return send(res, 204);
      }
      const drain = url.pathname.match(/^\/signals\/([^/]+)\/drain$/);
      if (method === "POST" && drain) {
        return send(res, 200, store.drainSignals(decodeURIComponent(drain[1])));
      }
      send(res, 404, { error: "Not found" });
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (!res.headersSent) send(res, status, { error: (error as Error).message });
    }
  });
}
