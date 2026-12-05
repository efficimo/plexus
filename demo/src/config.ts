import type { BeaconProvider, DetectedIdentityStore } from "@efficimo/plexus";
import { detectIdentityStore, HttpBeacon } from "@efficimo/plexus";

export function createLocalBeacon(): BeaconProvider {
  return new HttpBeacon({
    url: import.meta.env.VITE_LOBBY_URL ?? "http://localhost:3000",
  });
}

/**
 * Clé propre à l'onglet (sessionStorage, survit au rechargement) : tant que l'élection d'un gateway
 * par navigateur n'existe pas, chaque onglet est un nœud distinct avec sa propre identité.
 */
function tabKey(): string {
  const existing = sessionStorage.getItem("plexus:tab");
  if (existing) return existing;
  const created = crypto.randomUUID().slice(0, 8);
  sessionStorage.setItem("plexus:tab", created);
  return created;
}

/** Identité du nœud : propre à l'onglet (IndexedDB, chiffré, ou mémoire). */
export function detectTabIdentityStore(passphrase?: string): Promise<DetectedIdentityStore> {
  return detectIdentityStore({ dbName: `plexus-demo-${tabKey()}`, passphrase });
}

/**
 * Identité de l'utilisateur : partagée par tous les onglets du navigateur. Deux onglets sont deux
 * nœuds du même utilisateur. C'est elle qu'on sauvegarde pour changer d'appareil.
 */
export function detectUserIdentityStore(passphrase?: string): Promise<DetectedIdentityStore> {
  return detectIdentityStore({ dbName: "plexus-demo-user", passphrase });
}

/** `?maxDirect=2` (par exemple) limite les liens directs, pour voir des nœuds joints par relais. */
export function maxDirectFromUrl(): number | undefined {
  const value = Number(new URLSearchParams(location.search).get("maxDirect"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Nom affiché, mémorisé pour le navigateur (il est aussi publié dans le profil signé). */
export function nameFor(userId: string): string {
  return localStorage.getItem("plexus:name") ?? `Architecte-${userId.slice(0, 4)}`;
}

export function rememberName(name: string): void {
  localStorage.setItem("plexus:name", name);
}

/** Télécharge un objet JSON : fonctionne dans tous les navigateurs (pas de File System Access API). */
export function downloadJson(filename: string, data: unknown): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
