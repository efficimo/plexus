import { canonicalBytes } from "../identity/encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "../identity/PlexusIdentity.js";
import { type PlexusUser, UserVerifier } from "../identity/user.js";

/**
 * Annonce de joignabilité émise et signée par la destination elle-même. Les relais la propagent
 * sans pouvoir la modifier : ils ne peuvent ni inventer une destination, ni prétendre à une route
 * plus fraîche que ce que la destination a signé.
 */
export interface RouteAdvert {
  nodeId: string;
  /** Utilisateur auquel appartient le nœud : certificat et profil signés par sa clé. */
  user: PlexusUser;
  publicKey: PublicKeyJwk;
  /** Croissant pour une même destination, y compris d'un redémarrage à l'autre. */
  seq: number;
  issuedAt: number;
  signature: string;
}

type UnsignedAdvert = Omit<RouteAdvert, "signature">;

function advertBytes(advert: UnsignedAdvert): Uint8Array<ArrayBuffer> {
  return canonicalBytes([
    "plexus-advert",
    advert.nodeId,
    advert.user.certificate.signature,
    advert.user.profile.signature,
    advert.publicKey.x,
    advert.publicKey.y,
    advert.seq,
    advert.issuedAt,
  ]);
}

export async function createAdvert(
  identity: PlexusIdentity,
  user: PlexusUser,
  seq: number,
): Promise<RouteAdvert> {
  const unsigned: UnsignedAdvert = {
    nodeId: identity.nodeId,
    user,
    publicKey: identity.publicKey,
    seq,
    issuedAt: Date.now(),
  };
  return { ...unsigned, signature: await identity.sign(advertBytes(unsigned)) };
}

/** Vérifie les annonces, avec un cache borné : une même annonce traverse plusieurs relais. */
export class AdvertVerifier {
  private readonly cache = new Map<string, boolean>();

  constructor(
    private readonly users = new UserVerifier(),
    private readonly maxEntries = 1_000,
  ) {}

  async verify(advert: RouteAdvert): Promise<boolean> {
    if (!isAdvertShape(advert)) return false;
    const key = `${advert.nodeId}|${advert.seq}|${advert.signature}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const valid =
      (await PlexusIdentity.nodeIdOf(advert.publicKey).catch(() => null)) === advert.nodeId &&
      (await PlexusIdentity.verify(advert.publicKey, advertBytes(advert), advert.signature)) &&
      (await this.users.verify(advert.user, advert.nodeId));
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, valid);
    return valid;
  }
}

function isAdvertShape(value: unknown): value is RouteAdvert {
  const advert = value as RouteAdvert | null;
  return (
    typeof advert?.nodeId === "string" &&
    typeof advert.user?.certificate?.signature === "string" &&
    typeof advert.user.profile?.signature === "string" &&
    typeof advert.seq === "number" &&
    typeof advert.issuedAt === "number" &&
    typeof advert.signature === "string" &&
    typeof advert.publicKey?.x === "string" &&
    typeof advert.publicKey?.y === "string"
  );
}
