import { Observable } from "@efficimo/observable";
import * as z from "zod/mini";
import { PlexusInviteError, PlexusRemoteError, PlexusStateError } from "../errors.js";
import {
  type DeviceDelegation,
  delegateDevice,
  signDeviceProof,
  verifyDelegation,
  verifyDeviceProof,
} from "../identity/device.js";
import { canonicalBytes, fromBase64Url, toBase64Url } from "../identity/encoding.js";
import type { PlexusIdentity } from "../identity/PlexusIdentity.js";
import {
  certifyNode,
  type PlexusUser,
  signProfile,
  type UserMetadata,
  type UserProfile,
  UserVerifier,
} from "../identity/user.js";
import {
  DeviceDelegationSchema,
  PlexusUserSchema,
  PublicKeyJwkSchema,
  UserMetadataSchema,
  UserProfileSchema,
} from "../wire.js";
import type { MeshPort } from "./port.js";

/**
 * Requêtes internes entre nœuds d'un même utilisateur (ou vers l'invitant). Le préfixe `plexus:`
 * est réservé : `Mesh.handle` le refuse.
 */
export const RESERVED_PREFIX = "plexus:";
export const DeviceRequest = {
  /** Nouvel appareil → invitant : secret de l'invitation et clé d'appareil. */
  invite: "plexus:invite",
  /** Nœud d'un appareil invité → détenteur de la clé : délégation et preuve de l'appareil. */
  certify: "plexus:certify",
  /** Nœud de l'utilisateur → détenteur de la clé : nouvelles métadonnées à signer. */
  profile: "plexus:profile",
  /** Nœud de l'utilisateur → détenteur de la clé : créer une invitation. */
  createInvite: "plexus:create-invite",
} as const;

const secret = () => z.string().check(z.minLength(16), z.maxLength(128));

const InviteTokenSchema = z.object({
  v: z.literal(1),
  /** Nœud invitant : c'est à lui que le nouvel appareil s'adresse. */
  nodeId: z.string().check(z.minLength(1), z.maxLength(128)),
  userId: z.string().check(z.minLength(1), z.maxLength(128)),
  secret: secret(),
  expiresAt: z.number(),
});
type InviteToken = z.infer<typeof InviteTokenSchema>;

const InviteRequestSchema = z.object({ secret: secret(), devicePublicKey: PublicKeyJwkSchema });
const CertifyRequestSchema = z.object({
  delegation: DeviceDelegationSchema,
  proof: z.string().check(z.maxLength(256)),
});
const ProfileRequestSchema = z.object({ metadata: UserMetadataSchema });
const CreateInviteRequestSchema = z.object({ ttlMs: z.optional(z.number()) });
const EnrolledSchema = z.object({
  user: PlexusUserSchema,
  delegation: z.optional(DeviceDelegationSchema),
});
const DeviceInviteSchema = z.object({ token: z.string(), expiresAt: z.number() });

/** Invitation à transmettre au nouvel appareil (lien, QR code…). Usage unique. */
export interface DeviceInvite {
  /** À passer à `Plexus.connect(lobby, { invite: token })` sur le nouvel appareil. */
  token: string;
  expiresAt: number;
}

export interface InviteOptions {
  /** Durée de validité (défaut : 10 min). */
  ttlMs?: number;
  /**
   * Comparaison des codes : appelé quand un appareil se présente avec l'invitation, avec le code
   * court qu'il affiche aussi (`onInviteCode`). Retourner `false` refuse l'appareil. Seulement
   * sur l'appareil qui détient la clé utilisateur.
   */
  confirm?: (request: { code: string; nodeId: string }) => boolean | Promise<boolean>;
}

const DEFAULT_INVITE_TTL_MS = 10 * 60_000;
const MAX_INVITE_TTL_MS = 7 * 24 * 3_600_000;

export function encodeInvite(token: InviteToken): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(token)));
}

export function decodeInvite(text: string): InviteToken {
  try {
    const json = JSON.parse(new TextDecoder().decode(fromBase64Url(text.trim())));
    const parsed = InviteTokenSchema.safeParse(json);
    if (parsed.success) return parsed.data;
  } catch {
    // Rejeté plus bas.
  }
  throw new PlexusInviteError("Malformed invite");
}

/** Code court à comparer sur les deux écrans : dérivé des deux nœuds et du secret. */
export async function inviteCode(
  inviterId: string,
  inviteeId: string,
  inviteSecret: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    canonicalBytes(["plexus-invite-code", inviterId, inviteeId, inviteSecret]),
  );
  const value = new DataView(digest).getUint32(0) % 1_000_000;
  return value.toString().padStart(6, "0");
}

