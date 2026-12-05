import { GistBeacon, HttpBeacon } from "@efficimo/plexus";
import type { BeaconProvider } from "@efficimo/plexus";

export const isGistMode = import.meta.env.VITE_PROVIDER === "gist";

export function createLocalBeacon(): BeaconProvider {
  return new HttpBeacon({
    url: import.meta.env.VITE_LOBBY_URL ?? "http://localhost:3000",
  });
}

export function createGistBeacon(token: string, lobbyGistId: string, passphrase: string): BeaconProvider {
  return new GistBeacon({ token, lobbyGistId, passphrase });
}

export function getOrCreateIdentity(): { nodeId: string; userId: string } {
  const nodeId =
    localStorage.getItem("plexus:nodeId") ??
    Array.from(crypto.getRandomValues(new Uint8Array(8)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const userId =
    localStorage.getItem("plexus:userId") ?? `Architecte-${nodeId.slice(0, 4)}`;
  localStorage.setItem("plexus:nodeId", nodeId);
  localStorage.setItem("plexus:userId", userId);
  return { nodeId, userId };
}
