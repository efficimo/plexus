import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlexusUser } from "../../src/identity/user.js";
import type { AddressedSignal, Lobby, PresenceEntry } from "../../src/lobby/Lobby.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { MultiLobby } from "../../src/lobby/MultiLobby.js";

const key = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
const user = {} as PlexusUser;
const presence = (nodeId: string, publishedAt: number): PresenceEntry => ({
  nodeId,
  instanceId: "i",
  user,
  freeSlots: 5,
  publishedAt,
  publicKey: key,
  signature: "sig",
});
const signal = (to: string, sessionId: string): AddressedSignal => ({
  from: "a",
  fromInstanceId: "i",
  fromUser: user,
  to,
  sessionId,
  kind: "offer",
  sdp: "v=0",
  sentAt: 0,
  publicKey: key,
  signature: "sig",
});

/** Lobby dont chaque opération échoue. */
const broken = (): Lobby => {
  const fail = () => Promise.reject(new Error("down"));
  return { announce: fail, withdraw: fail, list: fail, signal: fail, drainSignals: fail };
};

describe("MultiLobby", () => {
  it("garde une présence par nœud, la plus récente", async () => {
    const first = MemoryLobby.create();
    const second = MemoryLobby.create();
    await first.announce(presence("a", 1));
    await second.announce(presence("a", 2));
    await second.announce(presence("b", 1));
    const multi = MultiLobby.create([first, second]);
    const entries = await multi.list();
    assert.deepEqual(entries.map((entry) => [entry.nodeId, entry.publishedAt]).sort(), [
      ["a", 2],
      ["b", 1],
    ]);
  });

  it("publie partout et dédoublonne les signaux relevés", async () => {
    const first = MemoryLobby.create();
    const second = MemoryLobby.create();
    const multi = MultiLobby.create([first, second]);
    await multi.signal(signal("b", "s1"));
    await second.signal(signal("b", "s2"));
    const drained = await multi.drainSignals("b");
    assert.deepEqual(drained.map((message) => message.sessionId).sort(), ["s1", "s2"]);
    assert.deepEqual(await first.drainSignals("b"), []);
  });

  it("tolère un lobby en panne et le signale sur errors", async () => {
    const working = MemoryLobby.create();
    const multi = MultiLobby.create([working, broken()], { discoveryIntervalMs: 50 });
    assert.deepEqual(multi.intervals, { discoveryIntervalMs: 50 });
    const errors: unknown[] = [];
    multi.errors.subscribe((error) => errors.push(error));
    await multi.announce(presence("a", 1));
    assert.equal((await working.list()).length, 1);
    assert.equal(errors.length, 1);
  });

  it("échoue si tous les lobbys échouent", async () => {
    const multi = MultiLobby.create([broken(), broken()]);
    await assert.rejects(multi.list(), AggregateError);
    assert.throws(() => MultiLobby.create([]), TypeError);
  });
});
