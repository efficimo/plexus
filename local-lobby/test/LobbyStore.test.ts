import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LobbyStore, type SignalMessage } from "../src/LobbyStore.js";

const presence = (nodeId: string) => ({
  nodeId,
  instanceId: "i",
  userId: nodeId,
  freeSlots: 4,
  publishedAt: 0,
  publicKey: {},
  signature: "s",
});
const signal = (to: string, sessionId: string): SignalMessage => ({
  from: "a",
  fromInstanceId: "i",
  fromUserId: "A",
  to,
  sessionId,
  kind: "offer",
  sdp: "sdp",
  sentAt: 0,
  publicKey: {},
  signature: "s",
});

describe("LobbyStore", () => {
  it("liste les présences annoncées et oublie celles retirées", () => {
    const store = new LobbyStore();
    store.announce(presence("a"));
    store.announce(presence("b"));
    store.withdraw("a");
    assert.deepEqual(
      store.list().map((entry) => entry.nodeId),
      ["b"],
    );
  });

  it("expire une présence non rafraîchie", () => {
    let now = 0;
    const store = new LobbyStore({ presenceTtlMs: 1_000, now: () => now });
    store.announce(presence("a"));
    now = 500;
    store.announce(presence("b"));
    now = 1_200;
    assert.deepEqual(
      store.list().map((entry) => entry.nodeId),
      ["b"],
    );
  });

  it("drainSignals retourne puis supprime les signaux du destinataire seulement", () => {
    const store = new LobbyStore();
    store.signal(signal("b", "s1"));
    store.signal(signal("b", "s2"));
    store.signal(signal("c", "s3"));
    assert.deepEqual(
      store.drainSignals("b").map((message) => message.sessionId),
      ["s1", "s2"],
    );
    assert.deepEqual(store.drainSignals("b"), []);
    assert.equal(store.drainSignals("c").length, 1);
  });

  it("ignore les signaux trop anciens", () => {
    let now = 0;
    const store = new LobbyStore({ signalTtlMs: 1_000, now: () => now });
    store.signal(signal("b", "old"));
    now = 900;
    store.signal(signal("b", "fresh"));
    now = 1_500;
    assert.deepEqual(
      store.drainSignals("b").map((message) => message.sessionId),
      ["fresh"],
    );
  });
});
