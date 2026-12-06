import { PlexusIdentityError } from "../errors.js";
import { canonicalBytes } from "../identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { HopAttestation, PlexusEnvelope, Stamps } from "../types.js";
import { MAX_AVOID } from "../wire.js";
import { openBody, sealBody } from "./seal.js";

export { MAX_AVOID };

type EnvelopeHeader = Pick<PlexusEnvelope, "msgId" | "stamps" | "emitAt" | "avoid">;

function headerFields(envelope: EnvelopeHeader): (string | number)[] {
  const { stamps } = envelope;
  return [
    envelope.msgId,
    stamps.from,
    stamps.to,
    stamps.type,
    stamps.requestId ?? "",
    stamps.replyTo ?? "",
    stamps.error ? 1 : 0,
    envelope.emitAt,
    JSON.stringify(envelope.avoid ?? []),
  ];
}

/** En-tête d'un message, données associées du corps chiffré : lisible, mais lié au corps. */
function headerBytes(envelope: EnvelopeHeader): Uint8Array<ArrayBuffer> {
  return canonicalBytes(["plexus-envelope-header", ...headerFields(envelope)]);
}

/** Champs couverts par la signature de l'émetteur : tout sauf `hops` et `maxHops`, modifiés en route. */
function signedBytes(
  envelope: Omit<PlexusEnvelope, "signature" | "publicKey" | "hops">,
): Uint8Array<ArrayBuffer> {
  const { sealed } = envelope;
  return canonicalBytes([
    "plexus-envelope",
    ...headerFields(envelope),
    JSON.stringify(envelope.body ?? null),
    sealed ? JSON.stringify([sealed.epk.x, sealed.epk.y, sealed.iv, sealed.ct]) : "",
  ]);
}

function hopBytes(msgId: string, previousSignature: string, from: string, nodeId: string) {
  return canonicalBytes(["plexus-hop", msgId, previousSignature, from, nodeId]);
}

/** Dédoublonne une liste `avoid`. Lève `PlexusIdentityError` au-delà de `MAX_AVOID` nœuds. */
export function checkAvoid(avoid: string[]): string[] {
  const unique = [...new Set(avoid)];
  if (unique.length > MAX_AVOID || unique.some((id) => typeof id !== "string")) {
    throw new PlexusIdentityError(`avoid must list at most ${MAX_AVOID} nodeIds`);
  }
  return unique;
}

/**
 * Signe un message. Avec `recipient`, le corps est chiffré pour cette clé (`sealed`) : seul le
 * destinataire peut le lire, les relais ne voient que l'en-tête. Sans, il part en clair (`body`).
 */
export async function signEnvelope(
  identity: PlexusIdentity,
  stamps: Stamps,
  body: unknown,
  maxHops: number,
  avoid: string[] = [],
  recipient?: PublicKeyJwk,
): Promise<PlexusEnvelope> {
  const unique = checkAvoid(avoid);
  const header = {
    msgId: crypto.randomUUID(),
    emitAt: Date.now(),
    stamps,
    ...(unique.length > 0 && { avoid: unique }),
  };
  const unsigned = {
    ...header,
    maxHops,
    ...(recipient ? { sealed: await sealBody(body, recipient, headerBytes(header)) } : { body }),
  };
  return {
    ...unsigned,
    hops: [],
    publicKey: identity.publicKey,
    signature: await identity.sign(signedBytes(unsigned)),
  };
}

/** Déchiffre le corps d'un message adressé à `identity`. Lève une erreur s'il a été altéré. */
export function openEnvelope(identity: PlexusIdentity, envelope: PlexusEnvelope): Promise<unknown> {
  if (!envelope.sealed) throw new PlexusIdentityError("The message body is not sealed");
  return openBody(identity, envelope.sealed, headerBytes(envelope));
}

/** Le relais `identity` atteste avoir reçu le message de son pair direct `from`. */
export async function attestHop(
  identity: PlexusIdentity,
  envelope: PlexusEnvelope,
  from: string,
): Promise<PlexusEnvelope> {
  const previous = envelope.hops.at(-1)?.signature ?? envelope.signature;
  const hop: HopAttestation = {
    nodeId: identity.nodeId,
    from,
    publicKey: identity.publicKey,
    signature: await identity.sign(hopBytes(envelope.msgId, previous, from, identity.nodeId)),
  };
  return { ...envelope, hops: [...envelope.hops, hop] };
}

export function verifyEnvelope(
  envelope: PlexusEnvelope,
  senderKey: PublicKeyJwk,
): Promise<boolean> {
  return PlexusIdentity.verify(senderKey, signedBytes(envelope), envelope.signature);
}

/** Empreintes des clés déjà vues, calculées une fois par clé (cache borné). */
export class Fingerprints {
  private readonly cache = new Map<string, string>();

  constructor(private readonly maxEntries = 1_000) {}

  /** `nodeId` est-il l'empreinte de `key` ? */
  async matches(key: PublicKeyJwk, nodeId: string): Promise<boolean> {
    const cacheKey = `${key.x}|${key.y}`;
    let fingerprint = this.cache.get(cacheKey);
    if (fingerprint === undefined) {
      fingerprint = (await PlexusIdentity.nodeIdOf(key).catch(() => null)) ?? "";
      if (this.cache.size >= this.maxEntries) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(cacheKey, fingerprint);
    }
    return fingerprint === nodeId;
  }

  /** Clé de l'émetteur portée par l'enveloppe, si `stamps.from` en est l'empreinte. */
  async senderKey(envelope: PlexusEnvelope): Promise<PublicKeyJwk | undefined> {
    return (await this.matches(envelope.publicKey, envelope.stamps.from))
      ? envelope.publicKey
      : undefined;
  }
}

/**
 * Vérifie la chaîne d'attestations : chaque relais déclare le pair dont il a reçu le message, qui
 * doit être l'émetteur ou le relais précédent ; chaque signature couvre la précédente. Le dernier
 * de la chaîne doit être `linkPeer`, le pair direct qui vient de remettre le message : il ne peut
 * pas mentir sur son identité (lien authentifié), donc pas s'effacer.
 * Retourne les relais traversés, ou `undefined` si la chaîne est invalide.
 */
export async function verifyHops(
  envelope: PlexusEnvelope,
  linkPeer: string,
  fingerprints: Fingerprints,
): Promise<string[] | undefined> {
  let previousNode = envelope.stamps.from;
  let previousSignature = envelope.signature;
  for (const hop of envelope.hops) {
    if (hop.from !== previousNode) return undefined;
    if (!(await fingerprints.matches(hop.publicKey, hop.nodeId))) return undefined;
    const bytes = hopBytes(envelope.msgId, previousSignature, hop.from, hop.nodeId);
    if (!(await PlexusIdentity.verify(hop.publicKey, bytes, hop.signature))) return undefined;
    previousNode = hop.nodeId;
    previousSignature = hop.signature;
  }
  if (previousNode !== linkPeer) return undefined;
  return envelope.hops.map((hop) => hop.nodeId);
}

/** Ensemble borné des `msgId` déjà traités, pour ignorer doublons et rejeux. */
export class SeenMessages {
  private readonly seen = new Set<string>();

  constructor(private readonly maxEntries = 2_000) {}

  has(msgId: string): boolean {
    return this.seen.has(msgId);
  }

  /** Retourne `false` si le message a déjà été vu, sinon le marque et retourne `true`. */
  markIfNew(msgId: string): boolean {
    if (this.seen.has(msgId)) return false;
    if (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.seen.add(msgId);
    return true;
  }
}
