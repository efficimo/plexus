import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { MultiLobby } from "../../src/lobby/MultiLobby.js";
import { Plexus, SIGNAL_MESSAGE } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import type { PlexusConfig } from "../../src/types.js";
import { connectedIds, crash, memoryMesh, routeTo, waitFor } from "../helpers.js";

const intervals = { announceIntervalMs: 50, discoveryIntervalMs: 20, signalPollIntervalMs: 10 };

/**
 * a — b — c, sans lobby commun entre a et c : a et b partagent un lobby, b et c un autre. Un lien
 * direct entre a et c ne peut passer que par le maillage.
 */
async function chain(overrides: Partial<PlexusConfig> = {}) {
  const w = memoryMesh(overrides);
  const left = MemoryLobby.create(intervals);
  const right = MemoryLobby.create(intervals);
  const a = await w.create("a", { lobby: left });
  const b = await w.create("b", { lobby: MultiLobby.create([left, right], intervals) });
  const c = await w.create("c", { lobby: right });
  return { w, a, b, c };
}

describe("Signalisation par le maillage", () => {
  let teardown: () => Promise<void> = async () => {};
  afterEach(async () => {
    await teardown();
  });

  it("deux nœuds joints par relais se relient directement, sans lobby commun", async () => {
    const { w, a, b, c } = await chain();
    teardown = w.teardown;
    const signals: string[] = [];
    for (const node of [a, b, c]) {
      node.onMessageReceived.subscribe(({ stamps }) => {
        if (stamps.type === SIGNAL_MESSAGE) signals.push(stamps.from);
      });
    }
    await Promise.all([a.join(), b.join(), c.join()]);
    await waitFor(
      () => routeTo(a, c)?.state === "connected" && routeTo(c, a)?.state === "connected",
      {
        label: "lien direct a — c",
      },
    );
    assert.deepEqual(connectedIds(a), [b.nodeId, c.nodeId].sort());
    // Les signaux ne sont jamais remis à l'application.
    assert.deepEqual(signals, []);
  });

  it("meshSignaling: false : a et c restent joints par relais", async () => {
    const { w, a, b, c } = await chain({ meshSignaling: false });
    teardown = w.teardown;
    await Promise.all([a.join(), b.join(), c.join()]);
    await waitFor(() => routeTo(a, c)?.distance === 2, { label: "route a — c par b" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(routeTo(a, c)?.state, "routed");
  });

  it("un nœud plein l'annonce : on ne lui propose pas de lien", async () => {
    const { w, a, b, c } = await chain();
    teardown = w.teardown;
    // c n'a de place que pour b.
    (c as unknown as { config: { maxDirect: number } }).config.maxDirect = 1;
    await Promise.all([a.join(), b.join(), c.join()]);
    await waitFor(() => routeTo(a, c)?.distance === 2, { label: "route a — c par b" });
    const attempts: string[] = [];
    a.onPeerConnecting.subscribe(({ nodeId }) => attempts.push(nodeId));
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(attempts, []);
    assert.equal(routeTo(a, c)?.state, "routed");
  });
});

describe("Sans lobby", () => {
  it("un nœud sans lobby rejoint et quitte le maillage, seul", async () => {
    const w = memoryMesh();
    const identity = await PlexusIdentity.generate();
    const alone = await w.create("seul", {
      identity,
      lobby: undefined,
      transport: new MemoryTransport(w.network, identity.nodeId),
    });
    await alone.join();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(alone.nodes.getValue(), {});
    await alone.leave();
  });

  it("Plexus.connect(options) sans lobby rend un maillage vide", async () => {
    const node = await PlexusIdentity.generate();
    const mesh = await Plexus.connect({
      profile: { name: "seul" },
      identity: { store: "memory", node },
      transport: new MemoryTransport(new MemoryNetwork(), node.nodeId),
      tabs: "independent",
    });
    try {
      assert.deepEqual(mesh.peers.getValue(), []);
      assert.equal(mesh.me.nodeId, node.nodeId);
    } finally {
      await mesh.close();
    }
  });
});

describe("Réponse d'une autre instance", () => {
  it("le lien ouvert par la réponse d'une instance redémarrée prend son utilisateur", async () => {
    const w = memoryMesh();
    try {
      // a doit avoir le plus petit nodeId : c'est lui qui propose le lien.
      let a: Plexus;
      let identity: PlexusIdentity;
      do {
        identity = await PlexusIdentity.generate();
        a = await w.create("a");
      } while (!(a.nodeId < identity.nodeId));
      // Première instance de b : sa présence reste dans le lobby, mais elle ne relève plus rien.
      const b1 = await w.create("b1", { identity });
      await b1.join();
      crash(b1);
      const offered = new Promise<void>((resolve) =>
        a.onPeerConnecting.subscribe(({ nodeId }) => nodeId === identity.nodeId && resolve()),
      );
      await a.join();
      await offered;
      // Seconde instance, sous un autre utilisateur : elle relève l'offre faite à la première.
      const user = await PlexusIdentity.generate();
      const b2 = await w.create("b2", { identity, userIdentity: user });
      await b2.join();
      await waitFor(() => routeTo(a, b2)?.state === "connected", { label: "lien a — b2" });
      assert.equal(routeTo(a, b2)?.userId, user.nodeId);
    } finally {
      await w.teardown();
    }
  });
});
