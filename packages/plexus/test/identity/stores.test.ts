import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentityError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { detectIdentityStore } from "../../src/identity/stores/detect.js";
import {
  EncryptedIdentityStore,
  type KeyValueStorage,
} from "../../src/identity/stores/EncryptedIdentityStore.js";
import {
  type IdentityStore,
  loadOrCreateIdentity,
} from "../../src/identity/stores/IdentityStore.js";
import { IndexedDbIdentityStore } from "../../src/identity/stores/IndexedDbIdentityStore.js";
import { MemoryTabs } from "../../src/tabs/environment.js";

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

describe("IndexedDbIdentityStore", () => {
  it("conserve les clés non extractibles et restitue le même nodeId", async () => {
    const store = new IndexedDbIdentityStore({ dbName: `t-${crypto.randomUUID()}` });
    assert.equal(await store.load(), null);
    const identity = await loadOrCreateIdentity(store);
    const reloaded = await new IndexedDbIdentityStore({
      dbName: (store as unknown as { dbName: string }).dbName,
    }).load();
    assert.equal(reloaded?.nodeId, identity.nodeId);
    assert.equal(reloaded?.toKeys().signingKey.extractable, false);
    await store.clear();
    assert.equal(await store.load(), null);
  });

  it("une identité exportable le reste après rechargement", async () => {
    const store = new IndexedDbIdentityStore({ dbName: `t-${crypto.randomUUID()}` });
    await store.save(await PlexusIdentity.generate({ exportable: true }));
    assert.equal((await store.load())?.exportable, true);
  });
});

describe("loadOrCreateIdentity", () => {
  /** Un stockage partagé et lent : deux onglets peuvent le lire vide en même temps. */
  function sharedStore(): IdentityStore {
    let saved: PlexusIdentity | null = null;
    const pause = () => new Promise((resolve) => setTimeout(resolve, 10));
    return {
      async load() {
        await pause();
        return saved;
      },
      async save(identity) {
        await pause();
        saved = identity;
      },
      async clear() {
        saved = null;
      },
    };
  }

  it("sans verrou, deux onglets ouverts ensemble créent chacun leur clé", async () => {
    const store = sharedStore();
    const [a, b] = await Promise.all([loadOrCreateIdentity(store), loadOrCreateIdentity(store)]);
    assert.notEqual(a.nodeId, b.nodeId);
  });

  it("avec le verrou, une seule clé est créée et les deux onglets la partagent", async () => {
    const store = sharedStore();
    const tabs = new MemoryTabs();
    const lock = (create: () => Promise<PlexusIdentity>) =>
      tabs.lock("plexus-user-create", {}, create) as Promise<PlexusIdentity>;
    const [a, b] = await Promise.all([
      loadOrCreateIdentity(store, { lock }),
      loadOrCreateIdentity(store, { lock }),
    ]);
    assert.equal(a.nodeId, b.nodeId);
    assert.equal((await store.load())?.nodeId, a.nodeId);
  });
});

describe("EncryptedIdentityStore", () => {
  it("aller-retour avec la bonne phrase, rien en clair, clés rechargées non extractibles", async () => {
    const storage = memoryStorage();
    const store = new EncryptedIdentityStore({ passphrase: "s3cret", storage, iterations: 1_000 });
    const identity = await loadOrCreateIdentity(store, { exportable: true });
    const raw = storage.data.get("plexus:identity") ?? "";
    assert.ok(raw.includes(identity.nodeId));
    assert.ok(!raw.includes("PRIVATE") && !raw.includes('"d"'));

    const reloaded = await store.load();
    assert.equal(reloaded?.nodeId, identity.nodeId);
    assert.equal(reloaded?.toKeys().signingKey.extractable, false);
  });

  it("rejette une mauvaise phrase de passe", async () => {
    const storage = memoryStorage();
    await new EncryptedIdentityStore({ passphrase: "a", storage, iterations: 1_000 }).save(
      await PlexusIdentity.generate({ exportable: true }),
    );
    await assert.rejects(
      new EncryptedIdentityStore({ passphrase: "b", storage, iterations: 1_000 }).load(),
      PlexusIdentityError,
    );
  });
});

describe("detectIdentityStore", () => {
  it("IndexedDB disponible → indexeddb", async () => {
    const detected = await detectIdentityStore({ dbName: `t-${crypto.randomUUID()}` });
    assert.equal(detected.mode, "indexeddb");
  });

  it("IndexedDB absent + phrase de passe → encrypted", async () => {
    const detected = await detectIdentityStore({
      indexedDB: null,
      passphrase: "p",
      storage: memoryStorage(),
    });
    assert.equal(detected.mode, "encrypted");
    assert.match(detected.reason ?? "", /not available/);
  });

  it("IndexedDB inutilisable et pas de phrase → memory", async () => {
    const broken = {
      open() {
        throw new Error("blocked");
      },
    } as unknown as IDBFactory;
    const detected = await detectIdentityStore({ indexedDB: broken, storage: memoryStorage() });
    assert.equal(detected.mode, "memory");
    assert.equal(detected.reason, "blocked");
  });
});
