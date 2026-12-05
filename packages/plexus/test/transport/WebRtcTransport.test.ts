import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { RTCPeerConnection } from "node-datachannel/polyfill";
import { MemoryBeacon } from "../../src/beacon/MemoryBeacon.js";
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
  const create = (nodeId: string) =>
    new Plexus({
      identity: { nodeId, userId: nodeId },
      beacon,
      transport: transport(),
      discoveryIntervalMs: 50,
      signalPollIntervalMs: 20,
    });
  const a = create("a");
  const b = create("b");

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
    await a.send({ to: "b", type: "HELLO", body: { text: "salut" } });
    await waitFor(() => received.length === 1);
    assert.deepEqual(received, [{ text: "salut" }]);
  });
});
