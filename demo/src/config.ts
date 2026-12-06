import { HttpLobby, type Lobby } from "@efficimo/plexus";

export function createLocalLobby(): Lobby {
  return HttpLobby.create(import.meta.env.VITE_LOBBY_URL ?? "http://localhost:3000");
}

/** `?maxDirect=2` (par exemple) limite les liens directs, pour voir des nœuds joints par relais. */
export function maxDirectFromUrl(): number | undefined {
  const value = Number(new URLSearchParams(location.search).get("maxDirect"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** `?ns=autre` : un autre jeu de clés, comme un second navigateur (pour tester une invitation). */
export function namespaceFromUrl(): string {
  const ns = new URLSearchParams(location.search).get("ns");
  return ns && /^[\w-]{1,32}$/.test(ns) ? `plexus-demo-${ns}` : "plexus-demo";
}

/** Invitation reçue par lien (`?invite=…`). */
export function inviteFromUrl(): string | undefined {
  return new URLSearchParams(location.search).get("invite") ?? undefined;
}

/** Retire l'invitation de l'URL : à usage unique, elle échouerait au rechargement. */
export function forgetInviteInUrl(): void {
  const url = new URL(location.href);
  url.searchParams.delete("invite");
  history.replaceState(null, "", url);
}

/** Lien d'invitation vers cette démo ; `ns` simule un autre navigateur. */
export function inviteLink(token: string, ns?: string): string {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set("invite", token);
  if (ns) url.searchParams.set("ns", ns);
  return url.toString();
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
