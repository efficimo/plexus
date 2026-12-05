import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  PlexusNoRouteError,
  PlexusRemoteError,
  PlexusStateError,
  PlexusTimeoutError,
} from "../src/errors.js";
import { connectedIds, crash, memoryMesh, waitFor } from "./helpers.js";

describe("Plexus (lobby et transport en mémoire)", () => {
  let mesh = memoryMesh();
  afterEach(async () => {
    await mesh.teardown();
    mesh = memoryMesh();
  });

  it("deux nœuds se découvrent et se connectent", async () => {
    const a = mesh.create("a");
    const b = mesh.create("b");
    const connected: string[] = [];
    b.onPeerConnected.subscribe(({ nodeId, userId }) => connected.push(`${nodeId}:${userId}`));
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1);
    assert.deepEqual(connectedIds(a), ["b"]);
    assert.deepEqual(connectedIds(b), ["a"]);
    assert.deepEqual(connected, ["a:user-a"]);
    assert.equal(a.capacity.getValue().freeSlots, 7);
  });

  it("trois nœuds forment un maillage complet, sans connexion en double", async () => {
    const nodes = ["c", "a", "b"].map((id) => mesh.create(id));
    await Promise.all(nodes.map((node) => node.join()));
    await waitFor(() => nodes.every((node) => connectedIds(node).length === 2));
    const [c, a] = nodes;
    assert.deepEqual(connectedIds(a), ["b", "c"]);
    assert.deepEqual(connectedIds(c), ["a", "b"]);
  });

  it("send et broadcast livrent aux pairs directs", async () => {
    const [a, b, c] = ["a", "b", "c"].map((id) => mesh.create(id));
    const received: string[] = [];
    for (const node of [b, c]) {
      node.onMessageReceived.subscribe(({ stamps, body }) =>
        received.push(`${node.nodeId}<-${stamps.from}:${stamps.type}:${JSON.stringify(body)}`),
      );
    }
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(() => connectedIds(a).length === 2);

    await a.send({ to: "b", type: "HELLO", body: { n: 1 } });
    assert.equal(await a.broadcast({ type: "SYNC" }), 2);
    await waitFor(() => received.length === 3);
    assert.deepEqual(received.sort(), [
      'b<-a:HELLO:{"n":1}',
      "b<-a:SYNC:undefined",
      "c<-a:SYNC:undefined",
    ]);
  });

  it("send vers un nœud non connecté lève PlexusNoRouteError", async () => {
    const a = mesh.create("a");
    await assert.rejects(a.send({ to: "x", type: "T" }), PlexusStateError);
    await a.join();
    await assert.rejects(a.send({ to: "x", type: "T" }), PlexusNoRouteError);
  });

  it("request reçoit la réponse, l'échec distant ou un timeout", async () => {
    const a = mesh.create("a");
    const b = mesh.create("b");
    b.onRequest.subscribe(({ stamps, body, reply, fail }) => {
      if (stamps.type === "ADD") reply((body as number[]).reduce((x, y) => x + y, 0));
      if (stamps.type === "FAIL") fail({ code: 42 });
      // "SILENT" : aucune réponse
    });
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1);

    assert.equal(await a.request<number>({ to: "b", type: "ADD", body: [1, 2, 3] }), 6);
    await assert.rejects(
      a.request({ to: "b", type: "FAIL" }),
      (error: PlexusRemoteError) =>
        error instanceof PlexusRemoteError && (error.payload as { code: number }).code === 42,
    );
    await assert.rejects(a.request({ to: "b", type: "SILENT", timeout: 50 }), PlexusTimeoutError);
  });

  it("leave retire le nœud du lobby et les autres le perdent", async () => {
    const a = mesh.create("a");
    const b = mesh.create("b");
    const lost: string[] = [];
    a.onPeerLost.subscribe(({ nodeId }) => lost.push(nodeId));
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1);

    await b.leave();
    await waitFor(() => lost.includes("b"));
    assert.deepEqual(connectedIds(a), []);
    assert.deepEqual(
      (await mesh.beacon.list()).map((entry) => entry.nodeId),
      ["a"],
    );
    assert.equal(a.capacity.getValue().freeSlots, 8);
  });

  it("un nœud plein refuse les offres ; l'initiateur réessaie plus tard", async () => {
    const full = mesh.create("z", { maxDirect: 1 });
    const a = mesh.create("a");
    const b = mesh.create("b");
    await full.join();
    await a.join();
    await waitFor(() => connectedIds(full).length === 1);
    await b.join();
    await waitFor(() => connectedIds(a).includes("b"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(connectedIds(full), ["a"]);
    assert.ok(!connectedIds(b).includes("z"));
  });

  it("une connexion qui ne s'ouvre pas expire et libère son slot", async () => {
    const a = mesh.create("a", { connectTimeoutMs: 100 });
    const b = mesh.create("b");
    mesh.network.unreachable.add("b");
    const failures: string[] = [];
    a.onPeerLost.subscribe(({ nodeId, reason }) => failures.push(`${nodeId}:${reason}`));
    await a.join();
    await b.join();
    await waitFor(() => failures.length > 0, { timeoutMs: 2_000 });
    assert.match(failures[0], /^b:/);
    assert.equal(a.capacity.getValue().freeSlots, 8);
  });

  it("un pair qui revient avec le même nodeId remplace l'ancien lien", async () => {
    const a = mesh.create("a");
    const b1 = mesh.create("b");
    await a.join();
    await b1.join();
    await waitFor(() => connectedIds(b1).length === 1);

    // Onglet rechargé : l'ancienne instance s'arrête sans leave() et son lien paraît encore ouvert.
    crash(b1);
    const b2 = mesh.create("b");
    await b2.join();
    await waitFor(() => connectedIds(b2).length === 1);
    await waitFor(() => connectedIds(b1).length === 0, { label: "ancien lien fermé" });
    assert.deepEqual(connectedIds(a), ["b"]);
  });
});
