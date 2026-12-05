import { AESVault, deriveKey, generateSalt } from "@efficimo/cipher";
import { PlexusIdentityError } from "../errors.js";
import { fromBase64Url, toBase64Url } from "./encoding.js";
import { type IdentityOptions, PlexusIdentity, type PublicKeyJwk } from "./PlexusIdentity.js";

/** Sauvegarde d'identité chiffrée par phrase de passe (PBKDF2-SHA-256 → AES-256-GCM). */
export interface IdentityBackup {
  format: "plexus-identity";
  v: 1;
  nodeId: string;
  publicKey: PublicKeyJwk;
  iterations: number;
  salt: string;
  /** IV + clé PKCS#8 chiffrée, en base64 (format `AESVault`). */
  data: string;
}

export interface BackupOptions {
  /** Itérations PBKDF2 (défaut : 600 000, recommandation OWASP). */
  iterations?: number;
}

const DEFAULT_ITERATIONS = 600_000;

export async function exportIdentityBackup(
  identity: PlexusIdentity,
  passphrase: string,
  options: BackupOptions = {},
): Promise<IdentityBackup> {
  if (!passphrase) throw new PlexusIdentityError("A passphrase is required");
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const salt = generateSalt();
  const vault = AESVault.fromKey(await deriveKey(passphrase, salt, { iterations }));
  const pkcs8 = await identity.exportPkcs8();
  try {
    return {
      format: "plexus-identity",
      v: 1,
      nodeId: identity.nodeId,
      publicKey: identity.publicKey,
      iterations,
      salt: toBase64Url(salt),
      data: await vault.encrypt(toBase64Url(pkcs8)),
    };
  } finally {
    pkcs8.fill(0);
  }
}

function isBackup(value: unknown): value is IdentityBackup {
  const backup = value as IdentityBackup | null;
  return (
    backup?.format === "plexus-identity" &&
    backup.v === 1 &&
    typeof backup.nodeId === "string" &&
    typeof backup.salt === "string" &&
    typeof backup.data === "string" &&
    typeof backup.iterations === "number"
  );
}

/** Restaure une identité. Lève `PlexusIdentityError` sur un format inconnu ou une mauvaise phrase. */
export async function importIdentityBackup(
  backup: unknown,
  passphrase: string,
  options: IdentityOptions = {},
): Promise<PlexusIdentity> {
  if (!isBackup(backup)) throw new PlexusIdentityError("Not a Plexus identity backup");
  const key = await deriveKey(passphrase, fromBase64Url(backup.salt), {
    iterations: backup.iterations,
  });
  let encoded: string;
  try {
    encoded = await AESVault.fromKey(key).decrypt(backup.data);
  } catch (cause) {
    throw new PlexusIdentityError("Wrong passphrase or corrupted backup", { cause });
  }
  const pkcs8 = fromBase64Url(encoded);
  try {
    const identity = await PlexusIdentity.fromPkcs8(pkcs8, options);
    if (identity.nodeId !== backup.nodeId) {
      throw new PlexusIdentityError("Backup key does not match its nodeId");
    }
    return identity;
  } finally {
    pkcs8.fill(0);
  }
}
