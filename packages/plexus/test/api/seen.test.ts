import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createCache } from "@efficimo/cache";
import type { ConnectOptions } from "../../src/api/connect.js";
import type { Mesh } from "../../src/api/Mesh.js";
import { SeenBook, type SeenOptions, type SeenRecord } from "../../src/api/seen.js";
import { type SeenStorage, SeenSync } from "../../src/api/seenStore.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { signProfile, type UserProfile } from "../../src/identity/user.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import type { NodeEntry, PeerState, UserEntry } from "../../src/types.js";
import { waitFor } from "../helpers.js";

// --- Le carnet seul, avec des entrées fabriquées (les signatures ne sont pas son affaire) ---

function profile(userId: string, name: string, issuedAt = 1): UserProfile {
  return { userId, metadata: { name }, issuedAt } as unknown as UserProfile;
}

/** État du maillage : chaque utilisateur avec un nœud, direct (`connected`) ou relayé. */
function mesh(users: Record<string, { name: string; state?: PeerState; issuedAt?: number }>) {
  const userEntries: Record<string, UserEntry> = {};
  const nodes: Record<string, NodeEntry> = {};
  for (const [userId, { name, state = "routed", issuedAt }] of Object.entries(users)) {
    const p = profile(userId, name, issuedAt);
    userEntries[userId] = {
      userId,
      metadata: p.metadata,
      profile: p,
      nodeIds: [`node-${userId}`],
    } as unknown as UserEntry;
    nodes[`node-${userId}`] = { nodeId: `node-${userId}`, userId, state } as NodeEntry;
  }
  return [userEntries, nodes] as const;
}

function book(options: SeenOptions | false = {}) {
  let now = 1_000;
  const seen = new SeenBook(
    () => "me",
    options,
    () => now,
  );
  return {
    seen,
    advance: (ms: number) => {
      now += ms;
    },
    names: () => seen.users.getValue().map((user) => user.profile.name),
    get: (userId: string) => seen.users.getValue().find((user) => user.userId === userId),
  };
}

describe("SeenBook", () => {
  it("garde un utilisateur parti, avec son nom et l'instant de son départ", () => {
    const b = book();
    b.seen.observe(...mesh({ ada: { name: "Ada" }, me: { name: "moi" } }));
    assert.deepEqual(b.get("ada"), {
      userId: "ada",
      profile: { name: "Ada" },
      online: true,
      lastSeen: 1_000,
    });
    assert.equal(b.get("me"), undefined, "son propre utilisateur n'y entre pas");

    b.advance(500);
    b.seen.observe(...mesh({}));
    assert.deepEqual(b.get("ada"), {
      userId: "ada",
      profile: { name: "Ada" },
      online: false,
      lastSeen: 1_500,
    });
  });

  it("en ligne d'abord, puis du plus récemment vu au plus ancien", () => {
    const b = book();
    b.seen.observe(...mesh({ ada: { name: "Ada" }, bob: { name: "Bob" }, cy: { name: "Cy" } }));
    b.advance(10);
    b.seen.observe(...mesh({ bob: { name: "Bob" }, cy: { name: "Cy" } }));
    b.advance(10);
    b.seen.observe(...mesh({ cy: { name: "Cy" } }));
    assert.deepEqual(b.names(), ["Cy", "Bob", "Ada"]);
  });

  it("ne remplace un profil que par un plus récent", () => {
    const b = book();
    b.seen.observe(...mesh({ ada: { name: "Ada", issuedAt: 2 } }));
    b.seen.observe(...mesh({ ada: { name: "ancien", issuedAt: 1 } }));
    assert.deepEqual(b.names(), ["Ada"]);
    b.seen.observe(...mesh({ ada: { name: "Ada L.", issuedAt: 3 } }));
    assert.deepEqual(b.names(), ["Ada L."]);
  });

  it("oublie un utilisateur pas revu depuis ttlMs, jamais un utilisateur en ligne", () => {
    const b = book({ ttlMs: 1_000 });
    b.seen.observe(...mesh({ ada: { name: "Ada" }, bob: { name: "Bob" } }));
    b.seen.observe(...mesh({ bob: { name: "Bob" } }));
    b.advance(999);
    b.seen.observe(...mesh({ bob: { name: "Bob" } }));
    assert.deepEqual(b.names(), ["Bob", "Ada"]);
    b.advance(1);
    b.seen.observe(...mesh({ bob: { name: "Bob" } }));
    assert.deepEqual(b.names(), ["Bob"]);
  });

  it("au-delà de maxUsers, évince d'abord les utilisateurs jamais vus en pair direct", () => {
    const b = book({ maxUsers: 2 });
    b.seen.observe(...mesh({ ami: { name: "Ami", state: "connected" } }));
    b.advance(10);
    b.seen.observe(...mesh({ relai: { name: "Relayé" } }));
    b.advance(10);
    // Un nouveau venu relayé : le relayé plus ancien part, l'ami (plus ancien encore) reste.
    b.seen.observe(...mesh({ neuf: { name: "Neuf" } }));
    assert.deepEqual(b.names(), ["Neuf", "Ami"]);
  });

  it("forget oublie un utilisateur, ou tout ; un utilisateur en ligne revient aussitôt", () => {
    const b = book();
    b.seen.observe(...mesh({ ada: { name: "Ada" }, bob: { name: "Bob" } }));
    b.seen.observe(...mesh({ bob: { name: "Bob" } }));
    b.seen.forget("ada");
    assert.deepEqual(b.names(), ["Bob"]);
    b.seen.forget();
    assert.deepEqual(b.names(), ["Bob"]);
    assert.equal(b.get("bob")?.online, true);
  });

  it("false : seulement les utilisateurs en ligne", () => {
    const b = book(false);
    b.seen.observe(...mesh({ ada: { name: "Ada" } }));
    assert.deepEqual(b.names(), ["Ada"]);
    b.seen.observe(...mesh({}));
    assert.deepEqual(b.names(), []);
  });

  it("n'émet pas quand seul le lastSeen d'un utilisateur en ligne avance", () => {
    const b = book();
    let emissions = 0;
    b.seen.users.subscribe(() => emissions++);
    const before = emissions;
    b.seen.observe(...mesh({ ada: { name: "Ada" } }));
    b.advance(100);
    b.seen.observe(...mesh({ ada: { name: "Ada" } }));
    assert.equal(emissions - before, 1);
  });
});

