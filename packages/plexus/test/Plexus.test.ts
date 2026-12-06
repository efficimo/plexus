import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  PlexusNoRouteError,
  PlexusRemoteError,
  PlexusStateError,
  PlexusTimeoutError,
} from "../src/errors.js";
import { canonicalBytes } from "../src/identity/encoding.js";
import { PlexusIdentity } from "../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../src/identity/user.js";
import type { Plexus } from "../src/Plexus.js";
import { connectedIds, crash, memoryMesh, waitFor } from "./helpers.js";

const ids = (...nodes: Plexus[]) => nodes.map((node) => node.nodeId).sort();

describe("Plexus (lobby et transport en mémoire)", () => {
  let mesh = memoryMesh();
  afterEach(async () => {
    await mesh.teardown();
    mesh = memoryMesh();
  });

  it("deux nœuds se découvrent et se connectent ; les pairs exposent leur clé vérifiée", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    const connected: string[] = [];
    b.onPeerConnected.subscribe(({ userId }) => connected.push(userId));
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1);
    assert.deepEqual(connectedIds(a), [b.nodeId]);
    assert.deepEqual(connectedIds(b), [a.nodeId]);
    assert.deepEqual(connected, [a.userId]);
    assert.equal(b.nodes.getValue()[a.nodeId].metadata.name, "user-a");
    assert.deepEqual(a.nodes.getValue()[b.nodeId].publicKey, b.identity.publicKey);
    assert.equal(a.capacity.getValue().freeSlots, 7);
  });

  it("trois nœuds forment un maillage complet, sans connexion en double", async () => {
    const nodes = await Promise.all(["a", "b", "c"].map((label) => mesh.create(label)));
    await Promise.all(nodes.map((node) => node.join()));
    await waitFor(() => nodes.every((node) => connectedIds(node).length === 2));
    const [a, b, c] = nodes;
    assert.deepEqual(connectedIds(a), ids(b, c));
    assert.deepEqual(connectedIds(c), ids(a, b));
  });

  it("send et broadcast livrent aux pairs directs", async () => {
    const [a, b, c] = await Promise.all(["a", "b", "c"].map((label) => mesh.create(label)));
    const received: string[] = [];
    for (const [label, node] of [
      ["b", b],
      ["c", c],
    ] as const) {
      node.onMessageReceived.subscribe(({ stamps, body }) =>
        received.push(
          `${label}<-${stamps.from === a.nodeId ? "a" : "?"}:${stamps.type}:${JSON.stringify(body)}`,
        ),
      );
    }
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(() => connectedIds(a).length === 2);

    await a.send({ to: b.nodeId, type: "HELLO", body: { n: 1 } });
    assert.equal(await a.broadcast({ type: "SYNC" }), 2);
    await waitFor(() => received.length === 3);
    assert.deepEqual(received.sort(), [
      'b<-a:HELLO:{"n":1}',
      "b<-a:SYNC:undefined",
      "c<-a:SYNC:undefined",
    ]);
  });

  it("send vers un nœud non connecté lève PlexusNoRouteError", async () => {
    const a = await mesh.create("a");
    await assert.rejects(a.send({ to: "x", type: "T" }), PlexusStateError);
    await a.join();
    await assert.rejects(a.send({ to: "x", type: "T" }), PlexusNoRouteError);
  });

  it("request reçoit la réponse, l'échec distant ou un timeout", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    b.onRequest.subscribe(({ stamps, body, reply, fail }) => {
      if (stamps.type === "ADD") reply((body as number[]).reduce((x, y) => x + y, 0));
      if (stamps.type === "FAIL") fail({ code: 42 });
      // "SILENT" : aucune réponse
    });
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1);

    assert.equal(await a.request<number>({ to: b.nodeId, type: "ADD", body: [1, 2, 3] }), 6);
    await assert.rejects(
      a.request({ to: b.nodeId, type: "FAIL" }),
      (error: PlexusRemoteError) =>
        error instanceof PlexusRemoteError && (error.payload as { code: number }).code === 42,
    );
    await assert.rejects(
      a.request({ to: b.nodeId, type: "SILENT", timeout: 50 }),
      PlexusTimeoutError,
    );
  });

  it("leave retire le nœud du lobby et les autres le perdent", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    const lost: string[] = [];
    a.onPeerLost.subscribe(({ nodeId }) => lost.push(nodeId));
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1);

    await b.leave();
    await waitFor(() => lost.includes(b.nodeId));
    assert.deepEqual(connectedIds(a), []);
    assert.deepEqual(
      (await mesh.lobby.list()).map((entry) => entry.nodeId),
      [a.nodeId],
    );
    assert.equal(a.capacity.getValue().freeSlots, 8);
  });

  it("la présence vérifiée d'un nœud parti est oubliée après quelques annonces", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    const { verifiedPresence } = a as unknown as { verifiedPresence: { has(id: string): boolean } };
    await a.join();
    await b.join();
    await waitFor(() => verifiedPresence.has(b.nodeId), { label: "présence de b vérifiée" });
    await b.leave();
    // Trois annonces (50 ms chacune dans ce lobby), puis l'entrée n'est plus retenue.
    await waitFor(() => !verifiedPresence.has(b.nodeId), { label: "présence de b oubliée" });
  });

  it("un nœud plein refuse les offres ; l'initiateur réessaie plus tard", async () => {
    const full = await mesh.create("full", { maxDirect: 1 });
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    await full.join();
    await a.join();
    await waitFor(() => connectedIds(full).length === 1);
    await b.join();
    await waitFor(() => connectedIds(a).includes(b.nodeId));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(connectedIds(full), [a.nodeId]);
    assert.ok(!connectedIds(b).includes(full.nodeId));
  });

  it("une connexion qui ne s'ouvre pas expire et libère son slot", async () => {
    // Pas de nouvelle tentative pendant le test : on observe une seule expiration.
    const slow = { connectTimeoutMs: 100, retryDelayMs: 60_000 };
    const a = await mesh.create("a", slow);
    const b = await mesh.create("b", slow);
    // Quel que soit l'initiateur, le répondant n'ouvre jamais le lien.
    mesh.network.unreachable.add(a.nodeId);
    mesh.network.unreachable.add(b.nodeId);
    const failures: string[] = [];
    for (const node of [a, b]) node.onPeerLost.subscribe(({ nodeId }) => failures.push(nodeId));
    await a.join();
    await b.join();
    await waitFor(() => failures.length > 0, { timeoutMs: 2_000 });
    assert.ok([a.nodeId, b.nodeId].includes(failures[0]));
    await waitFor(
      () => a.capacity.getValue().freeSlots === 8 && b.capacity.getValue().freeSlots === 8,
      { label: "slots libérés des deux côtés" },
    );
  });

  it("un pair qui revient avec la même identité remplace l'ancien lien", async () => {
    const a = await mesh.create("a");
    const identity = await PlexusIdentity.generate();
    const b1 = await mesh.create("b", { identity });
    await a.join();
    await b1.join();
    await waitFor(() => connectedIds(b1).length === 1);

    // Onglet rechargé : l'ancienne instance s'arrête sans leave() et son lien paraît encore ouvert.
    crash(b1);
    const b2 = await mesh.create("b", { identity });
    await b2.join();
    await waitFor(() => connectedIds(b2).length === 1);
    await waitFor(() => connectedIds(b1).length === 0, { label: "ancien lien fermé" });
    assert.deepEqual(connectedIds(a), [identity.nodeId]);
  });
});

