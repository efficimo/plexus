import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BeaconEntry } from "../../src/beacon/BeaconProvider.js";
import { MemoryBeacon } from "../../src/beacon/MemoryBeacon.js";

const entry: BeaconEntry = {
  nodeId: "a1b2c3d4",
  userId: "Architecte-Test",
  sdpOffer: "v=0\r\n",
  freeSlots: 5,
  publishedAt: Date.now(),
  publicKey: {},
};

describe("MemoryBeacon", () => {
  it("publish puis list retourne l'entrée", async () => {
    const beacon = new MemoryBeacon();
    await beacon.publish(entry);
    const list = await beacon.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].nodeId, entry.nodeId);
  });

  it("withdraw supprime l'entrée", async () => {
    const beacon = new MemoryBeacon();
    await beacon.publish(entry);
    await beacon.withdraw(entry.nodeId);
    assert.equal((await beacon.list()).length, 0);
  });

  it("reply puis readReplies retourne les réponses", async () => {
    const beacon = new MemoryBeacon();
    await beacon.reply("a1b2c3d4", "sdp-answer-1");
    await beacon.reply("a1b2c3d4", "sdp-answer-2");
    const replies = await beacon.readReplies("a1b2c3d4");
    assert.equal(replies.length, 2);
  });

  it("clearReplies vide la liste", async () => {
    const beacon = new MemoryBeacon();
    await beacon.reply("a1b2c3d4", "sdp-answer-1");
    await beacon.clearReplies("a1b2c3d4");
    assert.equal((await beacon.readReplies("a1b2c3d4")).length, 0);
  });

  it("list vide sans publications", async () => {
    const beacon = new MemoryBeacon();
    assert.deepEqual(await beacon.list(), []);
  });
});