function randomSecret(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/**
 * Ce que fait un nœud qui détient la clé utilisateur pour les autres nœuds de l'utilisateur et
 * pour les appareils qu'il invite. Rien d'autre ne signe avec cette clé.
 */
export class KeyHolder {
  /** Chaque profil signé ici, à la demande de ce nœud ou d'un autre nœud de l'utilisateur. */
  readonly profiles = new Observable<UserProfile>();
  private readonly invites = new Map<string, { expiresAt: number; options: InviteOptions }>();

  constructor(
    readonly identity: PlexusIdentity,
    private readonly port: MeshPort,
    /** Appelé à chaque invitation créée : sa présentation doit revenir à cet onglet. */
    private readonly onInvite?: (secret: string, expiresAt: number) => void,
  ) {}

  createInvite(options: InviteOptions = {}): DeviceInvite {
    const ttlMs = Math.min(Math.max(options.ttlMs ?? DEFAULT_INVITE_TTL_MS, 1), MAX_INVITE_TTL_MS);
    const expiresAt = Date.now() + ttlMs;
    const inviteSecret = randomSecret();
    this.prune();
    this.invites.set(inviteSecret, { expiresAt, options });
    this.onInvite?.(inviteSecret, expiresAt);
    const token = encodeInvite({
      v: 1,
      nodeId: this.port.nodeId,
      userId: this.port.userId,
      secret: inviteSecret,
      expiresAt,
    });
    return { token, expiresAt };
  }

  async setProfile(metadata: UserMetadata): Promise<UserProfile> {
    const profile = await signProfile(this.identity, metadata);
    await this.port.updateProfile(profile);
    this.profiles.next(profile);
    return profile;
  }

  /**
   * Traite une requête réservée, ou retourne `undefined` si `type` n'en est pas une.
   * `fromUserId` : utilisateur vérifié de l'émetteur.
   */
  handle(
    type: string,
    from: string,
    fromUserId: string | undefined,
    body: unknown,
  ): Promise<unknown> | undefined {
    switch (type) {
      case DeviceRequest.invite:
        return this.acceptInvite(from, body);
      case DeviceRequest.certify:
        return this.certify(from, body);
      case DeviceRequest.profile:
        return this.relayProfile(fromUserId, body);
      case DeviceRequest.createInvite:
        return this.relayInvite(fromUserId, body);
      default:
        return undefined;
    }
  }

  private async acceptInvite(from: string, body: unknown): Promise<unknown> {
    const request = parse(InviteRequestSchema, body);
    const invite = this.invites.get(request.secret);
    // Usage unique : retiré dès la première présentation, acceptée ou non.
    this.invites.delete(request.secret);
    if (!invite || invite.expiresAt < Date.now()) {
      throw new PlexusInviteError("Unknown, used or expired invite");
    }
    if (invite.options.confirm) {
      const code = await inviteCode(this.port.nodeId, from, request.secret);
      if (!(await invite.options.confirm({ code, nodeId: from }))) {
        throw new PlexusInviteError("Invite declined");
      }
    }
    return {
      user: await this.userFor(from),
      delegation: await delegateDevice(this.identity, request.devicePublicKey),
    };
  }

  private async certify(from: string, body: unknown): Promise<unknown> {
    const request = parse(CertifyRequestSchema, body);
    const delegation = await verifyDelegation(request.delegation, {
      userId: this.identity.nodeId,
      userPublicKey: this.identity.publicKey,
    });
    if (!delegation || !(await verifyDeviceProof(delegation, from, request.proof))) {
      throw new PlexusInviteError("Invalid device delegation");
    }
    return { user: await this.userFor(from) };
  }

  private async relayProfile(fromUserId: string | undefined, body: unknown): Promise<unknown> {
    this.requireSameUser(fromUserId);
    return this.setProfile(parse(ProfileRequestSchema, body).metadata);
  }

  private async relayInvite(fromUserId: string | undefined, body: unknown): Promise<unknown> {
    this.requireSameUser(fromUserId);
    return this.createInvite({ ttlMs: parse(CreateInviteRequestSchema, body).ttlMs });
  }

  private async userFor(nodeId: string): Promise<PlexusUser> {
    return {
      certificate: await certifyNode(this.identity, nodeId),
      profile: this.port.user.profile,
    };
  }

  private requireSameUser(fromUserId: string | undefined): void {
    if (fromUserId !== this.identity.nodeId) {
      throw new PlexusStateError("Only nodes of this user may ask that");
    }
  }

  private prune(): void {
    const now = Date.now();
    for (const [key, invite] of this.invites) {
      if (invite.expiresAt < now) this.invites.delete(key);
    }
  }
}

function parse<T>(schema: z.ZodMiniType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new PlexusStateError("Malformed device request");
  return parsed.data;
}

/** Réponse distante convertie en `PlexusInviteError` lisible. */
function remoteMessage(error: unknown): string {
  if (error instanceof PlexusRemoteError) {
    const payload = error.payload as { error?: unknown } | undefined;
    if (typeof payload?.error === "string") return payload.error;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Côté utilisateur sans la clé : profil signé par un autre de ses nœuds. */
export async function parseRelayedProfile(response: unknown): Promise<UserProfile> {
  return parse(UserProfileSchema, response);
}

export async function parseRelayedInvite(response: unknown): Promise<DeviceInvite> {
  return parse(DeviceInviteSchema, response);
}

export interface Enrollment {
  user: PlexusUser;
  delegation: DeviceDelegation;
}

/**
 * Nouvel appareil : présente l'invitation à l'invitant par un nœud provisoire déjà dans le
 * maillage, et reçoit certificat de nœud et délégation pour sa clé d'appareil.
 */
export async function redeemInvite(
  port: MeshPort,
  token: string,
  device: PlexusIdentity,
  options: { timeoutMs: number; onCode?: (code: string) => void },
): Promise<Enrollment> {
  const invite = decodeInvite(token);
  if (invite.expiresAt < Date.now()) throw new PlexusInviteError("Expired invite");
  options.onCode?.(await inviteCode(invite.nodeId, port.nodeId, invite.secret));
  let response: unknown;
  try {
    response = await port.request({
      to: invite.nodeId,
      type: DeviceRequest.invite,
      body: { secret: invite.secret, devicePublicKey: device.publicKey },
      timeout: options.timeoutMs,
    });
  } catch (error) {
    throw new PlexusInviteError(`Invite refused: ${remoteMessage(error)}`, { cause: error });
  }
  const enrolled = await checkEnrollment(response, port.nodeId, invite.userId);
  const delegation = await verifyDelegation(enrolled.delegation, enrolled.user.certificate);
  if (
    !delegation ||
    delegation.devicePublicKey.x !== device.publicKey.x ||
    delegation.devicePublicKey.y !== device.publicKey.y
  ) {
    throw new PlexusInviteError("The inviter returned an invalid device delegation");
  }
  return { user: enrolled.user, delegation };
}

/**
 * Nouvel onglet d'un appareil invité : demande un certificat de nœud à un nœud de l'utilisateur
 * qui détient la clé, sur présentation de la délégation de l'appareil.
 */
export async function certifyByDelegation(
  port: MeshPort,
  delegation: DeviceDelegation,
  device: PlexusIdentity,
  options: { timeoutMs: number },
): Promise<PlexusUser> {
  const proof = await signDeviceProof(device, delegation, port.nodeId);
  const response = await askUserNodes(
    port,
    delegation.userId,
    (to) =>
      port.request({
        to,
        type: DeviceRequest.certify,
        body: { delegation, proof },
        timeout: options.timeoutMs,
      }),
    options.timeoutMs,
  );
  return (await checkEnrollment(response, port.nodeId, delegation.userId)).user;
}

async function checkEnrollment(
  response: unknown,
  nodeId: string,
  userId: string,
): Promise<z.infer<typeof EnrolledSchema>> {
  const parsed = EnrolledSchema.safeParse(response);
  if (
    !parsed.success ||
    parsed.data.user.certificate.userId !== userId ||
    !(await new UserVerifier().verify(parsed.data.user, nodeId))
  ) {
    throw new PlexusInviteError("Invalid certificate received for this node");
  }
  return parsed.data;
}

/**
 * Interroge chaque nœud de l'utilisateur `userId` dès qu'il apparaît, jusqu'à la première réponse
 * favorable : ceux qui n'ont pas la clé refusent, celui qui l'a peut n'arriver qu'ensuite.
 */
function askUserNodes(
  port: MeshPort,
  userId: string,
  ask: (nodeId: string) => Promise<unknown>,
  timeoutMs: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const asked = new Set<string>();
    const reasons: string[] = [];
    let settled = false;
    let subscription: { unsubscribe(): void } | undefined;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      queueMicrotask(() => subscription?.unsubscribe());
      outcome();
    };
    const timer = setTimeout(() => {
      const why = reasons.length > 0 ? reasons.join("; ") : "no node of this user is reachable";
      finish(() =>
        reject(new PlexusInviteError(`No device holding the user key certified this node: ${why}`)),
      );
    }, timeoutMs);
    subscription = port.users.subscribe((users) => {
      for (const nodeId of users[userId]?.nodeIds ?? []) {
        if (asked.has(nodeId)) continue;
        asked.add(nodeId);
        ask(nodeId).then(
          (response) => finish(() => resolve(response)),
          (error) => reasons.push(remoteMessage(error)),
        );
      }
    });
  });
}