describe("Plexus — authentification", () => {
  let mesh = memoryMesh();
  afterEach(async () => {
    await mesh.teardown();
    mesh = memoryMesh();
  });

  it("ignore une présence dont le nodeId n'est pas l'empreinte de la clé signataire", async () => {
    const a = await mesh.create("a");
    const attacker = await PlexusIdentity.generate();
    // Le plus grand nodeId possible : a serait l'initiateur s'il croyait la présence.
    const entry = {
      nodeId: "f".repeat(32),
      instanceId: "i",
      user: await createPlexusUser(attacker, attacker, { name: "usurpateur" }),
      freeSlots: 8,
      publishedAt: Date.now(),
    };
    await mesh.lobby.announce({
      ...entry,
      publicKey: attacker.publicKey,
      signature: await attacker.sign(
        canonicalBytes([
          "plexus-presence",
          entry.nodeId,
          entry.instanceId,
          entry.user.certificate.signature,
          entry.user.profile.signature,
          entry.freeSlots,
          entry.publishedAt,
        ]),
      ),
    });
    const attempts: string[] = [];
    a.onPeerConnecting.subscribe(({ nodeId }) => attempts.push(nodeId));
    await a.join();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(attempts, []);
  });

  it("rejette un signal falsifié au nom d'un autre nœud", async () => {
    const a = await mesh.create("a");
    const victim = await PlexusIdentity.generate();
    const attacker = await PlexusIdentity.generate();
    const errors: string[] = [];
    a.onError.subscribe(({ context }) => errors.push(context));
    const connecting: string[] = [];
    a.onPeerConnecting.subscribe(({ nodeId }) => connecting.push(nodeId));
    await a.join();
    await mesh.lobby.signal({
      from: victim.nodeId,
      fromInstanceId: "i",
      fromUser: await createPlexusUser(attacker, victim.nodeId, { name: "victime" }),
      to: a.nodeId,
      sessionId: "s",
      kind: "offer",
      sdp: "forged",
      sentAt: Date.now(),
      publicKey: attacker.publicKey,
      signature: await attacker.sign(canonicalBytes(["n'importe quoi"])),
    });
    await waitFor(() => errors.includes("signal"));
    assert.deepEqual(connecting, []);
  });
});
