import { PlexusIdentityError } from "../../errors.js";
import { type BackupOptions, exportIdentityBackup, importIdentityBackup } from "../backup.js";
import type { PlexusIdentity } from "../PlexusIdentity.js";
import type { IdentityStore } from "./IdentityStore.js";

/** Stockage clé-valeur minimal : `localStorage`, `sessionStorage`, ou équivalent. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface EncryptedIdentityStoreOptions extends BackupOptions {
  passphrase: string;
  /** Défaut : `globalThis.localStorage`. */
  storage?: KeyValueStorage;
  /** Clé de rangement (défaut : `plexus:identity`). */
  key?: string;
}

/**
 * Conserve l'identité chiffrée par phrase de passe dans un stockage clé-valeur. Fonctionne partout
 * où IndexedDB ne peut pas conserver de `CryptoKey`. Les clés sont réimportées non extractibles au
 * chargement ; l'identité doit être exportable pour être enregistrée.
 */
export class EncryptedIdentityStore implements IdentityStore {
  private readonly storage: KeyValueStorage;
  private readonly key: string;

  constructor(private readonly options: EncryptedIdentityStoreOptions) {
    if (!options.passphrase) throw new PlexusIdentityError("A passphrase is required");
    const storage = options.storage ?? globalThis.localStorage;
    if (!storage) throw new Error("No key-value storage available");
    this.storage = storage;
    this.key = options.key ?? "plexus:identity";
  }

  async load(): Promise<PlexusIdentity | null> {
    const raw = this.storage.getItem(this.key);
    if (raw === null) return null;
    let backup: unknown;
    try {
      backup = JSON.parse(raw);
    } catch (cause) {
      throw new PlexusIdentityError("Stored identity is corrupted", { cause });
    }
    return importIdentityBackup(backup, this.options.passphrase, { exportable: true });
  }

  async save(identity: PlexusIdentity): Promise<void> {
    const backup = await exportIdentityBackup(identity, this.options.passphrase, this.options);
    this.storage.setItem(this.key, JSON.stringify(backup));
  }

  async clear(): Promise<void> {
    this.storage.removeItem(this.key);
  }
}
