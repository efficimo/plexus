import { PlexusIdentityError } from "../errors.js";
import { canonicalBytes } from "./encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "./PlexusIdentity.js";

/** Taille maximale des métadonnées d'un profil, sérialisées en JSON. */
export const MAX_METADATA_BYTES = 2_048;

/** Métadonnées publiques d'un utilisateur (`name`, avatar, rôle…) : un objet JSON libre. */
export type UserMetadata = Record<string, unknown>;

/**
 * Certificat signé par la clé d'un utilisateur : « ce nœud m'appartient ». Un utilisateur
 * (une clé) peut certifier plusieurs nœuds : onglets, appareils.
 */
export interface NodeCertificate {
  /** Empreinte de `userPublicKey`, calculée comme un `nodeId`. */
  userId: string;
  userPublicKey: PublicKeyJwk;
  nodeId: string;
  issuedAt: number;
  signature: string;
}

/** Profil public signé par la clé de l'utilisateur : lisible par tous, infalsifiable. */
export interface UserProfile {
  userId: string;
  userPublicKey: PublicKeyJwk;
  metadata: UserMetadata;
  /** Le profil le plus récent d'un utilisateur l'emporte. */
  issuedAt: number;
  signature: string;
}

/** Ce qu'un nœud présente pour se réclamer d'un utilisateur. */
export interface PlexusUser {
  certificate: NodeCertificate;
  profile: UserProfile;
}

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metadataSize(metadata: UserMetadata): number {
  return new TextEncoder().encode(JSON.stringify(metadata)).byteLength;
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
  if (!isPlainObject(metadata)) throw new PlexusIdentityError("User metadata must be an object");
  // Aller-retour JSON : ce qui est signé est exactement ce que les autres nœuds recevront.
  const normalized = JSON.parse(JSON.stringify(metadata)) as UserMetadata;
  if (metadataSize(normalized) > MAX_METADATA_BYTES) {
    throw new PlexusIdentityError(`User metadata exceeds ${MAX_METADATA_BYTES} bytes`);
  }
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

function isUserShape(value: unknown): value is PlexusUser {
  const user = value as PlexusUser | null;
  const { certificate, profile } = user ?? ({} as Partial<PlexusUser>);
  return (
    typeof certificate?.userId === "string" &&
    typeof certificate.nodeId === "string" &&
    typeof certificate.issuedAt === "number" &&
    typeof certificate.signature === "string" &&
    typeof certificate.userPublicKey?.x === "string" &&
    typeof certificate.userPublicKey.y === "string" &&
    typeof profile?.userId === "string" &&
    typeof profile.issuedAt === "number" &&
    typeof profile.signature === "string" &&
    isPlainObject(profile.metadata) &&
    typeof profile.userPublicKey?.x === "string" &&
    typeof profile.userPublicKey.y === "string"
  );
}

/**
 * Vérifie qu'un nœud appartient bien à l'utilisateur qu'il déclare : `userId` empreinte de la clé,
 * certificat signé pour ce `nodeId`, profil signé par la même clé et de taille bornée. Résultats
 * mis en cache : un même utilisateur arrive par la présence, la signalisation et les annonces.
 */
export class UserVerifier {
  private readonly cache = new Map<string, boolean>();

  constructor(private readonly maxEntries = 1_000) {}

  async verify(user: unknown, nodeId: string): Promise<boolean> {
    if (!isUserShape(user)) return false;
    const { certificate, profile } = user;
    const key = `${nodeId}|${certificate.signature}|${profile.signature}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const valid = await this.check(user, nodeId);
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
    if (metadataSize(profile.metadata) > MAX_METADATA_BYTES) return false;
    return (
      (await PlexusIdentity.nodeIdOf(key).catch(() => null)) === certificate.userId &&
      (await PlexusIdentity.verify(key, certificateBytes(certificate), certificate.signature)) &&
      (await PlexusIdentity.verify(key, profileBytes(profile), profile.signature))
    );
  }
}