// --- Dans le maillage ---

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];
  return {
    async connect(
      name: string,
      options: Pick<ConnectOptions, "seen" | "limits"> & {
        node?: PlexusIdentity;
        identity?: ConnectOptions["identity"];
      } = {},
    ): Promise<Mesh> {
      const { node = await PlexusIdentity.generate(), identity, ...rest } = options;
      const mesh = await Plexus.connect(lobby, {
        profile: { name },
        identity: { store: "memory", ...identity, node },
        transport: new MemoryTransport(network, node.nodeId),
        timing: { connectTimeoutMs: 500, retryDelayMs: 100, routeAdvertIntervalMs: 100 },
        ...rest,
      });
      meshes.push(mesh);
      return mesh;
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close().catch(() => {})));
    },
  };
}

const seenOf = (mesh: Mesh, other: Mesh) =>
  mesh.seen.getValue().find((user) => user.userId === other.me.user.userId);

describe("mesh.seen", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("garde le nom d'un utilisateur parti, jusqu'à forget", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => seenOf(alice, bob)?.online === true, { label: "bob en ligne" });
    assert.equal(seenOf(alice, alice), undefined);

    await bob.close();
    await waitFor(() => seenOf(alice, bob)?.online === false, { label: "bob parti" });
    assert.equal(seenOf(alice, bob)?.profile.name, "bob");
    assert.equal(
      alice.users.getValue().some((user) => user.userId === bob.me.user.userId),
      false,
      "users ne garde que les utilisateurs joignables",
    );

    await alice.forget(bob.me.user.userId);
    assert.equal(seenOf(alice, bob), undefined);
  });

  it("seen: false ne garde personne après son départ", async () => {
    w = world();
    const alice = await w.connect("alice", { seen: false });
    const bob = await w.connect("bob");
    await waitFor(() => seenOf(alice, bob)?.online === true, { label: "bob en ligne" });
    await bob.close();
    await waitFor(() => seenOf(alice, bob) === undefined, { label: "bob oublié" });
  });
});

// --- Rangé d'une session à l'autre ---

/** Un stockage en mémoire qui compte ses écritures ; `load` attend `release` s'il est fourni. */
function memoryStorage(initial: unknown = undefined, gate?: Promise<void>) {
  let saved = initial;
  const storage: SeenStorage & { writes: number; saved: () => unknown } = {
    writes: 0,
    saved: () => saved,
    async load() {
      await gate;
      return saved;
    },
    async save(records) {
      storage.writes++;
      saved = structuredClone(records);
    },
    close() {},
  };
  return storage;
}

