import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RTCPeerConnection } from "node-datachannel/polyfill";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import type { Lobby } from "../../src/lobby/Lobby.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { WebRtcTransport } from "../../src/transport/WebRtcTransport.js";
import { connectedIds, waitFor } from "../helpers.js";

describe("WebRtcTransport (node-datachannel)", () => {
  const lobby = MemoryLobby.create({ discoveryIntervalMs: 50, signalPollIntervalMs: 20 });
  const transport = () =>
    new WebRtcTransport({
      iceServers: [],
      RTCPeerConnection: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection,
      iceGatheringTimeoutMs: 2_000,
    });
  const create = async (name: string, using?: Lobby) => {
    const identity = await PlexusIdentity.generate();
    return new Plexus({
      identity,
      user: await createPlexusUser(identity, identity, { name }),
      ...(using && { lobby: using }),
      transport: transport(),
    });
  };
  let a: Plexus;
  let b: Plexus;

  before(async () => {
    a = await create("a", lobby);
    b = await create("b", lobby);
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

  for (const format of ["signed", "minimal"] as const) {
    it(`une invitation (${format}) ouvre un vrai lien, depuis un SDP reconstruit`, async () => {
      const [c, d] = await Promise.all([create("c"), create("d")]);
      try {
        await Promise.all([c.join(), d.join()]);
        const offer = await c.createOffer({ format });
        assert.ok(offer.signal.length <= (format === "minimal" ? 100 : 450));
        const accepted = await d.acceptSignal(offer.signal, { allowMinimal: true });
        assert.equal(accepted.kind, "answer");
        if (accepted.kind !== "answer") return;
        const done = await c.acceptSignal(accepted.signal);
        assert.equal(done.kind === "connected" && done.nodeId, d.nodeId);
        const answer = d.request({ to: c.nodeId, type: "PING", body: null });
        c.onRequest.subscribe(({ reply }) => reply("pong"));
        assert.equal(await answer, "pong");
      } finally {
        await Promise.all([c.leave(), d.leave()]);
      }
    });
  }

  it("une offre faite sans connaître le pair s'ouvre avec celui qui y répond", async () => {
    const offer = await transport().createOffer();
    const answer = await transport().acceptOffer("alice", offer.sdp);
    const [mine, theirs] = await Promise.all([offer.complete(answer.sdp, "bob"), answer.link]);
    try {
      assert.equal(mine.remoteId, "bob");
      const received = new Promise<string>((resolve) => theirs.onMessage.subscribe(resolve));
      mine.send("salut");
      assert.equal(await received, "salut");
    } finally {
      mine.close();
      theirs.close();
    }
  });
});
