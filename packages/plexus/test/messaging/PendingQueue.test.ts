import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PendingQueue } from "../../src/messaging/PendingQueue.js";
import type { PlexusEnvelope } from "../../src/types.js";

function makeEnvelope(to: string): PlexusEnvelope {
  return {
    msgId: crypto.randomUUID(),
    maxHops: 15,
    hops: ["nodeA"],
    emitAt: Date.now(),
    stamps: { from: "nodeA", to, type: "TEST" },
    body: {},
  };
}

describe("PendingQueue", () => {
  it("enqueue puis drain retourne le message", () => {
    const q = new PendingQueue();
    const env = makeEnvelope("nodeB");
    q.enqueue(env);
    const drained = q.drain("nodeB");
    assert.equal(drained.length, 1);
    assert.equal(drained[0].envelope.msgId, env.msgId);
  });

  it("drain d'une destination vide retourne []", () => {
    const q = new PendingQueue();
    assert.deepEqual(q.drain("unknown"), []);
  });

  it("éviction FIFO quand maxSize atteint", () => {
    const q = new PendingQueue(2);
    const e1 = makeEnvelope("nodeB");
    const e2 = makeEnvelope("nodeB");
    const e3 = makeEnvelope("nodeB");
    q.enqueue(e1);
    q.enqueue(e2);
    q.enqueue(e3);
    const drained = q.drain("nodeB");
    assert.equal(drained.length, 2);
    assert.equal(drained[0].envelope.msgId, e2.msgId); // e1 évincé
  });
});
