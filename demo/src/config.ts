import type { BeaconProvider } from "@efficimo/plexus";
import { HttpBeacon } from "@efficimo/plexus";

export function createLocalBeacon(): BeaconProvider {
  return new HttpBeacon({
    url: import.meta.env.VITE_LOBBY_URL ?? "http://localhost:3000",
  });
}

/**
 * Identité par onglet (sessionStorage) : tant que l'élection d'un gateway par navigateur n'existe
 * pas, chaque onglet est un nœud distinct. Elle survit au rechargement de l'onglet.
 */
export function getOrCreateIdentity(): { nodeId: string; userId: string } {
  const nodeId =
    sessionStorage.getItem("plexus:nodeId") ??
    Array.from(crypto.getRandomValues(new Uint8Array(8)))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const userId = sessionStorage.getItem("plexus:userId") ?? `Architecte-${nodeId.slice(0, 4)}`;
  sessionStorage.setItem("plexus:nodeId", nodeId);
  sessionStorage.setItem("plexus:userId", userId);
  return { nodeId, userId };
}
