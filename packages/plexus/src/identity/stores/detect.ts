import { EncryptedIdentityStore, type KeyValueStorage } from "./EncryptedIdentityStore.js";
import type { IdentityStore } from "./IdentityStore.js";
import { IndexedDbIdentityStore, openIdentityDb, withStore } from "./IndexedDbIdentityStore.js";
import { MemoryIdentityStore } from "./MemoryIdentityStore.js";

export type IdentityStoreMode = "indexeddb" | "encrypted" | "memory";

export interface DetectIdentityStoreOptions {
  dbName?: string;
  /** Active le repli chiffré si IndexedDB ne peut pas conserver de `CryptoKey`. */
  passphrase?: string;
  indexedDB?: IDBFactory | null;
  storage?: KeyValueStorage | null;
}

export interface DetectedIdentityStore {
  store: IdentityStore;
  mode: IdentityStoreMode;
  /** Pourquoi IndexedDB a été écarté, le cas échéant. */
  reason?: string;
}

/** Vérifie réellement qu'IndexedDB accepte et restitue une `CryptoKey` non extractible. */
async function canStoreCryptoKeys(factory: IDBFactory, dbName: string): Promise<void> {
  const db = await openIdentityDb(factory, dbName);
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
    ]);
    await withStore(db, "readwrite", (store) => store.put(key, "probe"));
    const restored = await withStore<unknown>(db, "readonly", (store) => store.get("probe"));
    await withStore(db, "readwrite", (store) => store.delete("probe"));
    const algorithm = (restored as CryptoKey | undefined)?.algorithm as { name?: string };
    if (algorithm?.name !== "AES-GCM") throw new Error("CryptoKey did not survive a round-trip");
  } finally {
    db.close();
  }
}

/**
 * Choisit le meilleur stockage disponible : IndexedDB (clés non extractibles), sinon stockage chiffré
 * par phrase de passe, sinon mémoire (identité perdue à la fermeture). Ne dépend d'aucune API propre
 * à Chromium.
 */
export async function detectIdentityStore(
  options: DetectIdentityStoreOptions = {},
): Promise<DetectedIdentityStore> {
  const dbName = options.dbName ?? "plexus-identity";
  const factory = options.indexedDB === undefined ? globalThis.indexedDB : options.indexedDB;
  let reason: string | undefined;
  if (factory) {
    try {
      await canStoreCryptoKeys(factory, dbName);
      return {
        store: new IndexedDbIdentityStore({ dbName, indexedDB: factory }),
        mode: "indexeddb",
      };
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  } else {
    reason = "IndexedDB is not available";
  }

  const storage = options.storage === undefined ? globalThis.localStorage : options.storage;
  if (options.passphrase && storage) {
    return {
      store: new EncryptedIdentityStore({
        passphrase: options.passphrase,
        storage,
        key: `${dbName}:encrypted`,
      }),
      mode: "encrypted",
      reason,
    };
  }
  return { store: new MemoryIdentityStore(), mode: "memory", reason };
}
