import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as z from "zod/mini";
import { defineChannel } from "../../src/api/channel.js";
import type { Peer } from "../../src/api/handles.js";
import { INVALID, type Mesh } from "../../src/api/Mesh.js";
import { PlexusValidationError } from "../../src/api/schema.js";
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

const Search = defineChannel("search", {
  message: z.object({ text: z.string() }),
  request: z.object({ q: z.string() }),
  response: z.array(z.string()),
});

describe("defineChannel", () => {
  it("garde le nom et les schémas, figés", () => {
    assert.equal(Search.name, "search");
    assert.ok(Search.schemas.message && Search.schemas.request && Search.schemas.response);
    assert.ok(Object.isFrozen(Search) && Object.isFrozen(Search.schemas));
    assert.deepEqual(defineChannel<{ x: number }>("cursor").schemas, {});
    assert.throws(() => defineChannel(""), TypeError);
  });

  it("une forme fermée retire ses méthodes du type", () => {
    // Vérifié à la compilation (typecheck des tests) ; rien à exécuter.
    const check = (mesh: Mesh) => {
      const cursor = mesh.channel(defineChannel<{ x: number }>("cursor"));
      void cursor.send("n", { x: 1 });
      // @ts-expect-error : pas de requête sans forme `request`.
      void cursor.request("n", { x: 1 });
      const lookup = mesh.channel(defineChannel<never, { id: number }, string>("lookup"));
      const answer: Promise<string> = lookup.request("n", { id: 1 });
      void answer;
      // @ts-expect-error : pas d'envoi sans forme `message`.
      void lookup.send("n", { id: 1 });
      const search = mesh.channel(Search);
      const hits: Promise<string[]> = search.request("n", { q: "x" });
      void hits;
      // @ts-expect-error : le corps suit le schéma.
      void search.send("n", { text: 1 });
    };
    assert.equal(typeof check, "function");
  });
});

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];
  async function connect(name: string) {
    const identity = await PlexusIdentity.generate();
    const mesh = await Plexus.connect(lobby, {
      profile: { name },
      identity: { store: "memory", node: identity },
      transport: new MemoryTransport(network, identity.nodeId),
      timing: { connectTimeoutMs: 500, retryDelayMs: 100, requestTimeoutMs: 1_000 },
    });
    meshes.push(mesh);
    return mesh;
  }
  return {
    async pair() {
      const alice = await connect("alice");
      const bob = await connect("bob");
      const linked = (mesh: Mesh, other: Mesh) =>
        mesh.peers
          .getValue()
          .some((peer) => peer.nodeId === other.me.nodeId && peer.state.getValue() === "connected");
      await waitFor(() => linked(alice, bob) && linked(bob, alice), { label: "lien direct" });
      return { alice, bob };
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close()));
    },
  };
}

describe("mesh.channel(C) : requêtes et réponses validées", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("une requête typée, sa réponse validée", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    alice.channel(Search).handle(({ body }) => [body.q, body.q.toUpperCase()]);
    assert.deepEqual(await bob.channel(Search).request(alice.me.nodeId, { q: "px" }), ["px", "PX"]);
  });

  it("requête refusée par le schéma : INVALID chez l'appelant, invalid dans catch", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const errors: AnyError[] = [];
    let called = false;
    alice
      .channel(Search)
      .handle(() => {
        called = true;
        return [];
      })
      .catch((error) => errors.push(error));
    const failure = await bob.request(alice.me.nodeId, "search", { q: 1 }).catch((e) => e);
    assert.ok(failure instanceof PlexusRemoteError);
    assert.deepEqual(failure.payload, { error: INVALID, type: "search" });
    assert.equal(called, false);
    assert.deepEqual(
      errors.map((error) => error.kind),
      ["invalid"],
    );
  });

  it("réponse refusée en sortie du handler : la requête échoue, handler dans catch", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    const errors: AnyError[] = [];
    const Loose = defineChannel("search", {
      response: Search.schemas.response,
      request: Search.schemas.request,
    });
    alice
      .channel(Loose)
      .handle(() => [1, 2] as unknown as string[])
      .catch((error) => errors.push(error));
    await assert.rejects(
      bob.channel(Search).request(alice.me.nodeId, { q: "x" }),
      PlexusRemoteError,
    );
    await waitFor(() => errors.length === 1, { label: "erreur du handler" });
    assert.equal(errors[0]?.kind, "handler");
  });

  it("réponse refusée à l'arrivée : PlexusValidationError chez l'appelant", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    // Un pair d'une autre version : il répond sans contrat.
    alice.handle("search", () => "pas une liste");
    await assert.rejects(
      bob.channel(Search).request(alice.me.nodeId, { q: "x" }),
      PlexusValidationError,
    );
  });

  it("options par défaut du canal, remplacées par appel", async () => {
    w = world();
    const { alice, bob } = await w.pair();
    alice.channel(Search).handle(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return [];
    });
    const impatient = bob.channel(Search, { timeout: 50 });
    await assert.rejects(impatient.request(alice.me.nodeId, { q: "x" }), /timed out|Timeout/i);
    assert.deepEqual(await impatient.request(alice.me.nodeId, { q: "x" }, { timeout: 1_000 }), []);
  });
});
