import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SignalMessage } from "../../src/beacon/BeaconProvider.js";
import { MemoryBeacon } from "../../src/beacon/MemoryBeacon.js";
import type { PlexusUser } from "../../src/identity/user.js";

const key = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
/** Opaque pour le lobby : seuls les nœuds vérifient l'utilisateur. */
const user = {} as PlexusUser;
const presence = {
  nodeId: "a",
  instanceId: "i",
  user,
  freeSlots: 5,
  publishedAt: 0,
  publicKey: key,
  signature: "sig",
};
const signal = (to: string): SignalMessage => ({
  from: "a",
  fromInstanceId: "i",
  fromUser: user,
  to,
  sessionId: crypto.randomUUID(),
  kind: "offer",
  sdp: "v=0",
  sentAt: 0,
  publicKey: key,
  signature: "sig",
});

describe("MemoryBeacon", () => {
  it("announce puis list retourne la présence ; withdraw la retire", async () => {
    const beacon = new MemoryBeacon();
    await beacon.announce(presence);
    assert.deepEqual(await beacon.list(), [presence]);
    await beacon.withdraw("a");
    assert.deepEqual(await beacon.list(), []);
  });

  it("drainSignals retourne puis vide la boîte du destinataire", async () => {
    const beacon = new MemoryBeacon();
    await beacon.signal(signal("b"));
    await beacon.signal(signal("b"));
    await beacon.signal(signal("c"));
    assert.equal((await beacon.drainSignals("b")).length, 2);
    assert.deepEqual(await beacon.drainSignals("b"), []);
    assert.equal((await beacon.drainSignals("c")).length, 1);
  });
});
