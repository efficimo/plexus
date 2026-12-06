import { PlexusIdentityError } from "../errors.js";
import { canonicalBytes, fromBase64Url, toBase64Url } from "../identity/encoding.js";
import type { PlexusIdentity, PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { SealedBody } from "../types.js";

const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
const HKDF_INFO = new TextEncoder().encode("plexus-e2e-v1");

/**
 * Clé AES-GCM dérivée du secret ECDH par HKDF-SHA-256. Le sel lie la clé aux deux clés publiques :
 * l'éphémère de l'émetteur et celle du destinataire.
 */
async function contentKey(
  shared: ArrayBuffer,
  ephemeral: PublicKeyJwk,
  recipient: PublicKeyJwk,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const salt = canonicalBytes([ephemeral.x, ephemeral.y, recipient.x, recipient.y]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: HKDF_INFO },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

/** `undefined` survit au chiffrement : le corps est emballé dans un tableau. */
function encodeBody(body: unknown): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify(body === undefined ? [] : [body]));
}

function decodeBody(bytes: ArrayBuffer): unknown {
  const wrapped: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(wrapped) || wrapped.length > 1) throw new Error("Unexpected sealed body");
  return wrapped[0];
}

/**
 * Chiffre un corps pour la clé `recipient` (ECIES) : paire ECDH éphémère, HKDF, AES-256-GCM.
 * `header` (identifiants, émetteur, destinataire…) est passé en données associées : le corps
 * chiffré ne peut pas être recollé dans un autre message.
 */
export async function sealBody(
  body: unknown,
  recipient: PublicKeyJwk,
  header: Uint8Array<ArrayBuffer>,
): Promise<SealedBody> {
  const ephemeral = await crypto.subtle.generateKey(ECDH, false, ["deriveBits"]);
  const recipientKey = await crypto.subtle.importKey("jwk", recipient, ECDH, false, []);
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: recipientKey },
    ephemeral.privateKey,
    256,
  );
  const { x, y } = await crypto.subtle.exportKey("jwk", ephemeral.publicKey);
  if (!x || !y) throw new PlexusIdentityError("Could not export the ephemeral key");
  const epk: PublicKeyJwk = { kty: "EC", crv: "P-256", x, y };
  const key = await contentKey(shared, epk, recipient, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: header },
    key,
    encodeBody(body),
  );
  return { epk, iv: toBase64Url(iv), ct: toBase64Url(ciphertext) };
}

/** Déchiffre un corps adressé à `identity`. Lève une erreur si le corps ou l'en-tête ont changé. */
export async function openBody(
  identity: PlexusIdentity,
  sealed: SealedBody,
  header: Uint8Array<ArrayBuffer>,
): Promise<unknown> {
  const shared = await identity.deriveSharedSecret(sealed.epk);
  const key = await contentKey(shared, sealed.epk, identity.publicKey, "decrypt");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64Url(sealed.iv), additionalData: header },
    key,
    fromBase64Url(sealed.ct),
  );
  return decodeBody(plaintext);
}
