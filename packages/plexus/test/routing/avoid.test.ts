import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { Plexus } from "../../src/Plexus.js";
import type { DropReason, MessageRoute, PlexusEnvelope } from "../../src/types.js";
import { memoryMesh, routeTo, waitFor } from "../helpers.js";

type Mesh = ReturnType<typeof memoryMesh>;

/** Nœuds alignés en chaîne : `acceptPeer` n'autorise que les voisins immédiats. */
async function chain(mesh: Mesh, labels: string[]): Promise<Plexus[]> {
  const ids = await Promise.all(labels.map(() => PlexusIdentity.generate()));
  const nodes = await Promise.all(
    labels.map((label, i) =>
      mesh.create(label, {
        identity: ids[i],
        acceptPeer: (peer) => [ids[i - 1], ids[i + 1]].some((id) => id?.nodeId === peer.nodeId),
      }),
    ),
  );
  await Promise.all(nodes.map((node) => node.join()));
  const [first, last] = [nodes[0], nodes[nodes.length - 1]];
  await waitFor(() => routeTo(first, last)?.distance === nodes.length - 1, { label: "route" });
  await waitFor(() => routeTo(last, first)?.distance === nodes.length - 1, { label: "retour" });
  return nodes;
}

describe("Nœuds à éviter", () => {
  let mesh: Mesh;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  it("le destinataire voit le chemin vérifié et les nœuds à éviter traversés", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"]);
    const routes: MessageRoute[] = [];
    const violations: string[][] = [];
    c.onMessageReceived.subscribe(({ route }) => routes.push(route));
    c.onRouteViolation.subscribe(({ route }) => violations.push(route.crossed));

    await a.send({ to: c.nodeId, type: "PLAIN" });
    await a.send({ to: c.nodeId, type: "WARY", avoid: [b.nodeId, "absent"] });
    await waitFor(() => routes.length === 2, { label: "livraisons" });

    assert.deepEqual(routes[0], { path: [b.nodeId], avoid: [], crossed: [] });
    assert.deepEqual(routes[1], {
      path: [b.nodeId],
      avoid: [b.nodeId, "absent"],
      crossed: [b.nodeId],
    });
    assert.deepEqual(violations, [[b.nodeId]]);
  });

  it("la réponse à une requête reprend la liste et se vérifie aussi", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"]);
    c.onRequest.subscribe(({ reply }) => reply("pong"));
    const responses: MessageRoute[] = [];
    a.onResponse.subscribe(({ route }) => responses.push(route));

    assert.equal(await a.request({ to: c.nodeId, type: "PING", avoid: [b.nodeId] }), "pong");
    assert.deepEqual(responses, [{ path: [b.nodeId], avoid: [b.nodeId], crossed: [b.nodeId] }]);
  });

  it("un broadcast n'est pas inondé vers un nœud à éviter", async () => {
    const [a, b, c, d] = await chain(mesh, ["a", "b", "c", "d"]);
    const received = new Map<string, number>();
    for (const node of [b, c, d]) {
      node.onMessageReceived.subscribe(() =>
        received.set(node.nodeId, (received.get(node.nodeId) ?? 0) + 1),
      );
    }
    await a.broadcast({ type: "NEWS", avoid: [c.nodeId] });
    await waitFor(() => received.has(b.nodeId), { label: "B" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual([...received.keys()], [b.nodeId]);
  });

  it("un relais qui n'atteste pas son passage est démasqué", async () => {
    const [a, b, c] = await chain(mesh, ["a", "b", "c"]);
    // B relaie sans ajouter son attestation, pour se cacher du chemin.
    (b as unknown as { forwarded: (from: string, e: PlexusEnvelope) => unknown }).forwarded =
      async (_from, envelope) => envelope;
    const dropped: DropReason[] = [];
    const received: unknown[] = [];
    c.onMessageDropped.subscribe(({ reason }) => dropped.push(reason));
    c.onMessageReceived.subscribe(({ body }) => received.push(body));

    await a.send({ to: c.nodeId, type: "HELLO", body: "x" });
    await waitFor(() => dropped.length === 1, { label: "rejet" });
    assert.deepEqual(dropped, ["badRoute"]);
    assert.deepEqual(received, []);
  });
});
