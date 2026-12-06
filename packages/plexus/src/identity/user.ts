import * as z from "zod/mini";
import { PlexusIdentityError } from "../errors.js";
import {
  MAX_METADATA_BYTES,
  type NodeCertificateSchema,
  PlexusUserSchema,
  UserMetadataSchema,
  UserProfileSchema,
} from "../wire.js";
import { canonicalBytes } from "./encoding.js";
import { PlexusIdentity } from "./PlexusIdentity.js";

export { MAX_METADATA_BYTES };

/** Métadonnées publiques d'un utilisateur (`name`, avatar, rôle…) : un objet JSON libre. */
export type UserMetadata = Record<string, unknown>;
export type NodeCertificate = z.infer<typeof NodeCertificateSchema>;
export type UserProfile = z.infer<typeof UserProfileSchema>;
export type PlexusUser = z.infer<typeof PlexusUserSchema>;

/** Utilisateur vérifié, tel que l'exposent les API de Plexus. */
export interface UserSummary {
  userId: string;
  metadata: UserMetadata;
}

function certificateBytes(certificate: Omit<NodeCertificate, "signature">) {
  return canonicalBytes([
    "plexus-node-certificate",
    certificate.userId,
    certificate.userPublicKey.x,
    certificate.userPublicKey.y,
    certificate.nodeId,
    certificate.issuedAt,
  ]);
}

function profileBytes(profile: Omit<UserProfile, "signature">) {
  return canonicalBytes([
    "plexus-user-profile",
    profile.userId,
    profile.userPublicKey.x,
    profile.userPublicKey.y,
    JSON.stringify(profile.metadata),
    profile.issuedAt,
  ]);
}

/** La clé d'un utilisateur certifie un de ses nœuds. */
export async function certifyNode(
  userIdentity: PlexusIdentity,
  nodeId: string,
): Promise<NodeCertificate> {
  const unsigned = {
    userId: userIdentity.nodeId,
    userPublicKey: userIdentity.publicKey,
    nodeId,
    issuedAt: Date.now(),
  };
  return { ...unsigned, signature: await userIdentity.sign(certificateBytes(unsigned)) };
}

/** Signe un profil. Lève `PlexusIdentityError` si les métadonnées ne sont pas un objet JSON borné. */
export async function signProfile(
  userIdentity: PlexusIdentity,
  metadata: UserMetadata,
): Promise<UserProfile> {
  // Aller-retour JSON : ce qui est signé est exactement ce que les autres nœuds recevront.
  const parsed = UserMetadataSchema.safeParse(JSON.parse(JSON.stringify(metadata ?? null)));
  if (!parsed.success) {
    throw new PlexusIdentityError(`Invalid user metadata: ${z.prettifyError(parsed.error)}`);
  }
  const normalized = parsed.data;
  const unsigned = {
    userId: userIdentity.nodeId,
    userPublicKey: userIdentity.publicKey,
    metadata: normalized,
    issuedAt: Date.now(),
  };
  return { ...unsigned, signature: await userIdentity.sign(profileBytes(unsigned)) };
}

/**
 * Certificat et profil d'un nœud pour un utilisateur. Sans besoin de plusieurs appareils, la même
 * identité peut servir d'utilisateur et de nœud (`userId === nodeId`).
 */
export async function createPlexusUser(
  userIdentity: PlexusIdentity,
  node: PlexusIdentity | string,
  metadata: UserMetadata = {},
): Promise<PlexusUser> {
  const nodeId = typeof node === "string" ? node : node.nodeId;
  return {
    certificate: await certifyNode(userIdentity, nodeId),
    profile: await signProfile(userIdentity, metadata),
  };
}

export function summarize(user: PlexusUser): UserSummary {
  return { userId: user.certificate.userId, metadata: user.profile.metadata };
}

/**
 * Vérifie un profil seul, sans certificat de nœud : `userId` empreinte de `userPublicKey`, profil
 * signé par cette clé et de taille bornée (schéma). Sert à relire un profil rangé.
 */
export async function verifyProfile(profile: unknown): Promise<boolean> {
  const parsed = UserProfileSchema.safeParse(profile);
  if (!parsed.success) return false;
  const { userId, userPublicKey, signature } = parsed.data;
  return (
    (await PlexusIdentity.nodeIdOf(userPublicKey).catch(() => null)) === userId &&
    (await PlexusIdentity.verify(userPublicKey, profileBytes(parsed.data), signature).catch(
      () => false,
    ))
  );
}

/**
 * Vérifie qu'un nœud appartient bien à l'utilisateur qu'il déclare : `userId` empreinte de la clé,
 * certificat signé pour ce `nodeId`, profil signé par la même clé et de taille bornée (schéma). Résultats
 * mis en cache : un même utilisateur arrive par la présence, la signalisation et les annonces.
 */
export class UserVerifier {
  private readonly cache = new Map<string, boolean>();

  constructor(private readonly maxEntries = 1_000) {}

  async verify(user: unknown, nodeId: string): Promise<boolean> {
    const parsed = PlexusUserSchema.safeParse(user);
    if (!parsed.success) return false;
    const { certificate, profile } = parsed.data;
    // La clé couvre tout ce qui est signé : un utilisateur modifié qui garde ses signatures (un
    // nom changé par un relais, par exemple) n'est pas tenu pour valide parce que l'original l'était.
    const text = new TextDecoder();
    const key = [
      nodeId,
      certificate.signature,
      text.decode(certificateBytes(certificate)),
      profile.signature,
      text.decode(profileBytes(profile)),
    ].join("|");
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const valid = await this.check(parsed.data, nodeId);
    if (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, valid);
    return valid;
  }

  private async check({ certificate, profile }: PlexusUser, nodeId: string): Promise<boolean> {
    if (certificate.nodeId !== nodeId || profile.userId !== certificate.userId) return false;
    const key = certificate.userPublicKey;
    if (profile.userPublicKey.x !== key.x || profile.userPublicKey.y !== key.y) return false;
    return (
      (await PlexusIdentity.nodeIdOf(key).catch(() => null)) === certificate.userId &&
      (await PlexusIdentity.verify(key, certificateBytes(certificate), certificate.signature)) &&
      (await PlexusIdentity.verify(key, profileBytes(profile), profile.signature))
    );
  }
}
