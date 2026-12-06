import type * as z from "zod/mini";
import { DeviceDelegationSchema } from "../wire.js";
import { canonicalBytes } from "./encoding.js";
import { PlexusIdentity, type PublicKeyJwk } from "./PlexusIdentity.js";

export type DeviceDelegation = z.infer<typeof DeviceDelegationSchema>;

function delegationBytes(delegation: Omit<DeviceDelegation, "signature">) {
  return canonicalBytes([
    "plexus-device-delegation",
    delegation.userId,
    delegation.userPublicKey.x,
    delegation.userPublicKey.y,
    delegation.devicePublicKey.x,
    delegation.devicePublicKey.y,
    delegation.issuedAt,
  ]);
}

function proofBytes(userId: string, nodeId: string) {
  return canonicalBytes(["plexus-device-node", userId, nodeId]);
}

/** La clé utilisateur délègue à une clé d'appareil le droit de demander des certificats de nœud. */
export async function delegateDevice(
  userIdentity: PlexusIdentity,
  devicePublicKey: PublicKeyJwk,
): Promise<DeviceDelegation> {
  const unsigned = {
    userId: userIdentity.nodeId,
    userPublicKey: userIdentity.publicKey,
    devicePublicKey,
    issuedAt: Date.now(),
  };
  return { ...unsigned, signature: await userIdentity.sign(delegationBytes(unsigned)) };
}

/** Vérifie qu'une délégation a été signée par la clé `userPublicKey` (et pour son `userId`). */
export async function verifyDelegation(
  delegation: unknown,
  user: { userId: string; userPublicKey: PublicKeyJwk },
): Promise<DeviceDelegation | undefined> {
  const parsed = DeviceDelegationSchema.safeParse(delegation);
  if (!parsed.success) return undefined;
  const { data } = parsed;
  if (data.userId !== user.userId) return undefined;
  if (data.userPublicKey.x !== user.userPublicKey.x) return undefined;
  if (data.userPublicKey.y !== user.userPublicKey.y) return undefined;
  const valid = await PlexusIdentity.verify(
    user.userPublicKey,
    delegationBytes(data),
    data.signature,
  ).catch(() => false);
  return valid ? data : undefined;
}

/** L'appareil désigne un de ses nœuds : « ce nœud est à moi ». */
export function signDeviceProof(
  device: PlexusIdentity,
  delegation: DeviceDelegation,
  nodeId: string,
): Promise<string> {
  return device.sign(proofBytes(delegation.userId, nodeId));
}

export function verifyDeviceProof(
  delegation: DeviceDelegation,
  nodeId: string,
  proof: string,
): Promise<boolean> {
  return PlexusIdentity.verify(
    delegation.devicePublicKey,
    proofBytes(delegation.userId, nodeId),
    proof,
  ).catch(() => false);
}