describe("Carnet rangé", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w?.teardown();
  });

  it("retrouve les utilisateurs partis après un redémarrage", async () => {
    w = world();
    const browser = { store: "auto" as const, namespace: `ns-${crypto.randomUUID()}` };
    const node = await PlexusIdentity.generate();
    const alice = await w.connect("alice", { node, identity: browser });
    const bob = await w.connect("bob");
    await waitFor(() => seenOf(alice, bob)?.online === true, { label: "bob en ligne" });
    await bob.close();
    await alice.close();

    const reopened = await w.connect("alice", { node, identity: browser });
    await waitFor(() => seenOf(reopened, bob) !== undefined, { label: "carnet relu" });
    assert.deepEqual(
      { name: seenOf(reopened, bob)?.profile.name, online: seenOf(reopened, bob)?.online },
      { name: "bob", online: false },
    );

    // Oublié, puis redémarré : il ne revient pas.
    await reopened.forget(bob.me.user.userId);
    await reopened.close();
    const again = await w.connect("alice", { node, identity: browser });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(seenOf(again, bob), undefined);
  });

  it("rend au nœud, après un redémarrage, la confiance acquise par un lien", async () => {
    w = world();
    const browser = { store: "auto" as const, namespace: `ns-${crypto.randomUUID()}` };
    const node = await PlexusIdentity.generate();
    const limits = { rate: { strangerMs: 100 } };
    type Port = { knownUsers?: Set<string>; plexus?: { knownUsers: Set<string> } };
    const known = (mesh: Mesh) => {
      const port = (mesh as unknown as { port: Port }).port;
      return port.knownUsers ?? port.plexus?.knownUsers ?? new Set<string>();
    };
    const alice = await w.connect("alice", { node, identity: browser, limits });
    const bob = await w.connect("bob");
    await waitFor(() => known(alice).has(bob.me.user.userId), {
      label: "confiance acquise, rendue au nœud",
    });
    await bob.close();
    await alice.close();

    const reopened = await w.connect("alice", { node, identity: browser, limits });
    await waitFor(() => known(reopened).has(bob.me.user.userId), {
      label: "confiance relue du carnet",
    });
    await reopened.forget(bob.me.user.userId);
    assert.equal(known(reopened).has(bob.me.user.userId), false, "oubliée avec l'utilisateur");
  });

  it("écarte au chargement une entrée modifiée", async () => {
    const ada = await PlexusIdentity.generate();
    const profile = await signProfile(ada, { name: "Ada" });
    const forged = { ...profile, metadata: { name: "Mallory" } };
    const namespace = `ns-${crypto.randomUUID()}`;
    const cache = createCache({ name: `${namespace}-seen`, namespace: "seen", locks: null });
    await cache.set("users", [
      { profile, lastSeen: Date.now(), direct: true },
      { profile: forged, lastSeen: Date.now(), direct: true },
      { profile: { userId: "x" }, lastSeen: 3 },
    ]);
    cache.close();

    w = world();
    const mesh = await w.connect("alice", { identity: { store: "auto", namespace } });
    await waitFor(() => mesh.seen.getValue().length > 0, { label: "carnet relu" });
    assert.deepEqual(
      mesh.seen.getValue().map((user) => user.profile.name),
      ["Ada"],
    );
  });

  it("n'écrit rien avant d'avoir relu le carnet", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ada = await PlexusIdentity.generate();
    const saved: SeenRecord[] = [
      { profile: await signProfile(ada, { name: "Ada" }), lastSeen: Date.now(), direct: true },
    ];
    const storage = memoryStorage(saved, gate);
    const b = new SeenBook(() => "me");
    const sync = new SeenSync(
      b,
      storage,
      () => true,
      () => {},
    );
    const loading = sync.load();
    b.observe(...mesh({ bob: { name: "Bob" } }));
    sync.changed(true);
    await sync.flush();
    assert.equal(storage.writes, 0, "l'écriture aurait remplacé Ada par Bob");

    release();
    await loading;
    await sync.flush();
    assert.deepEqual(
      (storage.saved() as SeenRecord[]).map((record) => record.profile.metadata.name).sort(),
      ["Ada", "Bob"],
    );
  });

  it("un onglet qui ne porte pas le nœud n'écrit pas, sauf pour oublier", async () => {
    const storage = memoryStorage([]);
    const b = new SeenBook(() => "me");
    const sync = new SeenSync(
      b,
      storage,
      () => false,
      () => {},
    );
    await sync.load();
    b.observe(...mesh({ bob: { name: "Bob" } }));
    sync.changed(true);
    await sync.flush();
    assert.equal(storage.writes, 0);

    b.forget("bob");
    await sync.forgotten();
    assert.equal(storage.writes, 1);
  });
});
