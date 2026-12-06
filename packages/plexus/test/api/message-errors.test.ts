import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as z from "zod/mini";
import { defineChannel } from "../../src/api/channel.js";
import type { Peer } from "../../src/api/handles.js";
import type { Mesh } from "../../src/api/Mesh.js";
import type { MessageError } from "../../src/api/stream.js";
import type { MessageRoute } from "../../src/types.js";

/** Une erreur de n'importe quelle portée : `from` n'existe pas quand le pair est fixé. */
type AnyError = MessageError<{ from?: Peer; route: MessageRoute; body: unknown }>;

import { PlexusRemoteError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import { waitFor } from "../helpers.js";

const TIMING = {
  connectTimeoutMs: 500,
  retryDelayMs: 100,
  requestTimeoutMs: 1_000,
  routeAdvertIntervalMs: 100,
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
  async function connect(name: string, node?: PlexusIdentity, neighbours?: string[]) {
    const identity = node ?? (await PlexusIdentity.generate());
    const mesh = await Plexus.connect(lobby, {
      profile: { name },
      identity: { store: "memory", node: identity },
      transport: new MemoryTransport(network, identity.nodeId),
      accept: neighbours && ((peer) => neighbours.includes(peer.nodeId)),
      timing: TIMING,
    });
    meshes.push(mesh);
    return mesh;
  }
  return {
    connect,
    /** Deux nœuds reliés directement. */
    async pair() {
      const alice = await connect("alice");
      const bob = await connect("bob");
      await waitFor(() => linked(alice, bob) && linked(bob, alice), { label: "lien direct" });
      return { alice, bob };
    },
    /** a — b — c : c n'est joignable depuis a qu'en passant par b. */
    async chain() {
      const [ia, ib, ic] = await Promise.all([0, 1, 2].map(() => PlexusIdentity.generate()));
      const a = await connect("a", ia, [ib.nodeId]);
      const b = await connect("b", ib, [ia.nodeId, ic.nodeId]);
      const c = await connect("c", ic, [ib.nodeId]);
      await waitFor(() => distance(a, c) === 2 && distance(c, a) === 2, { label: "route a — c" });
      return { a, b, c };
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close()));
    },
  };
}

const peerOf = (mesh: Mesh, other: Mesh) =>
  mesh.peers.getValue().find((peer) => peer.nodeId === other.me.nodeId);
const linked = (mesh: Mesh, other: Mesh) => peerOf(mesh, other)?.state.getValue() === "connected";
const distance = (mesh: Mesh, other: Mesh) => peerOf(mesh, other)?.distance.getValue();

const Body = z.object({ text: z.string() });
const Chat = defineChannel("chat", { message: Body, request: Body });

