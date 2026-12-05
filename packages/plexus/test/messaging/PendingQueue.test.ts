import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PendingQueue } from "../../src/messaging/PendingQueue.js";
import type { PlexusEnvelope } from "../../src/types.js";

function makeEnvelope(to: string): PlexusEnvelope {
  return {
    msgId: crypto.randomUUID(),
    maxHops: 16,
    hops: ["nodeA"],
    emitAt: Date.now(),
    stamps: { from: "nodeA", to, type: "TEST" },
    body: {},
    publicKey: { kty: "EC", crv: "P-256", x: "x", y: "y" },
    signature: "sig",
  };
}

const noop = { resolve() {}, reject() {} };

describe("PendingQueue", () => {
  it("enqueue puis drain retourne le message", () => {
    const q = new PendingQueue();
    const env = makeEnvelope("nodeB");
    q.enqueue(env, noop);
    const drained = q.drain("nodeB");
    assert.equal(drained.length, 1);
    assert.equal(drained[0].envelope.msgId, env.msgId);
    assert.deepEqual(q.drain("nodeB"), []);
  });

  it("évince le plus ancien quand la file est pleine et le retourne", () => {
    const q = new PendingQueue(2);
    const [e1, e2, e3] = [1, 2, 3].map(() => makeEnvelope("nodeB"));
    q.enqueue(e1, noop);
    q.enqueue(e2, noop);
    assert.equal(q.enqueue(e3, noop)?.envelope.msgId, e1.msgId);
    assert.deepEqual(
      q.drain("nodeB").map((message) => message.envelope.msgId),
      [e2.msgId, e3.msgId],
    );
  });

  it("expire les messages trop anciens, toutes destinations confondues", () => {
    let now = 0;
    const q = new PendingQueue(50, () => now);
    q.enqueue(makeEnvelope("b"), noop);
    now = 500;
    const fresh = makeEnvelope("c");
    q.enqueue(fresh, noop);
    now = 1_200;
    assert.equal(q.expire(1_000).length, 1);
    assert.deepEqual(q.destinations(), ["c"]);
    assert.equal(q.size("c"), 1);
  });
});
