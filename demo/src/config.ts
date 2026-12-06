import { HttpLobby, type Lobby } from "@efficimo/plexus";

/**
 * Le lobby de la démo : `VITE_LOBBY_URL`, ou le lobby local en développement. Sans lobby (build
 * publié sans `VITE_LOBBY_URL`, ou `?lobby=none`), les nœuds se relient par lien.
 */
export function lobbyUrl(): string | undefined {
  if (new URLSearchParams(location.search).get("lobby") === "none") return undefined;
  return (
    import.meta.env.VITE_LOBBY_URL || (import.meta.env.DEV ? "http://localhost:3000" : undefined)
  );
}

export function createLobby(): Lobby | undefined {
  const url = lobbyUrl();
  return url ? HttpLobby.create(url) : undefined;
}

/** Le jeu de clés choisi par `?ns=…`, tel quel (sans le préfixe de `namespaceFromUrl`). */
export function rawNamespace(): string | undefined {
  return new URLSearchParams(location.search).get("ns") ?? undefined;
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
/** Le nom tapé à l'accueil, retenu par espace de noms : chaque identité de test garde le sien. */
const nameKey = () => `${namespaceFromUrl()}:name`;

export function storedName(): string | undefined {
  return localStorage.getItem(nameKey()) ?? undefined;
}

export function rememberName(name: string): void {
  localStorage.setItem(nameKey(), name);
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
