/**
 * Liens de connexion de la démo. Plexus fournit le signal signé (offre ou réponse) ; son encodage
 * et son transport sont l'affaire de l'application. Ici : JSON compressé (`deflate-raw`), en
 * base64url, préfixé d'une version, dans le fragment de l'URL — que le navigateur n'envoie pas au
 * serveur qui sert la page.
 */

export type LinkKind = "offer" | "answer";

const VERSION = "1";
/** Au-delà, le signal décompressé est refusé : un signal pèse quelques kilo-octets. */
const MAX_DECODED_BYTES = 256 * 1024;

export async function encodeSignal(signal: unknown): Promise<string> {
  const json = new Blob([JSON.stringify(signal)]);
  const compressed = await new Response(
    json.stream().pipeThrough(new CompressionStream("deflate-raw")),
  ).arrayBuffer();
  return VERSION + toBase64Url(new Uint8Array(compressed));
}

/** Le signal d'un lien, à valider ensuite par Plexus (`acceptSignal`). */
export async function decodeSignal(encoded: string): Promise<unknown> {
  if (!encoded.startsWith(VERSION)) throw new Error("Lien d'une version inconnue de la démo");
  const bytes = fromBase64Url(encoded.slice(VERSION.length));
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_DECODED_BYTES) {
      await reader.cancel();
      throw new Error("Lien trop volumineux");
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks as BlobPart[]).text());
}

/** Le signal porté par le fragment de l'URL (`#offer=…`, `#answer=…`), s'il y en a un. */
export function signalFromUrl(
  href = location.href,
): { kind: LinkKind; encoded: string } | undefined {
  const match = /#(offer|answer)=([\w-]+)$/.exec(href.trim());
  return match ? { kind: match[1] as LinkKind, encoded: match[2] as string } : undefined;
}

/** Retire le signal de l'URL : à usage unique, il échouerait au rechargement. */
export function forgetSignalInUrl(): void {
  history.replaceState(null, "", location.pathname + location.search);
}

/**
 * Lien vers cette démo qui porte un signal. `ns` ouvre la page sous un autre jeu de clés, comme un
 * autre navigateur ; `back` est celui de l'invitant, pour que la réponse lui revienne.
 */
export function signalLink(
  kind: LinkKind,
  encoded: string,
  { ns, back }: { ns?: string; back?: string } = {},
): string {
  const url = new URL(location.pathname, location.origin);
  // `?lobby=none` suit le lien : l'autre page se relie aussi sans lobby.
  const lobby = new URLSearchParams(location.search).get("lobby");
  if (lobby) url.searchParams.set("lobby", lobby);
  if (ns) url.searchParams.set("ns", ns);
  if (back) url.searchParams.set("back", back);
  url.hash = `${kind}=${encoded}`;
  return url.toString();
}

/** Le jeu de clés de l'invitant, quand l'offre a été ouverte dans le même navigateur. */
export function backFromUrl(): string | undefined {
  return new URLSearchParams(location.search).get("back") ?? undefined;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
