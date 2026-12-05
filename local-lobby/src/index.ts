import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { LobbyStore } from "./LobbyStore.js";

const PORT = Number(process.env.PORT ?? 3000);
const store = new LobbyStore();

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
  });
}

function json(res: ServerResponse, status: number, data?: unknown): void {
  const body = data !== undefined ? JSON.stringify(data) : "";
  res.writeHead(status, { "Content-Type": "application/json", ...CORS_HEADERS });
  res.end(body);
}

const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const method = req.method ?? "GET";

  // Preflight CORS
  if (method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  try {
    if (method === "POST" && url.pathname === "/publish") {
      store.publish((await readBody(req)) as Parameters<LobbyStore["publish"]>[0]);
      return json(res, 204);
    }

    if (method === "POST" && url.pathname === "/withdraw") {
      const { nodeId } = (await readBody(req)) as { nodeId: string };
      store.withdraw(nodeId);
      return json(res, 204);
    }

    if (method === "GET" && url.pathname === "/list") {
      return json(res, 200, store.list());
    }

    if (method === "POST" && url.pathname === "/reply") {
      const { targetNodeId, sdpAnswer } = (await readBody(req)) as {
        targetNodeId: string;
        sdpAnswer: string;
      };
      store.addReply(targetNodeId, sdpAnswer);
      return json(res, 204);
    }

    const repliesMatch = url.pathname.match(/^\/replies\/(.+)$/);
    if (repliesMatch) {
      const nodeId = decodeURIComponent(repliesMatch[1]);
      if (method === "GET") return json(res, 200, store.readReplies(nodeId));
      if (method === "DELETE") {
        store.clearReplies(nodeId);
        return json(res, 204);
      }
    }

    json(res, 404, { error: "Not found" });
  } catch (err) {
    json(res, 400, { error: (err as Error).message });
  }
});

server.listen(PORT, () => {
  console.log(`local-lobby listening on :${PORT}`);
});
