import { type IdentityKeys, PlexusIdentity } from "../PlexusIdentity.js";
import type { IdentityStore } from "./IdentityStore.js";

export interface IndexedDbIdentityStoreOptions {
  /** Nom de la base (défaut : `plexus-identity`). Une base par identité. */
  dbName?: string;
  /** Fabrique IndexedDB à utiliser (défaut : `globalThis.indexedDB`). */
  indexedDB?: IDBFactory;
}

const STORE = "keys";
const RECORD = "identity";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function openIdentityDb(factory: IDBFactory, dbName: string): Promise<IDBDatabase> {
  const open = factory.open(dbName, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  return request(open);
}

export async function withStore<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const tx = db.transaction(STORE, mode);
  const result = request(run(tx.objectStore(STORE)));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
}

/**
 * Conserve les `CryptoKey` elles-mêmes dans IndexedDB : les clés non extractibles y restent
 * inutilisables hors de ce navigateur. Effacé par « Effacer les données du site » : prévoir une
 * sauvegarde (`exportIdentityBackup`) pour une identité exportable.
 */
export class IndexedDbIdentityStore implements IdentityStore {
  private readonly factory: IDBFactory;
  private readonly dbName: string;
  private db?: Promise<IDBDatabase>;

  constructor(options: IndexedDbIdentityStoreOptions = {}) {
    const factory = options.indexedDB ?? globalThis.indexedDB;
    if (!factory) throw new Error("IndexedDB is not available");
    this.factory = factory;
    this.dbName = options.dbName ?? "plexus-identity";
  }

  async load(): Promise<PlexusIdentity | null> {
    const keys = await withStore<IdentityKeys | undefined>(await this.open(), "readonly", (store) =>
      store.get(RECORD),
    );
    return keys ? PlexusIdentity.fromKeys(keys) : null;
  }

  async save(identity: PlexusIdentity): Promise<void> {
    await withStore(await this.open(), "readwrite", (store) =>
      store.put(identity.toKeys(), RECORD),
    );
    // Demande au navigateur de ne pas évincer ce stockage (ex. Safari après 7 jours sans visite).
    await globalThis.navigator?.storage?.persist?.().catch(() => false);
  }

  async clear(): Promise<void> {
    await withStore(await this.open(), "readwrite", (store) => store.delete(RECORD));
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= openIdentityDb(this.factory, this.dbName);
    return this.db;
  }
}
