import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ConnectOptions } from "../../src/api/connect.js";
import type { Mesh } from "../../src/api/Mesh.js";
import { SeenBook, type SeenOptions } from "../../src/api/seen.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { UserProfile } from "../../src/identity/user.js";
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
    async connect(name: string, options: Pick<ConnectOptions, "seen"> = {}): Promise<Mesh> {
      const node = await PlexusIdentity.generate();
      const mesh = await Plexus.connect(lobby, {
        profile: { name },
        identity: { store: "memory", node },
        transport: new MemoryTransport(network, node.nodeId),
        timing: { connectTimeoutMs: 500, retryDelayMs: 100, routeAdvertIntervalMs: 100 },
        ...options,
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
