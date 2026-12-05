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
import { loadOrCreateIdentity } from "../../src/identity/stores/IdentityStore.js";
import { IndexedDbIdentityStore } from "../../src/identity/stores/IndexedDbIdentityStore.js";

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
