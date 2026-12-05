import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RTCPeerConnection } from "node-datachannel/polyfill";
import { MemoryBeacon } from "../../src/beacon/MemoryBeacon.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import { Plexus } from "../../src/Plexus.js";
import { WebRtcTransport } from "../../src/transport/WebRtcTransport.js";
import { connectedIds, waitFor } from "../helpers.js";

describe("WebRtcTransport (node-datachannel)", () => {
  const beacon = new MemoryBeacon();
  const transport = () =>
    new WebRtcTransport({
      iceServers: [],
      RTCPeerConnection: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection,
      iceGatheringTimeoutMs: 2_000,
    });
  const create = async (name: string) => {
    const identity = await PlexusIdentity.generate();
    return new Plexus({
      identity,
      user: await createPlexusUser(identity, identity, { name }),
      beacon,
      transport: transport(),
      discoveryIntervalMs: 50,
      signalPollIntervalMs: 20,
    });
  };
  let a: Plexus;
  let b: Plexus;

  before(async () => {
    a = await create("a");
    b = await create("b");
  });

  after(async () => {
    await a.leave();
    await b.leave();
  });

  it("deux nœuds se connectent en WebRTC réel et échangent un message", async () => {
    const received: unknown[] = [];
    b.onMessageReceived.subscribe(({ body }) => received.push(body));
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1, {
      timeoutMs: 15_000,
      label: "connexion WebRTC",
    });
    await a.send({ to: b.nodeId, type: "HELLO", body: { text: "salut" } });
    await waitFor(() => received.length === 1);
    assert.deepEqual(received, [{ text: "salut" }]);
  });
});
