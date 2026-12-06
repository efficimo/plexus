import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as z from "zod/mini";
import { defineChannel } from "../../src/api/channel.js";
import { Mesh, NO_HANDLER } from "../../src/api/Mesh.js";
import type { MeshPort } from "../../src/api/port.js";
import { PlexusRemoteError, PlexusStateError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import { waitFor } from "../helpers.js";

/** Un `MeshPort` qui n'est pas un `Plexus` : ce que verra un onglet passant par un autre. */
function forward(plexus: Plexus): MeshPort {
  return {
    get nodeId() {
      return plexus.nodeId;
    },
    get userId() {
      return plexus.userId;
    },
    get user() {
      return plexus.user;
    },
    nodes: plexus.nodes,
    users: plexus.users,
    capacity: plexus.capacity,
    onMessageReceived: plexus.onMessageReceived,
    onRequest: plexus.onRequest,
    onResponse: plexus.onResponse,
    onRouteViolation: plexus.onRouteViolation,
    onMessageDropped: plexus.onMessageDropped,
    onError: plexus.onError,
    updateProfile: (profile) => plexus.updateProfile(profile),
    send: (options) => plexus.send(options),
    broadcast: (options) => plexus.broadcast(options),
    request: <T>(options: Parameters<Plexus["request"]>[0]) => plexus.request<T>(options),
    join: () => plexus.join(),
    leave: () => plexus.leave(),
  };
}

const TIMING = {
  connectTimeoutMs: 500,
  retryDelayMs: 100,
  requestTimeoutMs: 500,
  routeAdvertIntervalMs: 100,
  // Large : sous charge, une route peut mettre plus de 300 ms à apparaître.
  pendingTtlMs: 2_000,
};

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];
  return {
    meshes,
    async connect(name: string, user?: PlexusIdentity): Promise<Mesh> {
      const node = await PlexusIdentity.generate();
      const mesh = await Plexus.connect(lobby, {
        profile: { name },
        identity: { store: "memory", node, user },
        transport: new MemoryTransport(network, node.nodeId),
        timing: TIMING,
      });
      meshes.push(mesh);
      return mesh;
    },
    /** Nœud monté à la main, la façade ne le voyant que par un `MeshPort`. */
    async connectThroughPort(name: string): Promise<Mesh> {
      const node = await PlexusIdentity.generate();
      const user = await PlexusIdentity.generate({ exportable: true });
      const plexus = new Plexus({
        identity: node,
        user: await createPlexusUser(user, node, { name }),
        lobby,
        transport: new MemoryTransport(network, node.nodeId),
        ...TIMING,
      });
      const mesh = new Mesh(forward(plexus), { userIdentity: user });
      await plexus.join();
      meshes.push(mesh);
      return mesh;
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close()));
    },
  };
}

const peerOf = (mesh: Mesh, other: Mesh) =>
  mesh.peers.getValue().find((peer) => peer.nodeId === other.me.nodeId);

const connected = (mesh: Mesh, other: Mesh) =>
  peerOf(mesh, other)?.state.getValue() === "connected";

