import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import {
  SeenMessages,
  SenderKeys,
  signEnvelope,
  verifyEnvelope,
} from "../../src/messaging/envelope.js";

describe("Enveloppe signée", () => {
  it("vérifie avec la clé de l'émetteur, même après le passage de relais", async () => {
    const alice = await PlexusIdentity.generate();
    const envelope = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      { n: 1 },
      16,
    );
    const relayed = { ...envelope, hops: [...envelope.hops, "relay"] };
    assert.equal(await verifyEnvelope(relayed, alice.publicKey), true);
  });

  it("rejette un corps, un destinataire ou un type modifiés", async () => {
    const alice = await PlexusIdentity.generate();
    const envelope = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "PAY" },
      { amount: 1 },
      16,
    );
    assert.equal(
      await verifyEnvelope({ ...envelope, body: { amount: 100 } }, alice.publicKey),
      false,
    );
    assert.equal(
      await verifyEnvelope(
        { ...envelope, stamps: { ...envelope.stamps, to: "eve" } },
        alice.publicKey,
      ),
      false,
    );
    assert.equal(
      await verifyEnvelope(
        { ...envelope, stamps: { ...envelope.stamps, type: "OTHER" } },
        alice.publicKey,
      ),
      false,
    );
    assert.equal(
      await verifyEnvelope({ ...envelope, emitAt: Date.now() + 1 }, alice.publicKey),
      false,
    );
  });

  it("un relais ne peut pas émettre au nom d'un autre", async () => {
    const alice = await PlexusIdentity.generate();
    const mallory = await PlexusIdentity.generate();
    const forged = await signEnvelope(
      mallory,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    assert.equal(await verifyEnvelope(forged, alice.publicKey), false);
  });

  it("la clé portée par l'enveloppe n'est retenue que si from en est l'empreinte", async () => {
    const alice = await PlexusIdentity.generate();
    const mallory = await PlexusIdentity.generate();
    const keys = new SenderKeys();
    const genuine = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    assert.deepEqual(await keys.resolve(genuine), alice.publicKey);
    // Mallory signe au nom d'Alice avec sa propre clé : la clé ne correspond pas à `from`.
    const forged = await signEnvelope(
      mallory,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    assert.equal(await keys.resolve(forged), undefined);
  });

  it("SeenMessages détecte un msgId déjà vu et reste borné", () => {
    const seen = new SeenMessages(2);
    assert.equal(seen.markIfNew("a"), true);
    assert.equal(seen.markIfNew("a"), false);
    seen.markIfNew("b");
    seen.markIfNew("c");
    assert.equal(seen.has("a"), false);
    assert.equal(seen.has("c"), true);
  });
});
