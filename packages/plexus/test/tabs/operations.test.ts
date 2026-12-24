import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusStateError, PlexusTimeoutError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryTabs } from "../../src/tabs/environment.js";
import { fromWireError, type GatewayFrame, isFrame } from "../../src/tabs/protocol.js";
import { SatellitePort } from "../../src/tabs/SatellitePort.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";

describe("Onglets : opérations relayées au gateway", () => {
  it("une opération sans réponse du gateway échoue au bout de son délai", async () => {
    const tabs = new MemoryTabs();
    const identity = await PlexusIdentity.generate();
    const user = await createPlexusUser(identity, identity);
    // Un gateway qui tient le verrou de son onglet, répond au `hello`, puis ignore les opérations.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    void tabs.lock("test-tab-gateway", {}, () => held);
    const gateway = tabs.channel("test-tabs");
    gateway.onMessage((frame) => {
      const hello = frame as { kind?: string; from?: string };
      if (hello.kind !== "hello") return;
      gateway.post({
        kind: "state",
        to: hello.from,
        snapshot: {
          nodeId: identity.nodeId,
          tabId: "gateway",
          user,
          nodes: {},
          users: {},
          capacity: { maxDirect: 8, freeSlots: 8 },
          storage: { user: "memory", node: "memory" },
          handlers: {},
        },
      });
    });
    const satellite = await SatellitePort.connect(tabs, {
      namespace: "test",
      tabId: "satellite",
      startedAt: Date.now(),
      timeoutMs: 1_000,
      onLost: () => undefined,
      operationTimeoutMs: 100,
    });
    try {
      await assert.rejects(satellite.send({ to: "x", type: "ping" }), PlexusTimeoutError);
    } finally {
      await satellite.leave();
      gateway.close();
      release();
    }
  });

  it("le gateway répond par une erreur à l'opération d'un onglet qu'il ne connaît pas", async () => {
    const tabs = new MemoryTabs();
    const node = await PlexusIdentity.generate();
    const mesh = await Plexus.connect(MemoryLobby.create(), {
      identity: { store: "memory", node },
      transport: new MemoryTransport(new MemoryNetwork(), node.nodeId),
      tabs,
    });
    const stranger = tabs.channel("plexus-tabs");
    try {
      const result = new Promise<Extract<GatewayFrame, { kind: "result" }>>((resolve) =>
        stranger.onMessage((frame) => {
          if (isFrame<GatewayFrame>(frame) && frame.kind === "result") resolve(frame);
        }),
      );
      stranger.post({ kind: "op", from: "inconnu", id: "op-1", op: "send", args: {} });
      const frame = await result;
      assert.equal(frame.to, "inconnu");
      assert.equal(frame.id, "op-1");
      assert.equal(frame.ok, false);
      if (!frame.ok) assert.ok(fromWireError(frame.error) instanceof PlexusStateError);
    } finally {
      stranger.close();
      await mesh.close();
    }
  });

  it("un onglet satellite invite et répond, dans les deux formats", async () => {
    const network = new MemoryNetwork();
    const open = async (tabs: MemoryTabs, node: PlexusIdentity) =>
      Plexus.connect({
        identity: { store: "memory", node },
        transport: new MemoryTransport(network, node.nodeId),
        tabs,
      });
    for (const format of ["signed", "minimal"] as const) {
      const [mine, theirs] = [new MemoryTabs(), new MemoryTabs()];
      const [alice, bob] = [await PlexusIdentity.generate(), await PlexusIdentity.generate()];
      // Le premier onglet de chaque navigateur porte le nœud, le second passe par lui.
      const meshes = [
        await open(mine, alice),
        await open(mine, alice),
        await open(theirs, bob),
        await open(theirs, bob),
      ] as const;
      const [, a, , b] = meshes;
      try {
        const offer = await a.createOffer({ format });
        assert.ok(offer.signal instanceof Uint8Array);
        const accepted = await b.acceptSignal(offer.signal, { allowMinimal: true });
        assert.equal(accepted.kind, "answer");
        if (accepted.kind !== "answer") return;
        assert.equal((await a.acceptSignal(accepted.signal)).kind, "connected");
        assert.equal((await offer.peer).nodeId, bob.nodeId);
        assert.equal((await accepted.peer).nodeId, alice.nodeId);
      } finally {
        for (const mesh of [...meshes].reverse()) await mesh.close();
      }
    }
  });
});
