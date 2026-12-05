import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import * as z from "zod/mini";
import { LobbyStore, type LobbyStoreOptions } from "./LobbyStore.js";
import { PresenceEntrySchema, SignalMessageSchema, WithdrawSchema } from "./schemas.js";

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

function parse<T>(schema: z.ZodMiniType<T>, body: unknown): T {
  const result = z.safeParse(schema, body);
  if (!result.success) throw new HttpError(400, z.prettifyError(result.error));
  return result.data;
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
        store.announce(parse(PresenceEntrySchema, await readJson(req, maxBodyBytes)));
        return send(res, 204);
      }
      if (method === "POST" && url.pathname === "/withdraw") {
        store.withdraw(parse(WithdrawSchema, await readJson(req, maxBodyBytes)).nodeId);
        return send(res, 204);
      }
      if (method === "GET" && url.pathname === "/list") {
        return send(res, 200, store.list());
      }
      if (method === "POST" && url.pathname === "/signal") {
        store.signal(parse(SignalMessageSchema, await readJson(req, maxBodyBytes)));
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
