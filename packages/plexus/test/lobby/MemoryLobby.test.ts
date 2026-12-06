import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlexusUser } from "../../src/identity/user.js";
import type { AddressedSignal } from "../../src/lobby/Lobby.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";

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
const signal = (to: string): AddressedSignal => ({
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

describe("MemoryLobby", () => {
  it("announce puis list retourne la présence ; withdraw la retire", async () => {
    const lobby = new MemoryLobby();
    await lobby.announce(presence);
    assert.deepEqual(await lobby.list(), [presence]);
    await lobby.withdraw("a");
    assert.deepEqual(await lobby.list(), []);
  });

  it("drainSignals retourne puis vide la boîte du destinataire", async () => {
    const lobby = new MemoryLobby();
    await lobby.signal(signal("b"));
    await lobby.signal(signal("b"));
    await lobby.signal(signal("c"));
    assert.equal((await lobby.drainSignals("b")).length, 2);
    assert.deepEqual(await lobby.drainSignals("b"), []);
    assert.equal((await lobby.drainSignals("c")).length, 1);
  });
});
