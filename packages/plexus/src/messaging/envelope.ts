import { canonicalBytes } from "../identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "../identity/PlexusIdentity.js";
import type { PlexusEnvelope, Stamps } from "../types.js";

/** Champs couverts par la signature de l'émetteur : tout sauf `hops` et `maxHops`, modifiés en route. */
function signedBytes(
  envelope: Omit<PlexusEnvelope, "signature" | "publicKey">,
): Uint8Array<ArrayBuffer> {
  const { stamps } = envelope;
  return canonicalBytes([
    "plexus-envelope",
    envelope.msgId,
    stamps.from,
    stamps.to,
    stamps.type,
    stamps.requestId ?? "",
    stamps.replyTo ?? "",
    stamps.error ? 1 : 0,
    envelope.emitAt,
    JSON.stringify(envelope.body ?? null),
  ]);
}

export async function signEnvelope(
  identity: PlexusIdentity,
  stamps: Stamps,
  body: unknown,
  maxHops: number,
): Promise<PlexusEnvelope> {
  const unsigned = {
    msgId: crypto.randomUUID(),
    maxHops,
    hops: [identity.nodeId],
    emitAt: Date.now(),
    stamps,
    body,
  };
  return {
    ...unsigned,
    publicKey: identity.publicKey,
    signature: await identity.sign(signedBytes(unsigned)),
  };
}

export function verifyEnvelope(
  envelope: PlexusEnvelope,
  senderKey: PublicKeyJwk,
): Promise<boolean> {
  return PlexusIdentity.verify(senderKey, signedBytes(envelope), envelope.signature);
}

export function isEnvelopeShape(value: unknown): value is PlexusEnvelope {
  const envelope = value as PlexusEnvelope | null;
  return (
    typeof envelope?.msgId === "string" &&
    typeof envelope.signature === "string" &&
    typeof envelope.emitAt === "number" &&
    typeof envelope.maxHops === "number" &&
    Array.isArray(envelope.hops) &&
    typeof envelope.stamps?.from === "string" &&
    typeof envelope.stamps.to === "string" &&
    typeof envelope.stamps.type === "string" &&
    typeof envelope.publicKey?.x === "string" &&
    typeof envelope.publicKey.y === "string"
  );
}

/**
 * Résout la clé d'un émetteur à partir de celle que porte l'enveloppe : retenue seulement si le
 * `nodeId` en est l'empreinte. Mémoïse l'empreinte, calculée une fois par clé.
 */
export class SenderKeys {
  private readonly fingerprints = new Map<string, string>();

  constructor(private readonly maxEntries = 1_000) {}

  async resolve(envelope: PlexusEnvelope): Promise<PublicKeyJwk | undefined> {
    const key = envelope.publicKey;
    const cacheKey = `${key.x}|${key.y}`;
    let nodeId = this.fingerprints.get(cacheKey);
    if (nodeId === undefined) {
      nodeId = (await PlexusIdentity.nodeIdOf(key).catch(() => null)) ?? "";
      if (this.fingerprints.size >= this.maxEntries) {
        const oldest = this.fingerprints.keys().next().value;
        if (oldest !== undefined) this.fingerprints.delete(oldest);
      }
      this.fingerprints.set(cacheKey, nodeId);
    }
    return nodeId === envelope.stamps.from ? key : undefined;
  }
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