describe("Erreurs de message : subscribe(…).catch(…).finally(…)", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("invalid : un corps refusé par le schéma arrive dans catch, le flux continue", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const received: string[] = [];
    const errors: AnyError[] = [];
    const diagnostics: string[] = [];
    alice.diagnostics.errors.subscribe(({ context }) => diagnostics.push(context));
    alice
      .channel(Chat)
      .subscribe(({ body }) => received.push(body.text))
      .catch((error) => errors.push(error));

    await bob.send(alice.me.nodeId, "chat", { text: 42 });
    await bob.send(alice.me.nodeId, "chat", { text: "salut" });
    await waitFor(() => received.length === 1 && errors.length === 1, { label: "tri" });

    assert.deepEqual(received, ["salut"]);
    const [error] = errors;
    assert.equal(error.kind, "invalid");
    if (error.kind !== "invalid") return;
    assert.equal(error.message.from?.nodeId, bob.me.nodeId);
    assert.deepEqual(error.message.body, { text: 42 });
    assert.ok(error.issues.length > 0);
    // La supervision ne perd rien.
    assert.deepEqual(diagnostics, ["channel chat"]);
  });

  it("forme Observable : subscribe({ next, error, complete })", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const seen: string[] = [];
    const subscription = alice.channel(Chat).subscribe({
      next: ({ body }) => seen.push(`next ${body.text}`),
      error: (error) => seen.push(`error ${error.kind}`),
      complete: () => seen.push("complete"),
    });
    await bob.send(alice.me.nodeId, "chat", { nope: true });
    await bob.send(alice.me.nodeId, "chat", { text: "ok" });
    await waitFor(() => seen.length === 2, { label: "deux événements" });
    subscription.unsubscribe();
    subscription.unsubscribe();
    assert.deepEqual(seen, ["error invalid", "next ok", "complete"]);
  });

  it("handler : une exception fait échouer la requête et arrive dans catch", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const errors: AnyError[] = [];
    alice
      .handle<{ n: number }>("boom", () => {
        throw new Error("raté");
      })
      .catch((error) => errors.push(error));
    alice
      .channel(Chat)
      .handle(({ body }) => body.text.toUpperCase())
      .catch((error) => errors.push(error));

    await assert.rejects(bob.request(alice.me.nodeId, "boom", { n: 1 }), PlexusRemoteError);
    await assert.rejects(bob.request(alice.me.nodeId, "chat", { text: 1 }), PlexusRemoteError);
    assert.equal(await bob.request(alice.me.nodeId, "chat", { text: "ok" }), "OK");

    assert.deepEqual(
      errors.map((error) => error.kind),
      ["handler", "invalid"],
    );
    const [failed] = errors;
    if (failed.kind !== "handler") return;
    assert.equal((failed.error as Error).message, "raté");
    assert.deepEqual(failed.message.body, { n: 1 });
    assert.equal(failed.message.from?.nodeId, bob.me.nodeId);
  });

  it("crossed : livré quand même, et signalé au maillage, au pair et au canal", async () => {
    w = world();
    const { a, b, c } = await w.chain();
    const delivered: string[] = [];
    const crossed: string[] = [];
    const note = (where: string) => (error: AnyError) => {
      if (error.kind === "crossed") crossed.push(`${where} ${error.crossed.join(",")}`);
    };
    c.subscribe(({ type }) => delivered.push(type)).catch(note("mesh"));
    c.channel(defineChannel<unknown>("wary"))
      .subscribe(() => undefined)
      .catch(note("channel"));
    await waitFor(() => peerOf(c, a) !== undefined, { label: "pair a connu de c" });
    peerOf(c, a)
      ?.subscribe(() => undefined)
      .catch(note("peer"));

    await a.send(c.me.nodeId, "wary", "x", { avoid: [b.me.nodeId] });
    await waitFor(() => crossed.length === 3, { label: "trois signalements" });
    assert.deepEqual(delivered, ["wary"]);
    assert.deepEqual(crossed.sort(), [
      `channel ${b.me.nodeId}`,
      `mesh ${b.me.nodeId}`,
      `peer ${b.me.nodeId}`,
    ]);
  });

  it("dropped : un message abandonné à l'arrivée, sans émetteur vérifié", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const mesh: AnyError[] = [];
    const channel: AnyError[] = [];
    const other: AnyError[] = [];
    alice.subscribe(() => undefined).catch((error) => mesh.push(error));
    alice
      .channel(defineChannel<unknown>("note"))
      .subscribe(() => undefined)
      .catch((e) => channel.push(e));
    alice
      .channel(defineChannel<unknown>("autre"))
      .subscribe(() => undefined)
      .catch((e) => other.push(e));

    // Deuxième copie d'un même envoi logique : abandonnée comme doublon.
    await bob.send(alice.me.nodeId, "note", 1, { dedupId: "n-1" });
    await bob.send(alice.me.nodeId, "note", 1, { dedupId: "n-1" });
    await waitFor(() => mesh.length === 1 && channel.length === 1, { label: "doublon" });

    assert.deepEqual(mesh[0], {
      kind: "dropped",
      type: "note",
      claimedFrom: bob.me.nodeId,
      reason: "duplicate",
    });
    assert.deepEqual(channel, mesh);
    assert.deepEqual(other, []);
  });

  it("finally : appelé une fois, à l'arrêt ou à la fermeture du maillage", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const ended: string[] = [];
    const end = (name: string) => () => ended.push(name);

    const early = alice.subscribe(() => undefined).finally(end("unsubscribe"));
    early.unsubscribe();
    early.unsubscribe();
    early.finally(end("après coup"));

    alice.subscribe(() => undefined).finally(end("messages"));
    alice
      .channel(Chat)
      .subscribe(() => undefined)
      .finally(end("canal"));
    alice.handle("ping", () => "pong").finally(end("handle"));
    peerOf(alice, bob)
      ?.subscribe(() => undefined)
      .finally(end("pair"));
    assert.deepEqual(ended, ["unsubscribe", "après coup"]);

    await alice.close();
    assert.deepEqual(ended.slice(2).sort(), ["canal", "handle", "messages", "pair"]);
    alice.subscribe(() => undefined).finally(end("après fermeture"));
    assert.equal(ended.at(-1), "après fermeture");
  });

  it("une exception dans un abonné est signalée, sans arrêter le flux", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const diagnostics: string[] = [];
    alice.diagnostics.errors.subscribe(({ context }) => diagnostics.push(context));
    const received: unknown[] = [];
    alice.subscribe((message) => {
      received.push(message.body);
      if (message.body === 1) throw new Error("abonné en panne");
    });
    await bob.send(alice.me.nodeId, "n", 1);
    await bob.send(alice.me.nodeId, "n", 2);
    await waitFor(() => received.length === 2, { label: "deux messages" });
    assert.deepEqual(diagnostics, ["message subscriber"]);
  });
});
