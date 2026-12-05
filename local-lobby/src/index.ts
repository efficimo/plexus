import { createLobbyServer } from "./server.js";

const PORT = Number(process.env.PORT ?? 3000);
const PRESENCE_TTL_MS = Number(process.env.LOBBY_PRESENCE_TTL_MS ?? 60_000);

createLobbyServer({ presenceTtlMs: PRESENCE_TTL_MS }).listen(PORT, () => {
  console.log(`local-lobby listening on :${PORT}`);
});
