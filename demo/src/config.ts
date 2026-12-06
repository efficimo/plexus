import { HttpLobby, type Lobby } from "@efficimo/plexus";

export function createLocalLobby(): Lobby {
  return HttpLobby.create(import.meta.env.VITE_LOBBY_URL ?? "http://localhost:3000");
}

/** `?maxDirect=2` (par exemple) limite les liens directs, pour voir des nœuds joints par relais. */
export function maxDirectFromUrl(): number | undefined {
  const value = Number(new URLSearchParams(location.search).get("maxDirect"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Nom mémorisé pour le navigateur (il est aussi publié dans le profil signé). */
export function storedName(): string | undefined {
  return localStorage.getItem("plexus:name") ?? undefined;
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
