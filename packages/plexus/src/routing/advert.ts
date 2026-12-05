import type * as z from "zod/mini";
import { canonicalBytes } from "../identity/encoding.js";
import { PlexusIdentity } from "../identity/PlexusIdentity.js";
import { type PlexusUser, UserVerifier } from "../identity/user.js";
import { RouteAdvertSchema } from "../wire.js";

/** Annonce de joignabilité signée par la destination (voir `RouteAdvertSchema`). */
export type RouteAdvert = z.infer<typeof RouteAdvertSchema>;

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

  async verify(value: unknown): Promise<boolean> {
    const parsed = RouteAdvertSchema.safeParse(value);
    if (!parsed.success) return false;
    const advert = parsed.data;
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
