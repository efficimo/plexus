import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as z from "zod/mini";
import { defineChannel } from "../../src/api/channel.js";
import { INVALID, type Mesh, NO_HANDLER } from "../../src/api/Mesh.js";
import { PlexusValidationError } from "../../src/api/schema.js";
import { type PlexusRemoteError, PlexusStateError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import { waitFor } from "../helpers.js";

const Note = defineChannel("note", {
  message: z.object({ text: z.string() }),
  request: z.object({ q: z.string() }),
  response: z.string(),
});

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];
  return {
    async connect(name: string, user?: PlexusIdentity): Promise<Mesh> {
      const node = await PlexusIdentity.generate();
      const mesh = await Plexus.connect(lobby, {
        profile: { name },
        identity: { store: "memory", node, user },
        transport: new MemoryTransport(network, node.nodeId),
        timing: { connectTimeoutMs: 500, retryDelayMs: 100, requestTimeoutMs: 1_000 },
      });
      meshes.push(mesh);
      return mesh;
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close().catch(() => {})));
    },
  };
}

const peerOf = (mesh: Mesh, other: Mesh) =>
  mesh.peers.getValue().find((peer) => peer.nodeId === other.me.nodeId);
const userOf = (mesh: Mesh, userId: string) =>
  mesh.users.getValue().find((user) => user.userId === userId);

describe("Portées d'un pair", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("peer.subscribe : seulement ce pair, sans from ; finally à son départ", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    const carol = await w.connect("carol");
    await waitFor(() => peerOf(alice, bob) !== undefined && peerOf(alice, carol) !== undefined, {
      label: "bob et carol vus d'alice",
    });
    const received: object[] = [];
    let ended = false;
    peerOf(alice, bob)
      ?.subscribe((message) => received.push(message))
      .finally(() => {
        ended = true;
      });
    await waitFor(() => peerOf(bob, alice) !== undefined && peerOf(carol, alice) !== undefined, {
      label: "alice vue de bob et carol",
    });
    await carol.send(alice.me.nodeId, "hello", "de carol");
    await bob.send(alice.me.nodeId, "hello", "de bob");
    await waitFor(() => received.length === 1, { label: "message de bob" });
    const [message] = received as { type: string; body: unknown }[];
    assert.deepEqual(Object.keys(message).sort(), ["body", "route", "type"]);
    assert.deepEqual([message.type, message.body], ["hello", "de bob"]);

    await bob.close();
    await waitFor(() => ended, { label: "finally au départ de bob" });
  });

  it("peer.channel : le type et le nœud fixés, la réponse validée", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => peerOf(alice, bob) !== undefined && peerOf(bob, alice) !== undefined, {
      label: "lien",
    });
    const withBob = peerOf(alice, bob)?.channel(Note);
    assert.ok(withBob);
    const received: object[] = [];
    withBob.subscribe((message) => received.push(message));
    await bob.channel(Note).send(alice.me.nodeId, { text: "salut" });
    await bob.send(alice.me.nodeId, "autre", { text: "ignoré" });
    await waitFor(() => received.length === 1, { label: "note de bob" });
    assert.deepEqual(Object.keys(received[0] ?? {}).sort(), ["body", "route"]);
    assert.deepEqual((received[0] as { body: unknown }).body, { text: "salut" });

    bob.channel(Note).handle(({ body }) => body.q.toUpperCase());
    assert.equal(await withBob.request({ q: "ok" }), "OK");

    const withAlice = peerOf(bob, alice)?.channel(Note);
    alice.handle("note", () => 42);
    await assert.rejects(withAlice?.request({ q: "x" }) ?? Promise.reject(), PlexusValidationError);
  });
});

describe("Portées d'un utilisateur", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("user.subscribe et user.channel : chacun de ses nœuds, y compris ceux qui le rejoignent", async () => {
    w = world();
    const bobKey = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", bobKey);
    await waitFor(() => userOf(alice, bobKey.nodeId)?.nodes.getValue().length === 1, {
      label: "le portable de bob",
    });
    const bob = userOf(alice, bobKey.nodeId);
    assert.ok(bob);
    const from: string[] = [];
    const notes: string[] = [];
    bob.subscribe(({ from: node, type }) => from.push(`${type}:${node.nodeId}`));
    bob
      .channel(Note)
      .subscribe(({ from: node, body }) => notes.push(`${body.text}:${node.nodeId}`));

    const phone = await w.connect("bob", bobKey);
    await waitFor(() => bob.nodes.getValue().length === 2, { label: "le téléphone rejoint bob" });
    await waitFor(
      () =>
        peerOf(laptop, alice) !== undefined &&
        peerOf(phone, alice) !== undefined &&
        alice.me.user.userId !== bob.userId,
      { label: "alice vue des deux" },
    );
    await laptop.channel(Note).send(alice.me.nodeId, { text: "a" });
    await phone.channel(Note).send(alice.me.nodeId, { text: "b" });
    await waitFor(() => notes.length === 2 && from.length === 2, { label: "deux notes" });
    assert.deepEqual(notes.sort(), [`a:${laptop.me.nodeId}`, `b:${phone.me.nodeId}`].sort());

    // Écrire à l'utilisateur : chacun de ses nœuds reçoit.
    const got: string[] = [];
    laptop.channel(Note).subscribe(() => got.push("laptop"));
    phone.channel(Note).subscribe(() => got.push("phone"));
    await bob.channel(Note).send({ text: "à tous tes appareils" });
    await waitFor(() => got.length === 2, { label: "deux appareils" });
    assert.deepEqual(got.sort(), ["laptop", "phone"]);

    laptop.channel(Note).handle(() => "laptop");
    phone.channel(Note).handle(() => "phone");
    assert.ok(["laptop", "phone"].includes(await bob.channel(Note).request({ q: "?" })));
  });
});

