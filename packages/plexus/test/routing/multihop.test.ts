import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusNoRouteError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { Plexus } from "../../src/Plexus.js";
import type { PeerCandidate, PlexusConfig } from "../../src/types.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "../helpers.js";

type Mesh = ReturnType<typeof memoryMesh>;

/** Crée des nœuds alignés en chaîne : `acceptPeer` n'autorise que les voisins immédiats. */
async function chain(mesh: Mesh, labels: string[], extra: Partial<PlexusConfig> = {}) {
  const identities = await Promise.all(labels.map(() => PlexusIdentity.generate()));
  const neighbors = new Map<string, Set<string>>();
  identities.forEach((identity, i) => {
    neighbors.set(
      identity.nodeId,
      new Set([identities[i - 1]?.nodeId, identities[i + 1]?.nodeId].filter(Boolean) as string[]),
    );
  });
  return Promise.all(
    labels.map((label, i) =>
      mesh.create(label, {
        identity: identities[i],
        acceptPeer: (peer) => neighbors.get(identities[i].nodeId)?.has(peer.nodeId) ?? false,
        ...extra,
      }),
    ),
  );
}

const routed = (from: Plexus, to: Plexus, via: Plexus, distance: number) => () => {
  const entry = routeTo(from, to);
  return entry?.state === "routed" && entry.via === via.nodeId && entry.distance === distance;
};

describe("Routage multi-sauts", () => {
  let mesh: Mesh;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  it("A joint C par B : send, request et broadcast", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"]);
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(routed(a, c, b, 2), { label: "route A → C" });
    await waitFor(routed(c, a, b, 2), { label: "route C → A" });
    assert.deepEqual(connectedIds(a), [b.nodeId]);
    assert.equal(routeTo(a, c)?.userId, "user-c");

    const received: string[] = [];
    for (const [label, node] of [
      ["b", b],
      ["c", c],
    ] as const) {
      node.onMessageReceived.subscribe(({ stamps }) =>
        received.push(`${label}<-${stamps.from === a.nodeId ? "a" : "?"}:${stamps.type}`),
      );
    }
    c.onRequest.subscribe(({ body, reply }) => reply({ echo: body }));

    await a.send({ to: c.nodeId, type: "HELLO" });
    assert.deepEqual(await a.request({ to: c.nodeId, type: "ECHO", body: 42 }), { echo: 42 });
    assert.equal(await a.broadcast({ type: "SYNC" }), 1);
    await waitFor(() => received.length >= 3, { label: "livraisons" });
    // Laisse le temps à une éventuelle copie en double d'arriver.
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(received.sort(), ["b<-a:SYNC", "c<-a:HELLO", "c<-a:SYNC"]);
  });

  it("un message envoyé avant l'arrivée du destinataire part dès qu'une route existe", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"], { pendingTtlMs: 3_000 });
    const received: unknown[] = [];
    c.onMessageReceived.subscribe(({ body }) => received.push(body));
    for (const n of [a, b, c])
      n.onMessageDropped.subscribe((e) => console.log("DROP", n.userId, e.reason));
    await Promise.all([a.join(), b.join()]);

    const sent = a.send({ to: c.nodeId, type: "EARLY", body: "hello" });
    await c.join();
    await sent;
    await waitFor(() => received.length === 1, { label: "livraison différée" });
    assert.deepEqual(received, ["hello"]);
  });

  it("le départ du relais coupe la route ; un message sans route expire", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"]);
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(routed(a, c, b, 2), { label: "route A → C" });

    await b.leave();
    await waitFor(() => routeTo(a, c) === undefined, { label: "perte de la route" });

    const dropped: string[] = [];
    a.onMessageDropped.subscribe(({ reason }) => dropped.push(reason));
    await assert.rejects(a.send({ to: c.nodeId, type: "LATE" }), PlexusNoRouteError);
    assert.deepEqual(dropped, ["noRoute"]);
  });

  it("acceptPeer peut refuser une offre de connexion", async () => {
    const [low, high] = (
      await Promise.all([PlexusIdentity.generate(), PlexusIdentity.generate()])
    ).sort((x, y) => (x.nodeId < y.nodeId ? -1 : 1));
    const candidates: PeerCandidate[] = [];
    // Le plus petit nodeId initie : c'est donc le plus grand qui reçoit l'offre et la refuse.
    const initiator = await mesh.create("low", { identity: low });
    const refuser = await mesh.create("high", {
      identity: high,
      acceptPeer: (peer) => {
        candidates.push(peer);
        return false;
      },
    });
    const lost: string[] = [];
    initiator.onPeerLost.subscribe(({ reason }) => lost.push(reason));
    await Promise.all([initiator.join(), refuser.join()]);

    await waitFor(() => lost.includes("rejected"), { label: "refus" });
    assert.deepEqual(connectedIds(initiator), []);
    assert.equal(candidates[0]?.nodeId, initiator.nodeId);
    assert.equal(candidates[0]?.userId, "user-low");
    assert.deepEqual(candidates[0]?.publicKey, initiator.identity.publicKey);
  });
});
