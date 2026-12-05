import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentityError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import {
  attestHop,
  Fingerprints,
  MAX_AVOID,
  SeenMessages,
  signEnvelope,
  verifyEnvelope,
  verifyHops,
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
    const relay = await PlexusIdentity.generate();
    const relayed = await attestHop(relay, envelope, alice.nodeId);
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
    const keys = new Fingerprints();
    const genuine = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    assert.deepEqual(await keys.senderKey(genuine), alice.publicKey);
    // Mallory signe au nom d'Alice avec sa propre clé : la clé ne correspond pas à `from`.
    const forged = await signEnvelope(
      mallory,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    assert.equal(await keys.senderKey(forged), undefined);
  });

  it("la liste avoid est signée : un relais ne peut pas la retirer", async () => {
    const alice = await PlexusIdentity.generate();
    const envelope = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
      ["mallory", "mallory", "eve"],
    );
    assert.deepEqual(envelope.avoid, ["mallory", "eve"]);
    assert.equal(await verifyEnvelope(envelope, alice.publicKey), true);
    assert.equal(await verifyEnvelope({ ...envelope, avoid: ["eve"] }, alice.publicKey), false);
    const { avoid: _, ...stripped } = envelope;
    assert.equal(await verifyEnvelope(stripped, alice.publicKey), false);
    await assert.rejects(
      signEnvelope(
        alice,
        { from: alice.nodeId, to: "bob", type: "T" },
        null,
        16,
        Array.from({ length: MAX_AVOID + 1 }, (_, i) => `n${i}`),
      ),
      PlexusIdentityError,
    );
  });
});

describe("Attestations de saut", () => {
  async function chain() {
    const [alice, r1, r2] = await Promise.all([1, 2, 3].map(() => PlexusIdentity.generate()));
    const sent = await signEnvelope(
      alice,
      { from: alice.nodeId, to: "bob", type: "HELLO" },
      null,
      16,
    );
    const viaR1 = await attestHop(r1, sent, alice.nodeId);
    const viaR2 = await attestHop(r2, viaR1, r1.nodeId);
    return { alice, r1, r2, sent, viaR1, viaR2 };
  }

  it("reconstitue le chemin vérifié, le dernier relais étant le pair direct", async () => {
    const { alice, r1, r2, sent, viaR2 } = await chain();
    const fingerprints = new Fingerprints();
    assert.deepEqual(await verifyHops(viaR2, r2.nodeId, fingerprints), [r1.nodeId, r2.nodeId]);
    assert.deepEqual(await verifyHops(sent, alice.nodeId, fingerprints), []);
  });

  it("un relais ne peut pas s'effacer : le lien direct le trahit", async () => {
    const { r2, viaR1 } = await chain();
    // R2 transmet sans attester : le dernier de la chaîne est R1, pas le pair direct R2.
    assert.equal(await verifyHops(viaR1, r2.nodeId, new Fingerprints()), undefined);
  });

  it("rejette une chaîne tronquée, falsifiée ou incohérente", async () => {
    const { r2, viaR2 } = await chain();
    const fingerprints = new Fingerprints();
    // R2 retire l'attestation de R1 : la sienne déclare avoir reçu de R1, pas de l'émetteur.
    const truncated = { ...viaR2, hops: viaR2.hops.slice(1) };
    assert.equal(await verifyHops(truncated, r2.nodeId, fingerprints), undefined);
    // Attestation de R1 modifiée : sa signature et celle de R2, chaînée, ne tiennent plus.
    const forged = {
      ...viaR2,
      hops: [{ ...viaR2.hops[0], from: "someone" }, viaR2.hops[1]],
    };
    assert.equal(await verifyHops(forged, r2.nodeId, fingerprints), undefined);
    // Un autre nœud se fait passer pour R1 avec sa propre clé.
    const impostor = await PlexusIdentity.generate();
    const swapped = {
      ...viaR2,
      hops: [{ ...viaR2.hops[0], publicKey: impostor.publicKey }, viaR2.hops[1]],
    };
    assert.equal(await verifyHops(swapped, r2.nodeId, fingerprints), undefined);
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