describe("Handlers par pair", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("nœud > utilisateur > tous > NO_HANDLER ; un seul par type et par portée", async () => {
    w = world();
    const bobKey = await PlexusIdentity.generate({ exportable: true });
    const alice = await w.connect("alice");
    const laptop = await w.connect("bob", bobKey);
    const phone = await w.connect("bob", bobKey);
    const carol = await w.connect("carol");
    await waitFor(
      () =>
        [laptop, phone, carol].every((m) => peerOf(alice, m) && peerOf(m, alice)) &&
        userOf(alice, bobKey.nodeId)?.nodes.getValue().length === 2,
      { label: "tous reliés à alice" },
    );
    const target = alice.me.nodeId;
    const ask = (mesh: Mesh) =>
      mesh.request(target, "who").catch((error: PlexusRemoteError) => error.payload);

    const seen: object[] = [];
    alice.handle("who", () => "tous");
    const bob = userOf(alice, bobKey.nodeId);
    bob?.handle("who", (request) => {
      seen.push(request);
      return "bob";
    });
    const forLaptop = peerOf(alice, laptop)?.handle("who", (request) => {
      seen.push(request);
      return "portable";
    });

    assert.equal(await ask(laptop), "portable");
    assert.equal(await ask(phone), "bob");
    assert.equal(await ask(carol), "tous");
    // La forme de la portée : sans `from` pour un nœud, avec pour un utilisateur.
    assert.deepEqual(Object.keys(seen[0] ?? {}).sort(), ["body", "route", "type"]);
    assert.deepEqual(Object.keys(seen[1] ?? {}).sort(), ["body", "from", "route", "type"]);

    assert.throws(() => peerOf(alice, laptop)?.handle("who", () => 0), PlexusStateError);
    assert.throws(() => bob?.handle("who", () => 0), PlexusStateError);

    forLaptop?.unsubscribe();
    assert.equal(await ask(laptop), "bob");
    assert.deepEqual(await ask(carol), "tous");
    assert.deepEqual(
      await carol.request(target, "autre").catch((e: PlexusRemoteError) => e.payload),
      {
        error: NO_HANDLER,
        type: "autre",
      },
    );
  });

  it("peer.channel(C).handle et user.channel(C).handle : contrôles et forme de la portée", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    const carol = await w.connect("carol");
    await waitFor(() => [bob, carol].every((m) => peerOf(alice, m) && peerOf(m, alice)), {
      label: "liens",
    });
    const errors: object[] = [];
    alice.channel(Note).handle(({ body }) => `tous : ${body.q}`);
    peerOf(alice, bob)
      ?.channel(Note)
      .handle(({ body }) => `bob : ${body.q}`)
      .catch((error) => error.kind !== "dropped" && errors.push(error.message));
    userOf(alice, carol.me.user.userId)
      ?.channel(Note)
      .handle(({ from, body }) => `${from.nodeId === carol.me.nodeId ? "carol" : "?"} : ${body.q}`);

    assert.equal(await bob.channel(Note).request(alice.me.nodeId, { q: "a" }), "bob : a");
    assert.equal(await carol.channel(Note).request(alice.me.nodeId, { q: "b" }), "carol : b");

    // Un corps refusé : INVALID, et le message à la forme du canal avec un pair dans `catch`.
    const failure = await bob.request(alice.me.nodeId, "note", { q: 1 }).catch((e) => e);
    assert.deepEqual((failure as PlexusRemoteError).payload, { error: INVALID, type: "note" });
    await waitFor(() => errors.length === 1, { label: "invalid" });
    assert.deepEqual(Object.keys(errors[0] ?? {}).sort(), ["body", "route"]);
  });

  it("mesh.channel(C).handle : les erreurs portent le message du canal, sans type", async () => {
    w = world();
    const alice = await w.connect("alice");
    const bob = await w.connect("bob");
    await waitFor(() => peerOf(alice, bob) !== undefined && peerOf(bob, alice) !== undefined, {
      label: "lien",
    });
    const errors: object[] = [];
    alice
      .channel(Note)
      .handle(() => "ok")
      .catch((error) => error.kind !== "dropped" && errors.push(error.message));
    await bob.request(alice.me.nodeId, "note", { q: 1 }).catch(() => undefined);
    await waitFor(() => errors.length === 1, { label: "invalid" });
    assert.deepEqual(Object.keys(errors[0] ?? {}).sort(), ["body", "from", "route"]);
  });
});