describe("Plexus.connect / Mesh", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("expose des poignées stables pour les pairs et les utilisateurs", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => connected(alice, bob) && connected(bob, alice), { label: "lien direct" });

    const peer = peerOf(alice, bob);
    assert.ok(peer);
    assert.equal(peer.user.userId, bob.me.user.userId);
    assert.equal(peer.user.profile.getValue().name, "bob");
    assert.equal(peer.distance.getValue(), 1);
    assert.equal(alice.storage.user, "memory");
    assert.equal(alice.storage.node, "provided");

    // Mon utilisateur d'abord, puis les autres.
    const users = alice.users.getValue();
    assert.equal(users[0], alice.me.user);
    assert.ok(users.some((user) => user.userId === bob.me.user.userId));

    // Même objet tant que le nœud est connu.
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(peerOf(alice, bob), peer);

    await bob.close();
    await waitFor(() => peer.state.getValue() === "gone", { label: "pair parti" });
    assert.equal(peerOf(alice, bob), undefined);
  });

  it("regroupe les nœuds d'un même utilisateur et lui écrit sur chacun", async () => {
    w = world();
    const user = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", user);
    const phone = await w.connect("bob", user);
    await waitFor(
      () =>
        alice.users
          .getValue()
          .find((u) => u.userId === user.nodeId)
          ?.nodes.getValue().length === 2 && laptop.me.user.nodes.getValue().length === 1,
      { label: "deux nœuds de bob, vus d'alice et l'un de l'autre" },
    );
    assert.equal(laptop.me.user.userId, phone.me.user.userId);
    assert.deepEqual(
      laptop.me.user.nodes.getValue().map((peer) => peer.nodeId),
      [phone.me.nodeId],
    );

    const received: string[] = [];
    laptop.subscribe((message) => received.push(`laptop:${message.body}`));
    phone.subscribe((message) => received.push(`phone:${message.body}`));
    const bob = alice.users.getValue().find((u) => u.userId === user.nodeId);
    assert.ok(bob);
    await alice.send(bob, "hello", "hi");
    await waitFor(() => received.length === 2, { label: "deux réceptions" });
    assert.deepEqual(received.sort(), ["laptop:hi", "phone:hi"]);
  });

  it("transmet messages et profil, avec l'émetteur résolu", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => connected(alice, bob) && connected(bob, alice), { label: "lien direct" });

    const fromBob: unknown[] = [];
    const peer = peerOf(alice, bob);
    assert.ok(peer);
    peer.subscribe((message) => fromBob.push(message.body));
    const all = new Promise<{ from: string; type: string }>((resolve) => {
      alice.subscribe((message) => resolve({ from: message.from.nodeId, type: message.type }));
    });
    await peerOf(bob, alice)?.send("ping", { n: 1 });
    assert.deepEqual(await all, { from: bob.me.nodeId, type: "ping" });
    await waitFor(() => fromBob.length === 1, { label: "message du pair" });

    assert.equal(await bob.broadcast("news", "hello"), 1);

    assert.equal(bob.me.user.holdsKey, true);
    await bob.me.user.setProfile({ name: "Robert" });
    assert.equal(bob.me.user.profile.getValue().name, "Robert");
    await waitFor(() => peer.user.profile.getValue().name === "Robert", {
      label: "profil propagé",
    });
  });

  it("route les requêtes vers les handlers, NO_HANDLER sinon", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => connected(alice, bob), { label: "lien direct" });

    const subscription = bob.handle<{ a: number; b: number }, number>("sum", ({ body }) => {
      return body.a + body.b;
    });
    assert.throws(() => bob.handle("sum", () => 0), PlexusStateError);
    bob.handle("boom", () => {
      throw new Error("kaput");
    });

    assert.equal(await alice.request(bob.me.nodeId, "sum", { a: 2, b: 3 }), 5);
    await assert.rejects(alice.request(bob.me.nodeId, "boom"), (error: unknown) => {
      assert.ok(error instanceof PlexusRemoteError);
      assert.deepEqual(error.payload, { error: "kaput" });
      return true;
    });
    subscription.unsubscribe();
    await assert.rejects(alice.request(bob.me.nodeId, "sum", { a: 1, b: 1 }), (error: unknown) => {
      assert.ok(error instanceof PlexusRemoteError);
      assert.deepEqual(error.payload, { error: NO_HANDLER, type: "sum" });
      return true;
    });
  });

  it("handle({ rate }) règle et annonce la limite du type, jusqu'au désabonnement", async () => {
    w = world();
    const bob = await w.connect("bob");
    const announced = () =>
      (
        bob.plexus as unknown as { limiter: { announcedTypes(): Record<string, unknown> } }
      ).limiter.announcedTypes();
    const subscription = bob.handle("upload", () => 1, { rate: { messages: 2, burst: 4 } });
    assert.deepEqual(announced(), { upload: { messages: 2, burst: 4 } });
    assert.throws(() => bob.handle("bad", () => 1, { rate: { messages: -1 } }), TypeError);
    // Refusé avant tout enregistrement : le type reste libre.
    bob.handle("bad", () => 1).unsubscribe();
    subscription.unsubscribe();
    assert.deepEqual(announced(), {});
  });

  it("valide les corps d'un canal et signale les invalides", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => connected(alice, bob) && connected(bob, alice), { label: "lien direct" });

    const Body = z.object({ text: z.string() });
    const Chat = defineChannel("chat", { message: Body, request: Body });
    const chat = alice.channel(Chat);
    const received: string[] = [];
    chat.subscribe(({ body }) => received.push(body.text));
    const errors: string[] = [];
    alice.diagnostics.errors.subscribe(({ context }) => errors.push(context));

    await bob.send(alice.me.nodeId, "chat", { text: 42 });
    await bob.send(alice.me.nodeId, "other", { text: "ignored" });
    await bob.channel(Chat).send(alice.me.nodeId, { text: "salut" });
    await waitFor(() => received.length === 1 && errors.length === 1, { label: "tri du canal" });
    assert.deepEqual(received, ["salut"]);
    assert.deepEqual(errors, ["channel chat"]);

    chat.handle(({ body }) => body.text.toUpperCase());
    assert.equal(await bob.request(alice.me.nodeId, "chat", { text: "ok" }), "OK");
    await assert.rejects(bob.request(alice.me.nodeId, "chat", { nope: 1 }), PlexusRemoteError);
  });

  it("refuse setProfile et exportBackup sans la clé utilisateur", async () => {
    w = world();
    const node = await PlexusIdentity.generate();
    const lobby = MemoryLobby.create();
    const network = new MemoryNetwork();
    const user = await PlexusIdentity.generate();
    const plexus = new Plexus({
      identity: node,
      user: await createPlexusUser(user, node, { name: "x" }),
      lobby,
      transport: new MemoryTransport(network, node.nodeId),
    });
    const mesh = new Mesh(plexus);
    assert.equal(mesh.me.user.holdsKey, false);
    await assert.rejects(mesh.me.user.setProfile({ name: "y" }), PlexusStateError);
    await assert.rejects(mesh.me.user.exportBackup("secret"), PlexusStateError);
    await mesh.close();
  });

  it("ne livre qu'une fois les copies d'un même dedupId venues de nœuds d'un même utilisateur", async () => {
    w = world();
    const user = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", user);
    const phone = await w.connect("bob", user);
    await waitFor(
      () => connected(laptop, alice) && connected(phone, alice) && connected(alice, phone),
      { label: "liens directs" },
    );

    const received: unknown[] = [];
    alice.subscribe(({ body }) => received.push(body));
    const duplicates: string[] = [];
    alice.diagnostics.dropped.subscribe(({ reason }) => duplicates.push(reason));

    await laptop.send(alice.me.nodeId, "event", "e1", { dedupId: "event-1" });
    await phone.send(alice.me.nodeId, "event", "e1", { dedupId: "event-1" });
    await phone.send(alice.me.nodeId, "event", "e2", { dedupId: "event-2" });
    await laptop.send(alice.me.nodeId, "event", "e3");
    await laptop.send(alice.me.nodeId, "event", "e3");
    await waitFor(() => received.length === 4 && duplicates.length === 1, {
      label: "livraisons",
    });
    // Deux nœuds, deux liens : aucun ordre garanti entre eux.
    assert.deepEqual(received.sort(), ["e1", "e2", "e3", "e3"]);
    assert.deepEqual(duplicates, ["duplicate"]);
  });

  it("une requête copiée reçoit la réponse de la première, handler appelé une fois", async () => {
    w = world();
    const user = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", user);
    const phone = await w.connect("bob", user);
    await waitFor(() => connected(laptop, alice) && connected(phone, alice), {
      label: "liens directs",
    });

    let calls = 0;
    alice.handle("charge", async ({ body }) => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { charged: body, receipt: calls };
    });
    const options = { dedupId: "payment-42" };
    const [first, second] = await Promise.all([
      laptop.request(alice.me.nodeId, "charge", 10, options),
      phone.request(alice.me.nodeId, "charge", 10, options),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(first, { charged: 10, receipt: 1 });
    assert.deepEqual(second, first);
    // Copie arrivée après la réponse : rejouée aussitôt.
    assert.deepEqual(await phone.request(alice.me.nodeId, "charge", 10, options), first);
    assert.equal(calls, 1);
  });

  it("user.request : la première réponse de ses nœuds gagne", async () => {
    w = world();
    const user = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", user);
    const phone = await w.connect("bob", user);
    const bob = () => alice.users.getValue().find((u) => u.userId === user.nodeId);
    await waitFor(() => bob()?.nodes.getValue().length === 2, { label: "deux nœuds de bob" });

    laptop.handle("whoami", async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return "laptop";
    });
    phone.handle("whoami", () => "phone");
    const target = bob();
    assert.ok(target);
    assert.equal(await alice.request(target, "whoami"), "phone");

    await assert.rejects(alice.request(target, "nobody"), AggregateError);
  });

  it("fonctionne sur un nœud vu seulement par son MeshPort", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connectThroughPort("bob");
    await waitFor(() => connected(alice, bob) && connected(bob, alice), { label: "lien direct" });

    assert.throws(() => bob.plexus, PlexusStateError);
    assert.equal(alice.plexus, alice.port);

    bob.handle<number, number>("double", ({ body }) => body * 2);
    assert.equal(await alice.request(bob.me.nodeId, "double", 21), 42);
    const received = new Promise<unknown>((resolve) => {
      alice.subscribe((message) => resolve(message.body));
    });
    await bob.send(alice.me.nodeId, "hello", "alice");
    assert.equal(await received, "alice");

    await bob.me.user.setProfile({ name: "Robert" });
    await waitFor(() => peerOf(alice, bob)?.user.profile.getValue().name === "Robert", {
      label: "profil propagé",
    });
  });
});
