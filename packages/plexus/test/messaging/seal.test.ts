import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { openEnvelope, signEnvelope, verifyEnvelope } from "../../src/messaging/envelope.js";
import type { Plexus } from "../../src/Plexus.js";
import type { PlexusConfig } from "../../src/types.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "../helpers.js";

async function sealed(from: PlexusIdentity, to: PlexusIdentity, body: unknown, type = "SECRET") {
  return signEnvelope(from, { from: from.nodeId, to: to.nodeId, type }, body, 16, [], to.publicKey);
}

describe("Corps chiffré de bout en bout", () => {
  it("seul le destinataire lit le corps ; l'enveloppe n'en garde aucune trace en clair", async () => {
    const [alice, bob, eve] = await Promise.all([1, 2, 3].map(() => PlexusIdentity.generate()));
    const envelope = await sealed(alice, bob, { text: "rendez-vous à minuit" });
    assert.equal(envelope.body, undefined);
    assert.ok(envelope.sealed);
    assert.equal(JSON.stringify(envelope).includes("minuit"), false);
    assert.equal(await verifyEnvelope(envelope, alice.publicKey), true);
    assert.deepEqual(await openEnvelope(bob, envelope), { text: "rendez-vous à minuit" });
    await assert.rejects(openEnvelope(eve, envelope));
  });

  it("préserve un corps absent ou nul", async () => {
    const [alice, bob] = await Promise.all([1, 2].map(() => PlexusIdentity.generate()));
    assert.equal(await openEnvelope(bob, await sealed(alice, bob, undefined)), undefined);
    assert.equal(await openEnvelope(bob, await sealed(alice, bob, null)), null);
  });

  it("un corps chiffré ne se recolle pas dans un autre message", async () => {
    const [alice, bob, mallory] = await Promise.all([1, 2, 3].map(() => PlexusIdentity.generate()));
    const genuine = await sealed(alice, bob, { amount: 1 });
    // En-tête modifié : l'en-tête est la donnée associée du chiffrement.
    const retyped = { ...genuine, stamps: { ...genuine.stamps, type: "OTHER" } };
    await assert.rejects(openEnvelope(bob, retyped));
    // Mallory reprend le corps chiffré d'Alice sous sa propre signature : Bob ne le déchiffre pas.
    const stolen = await sealed(mallory, bob, null);
    await assert.rejects(openEnvelope(bob, { ...stolen, sealed: genuine.sealed }));
    // Corps altéré en route : signature et étiquette AES-GCM le détectent.
    const sealedBody = genuine.sealed as NonNullable<typeof genuine.sealed>;
    const flipped = sealedBody.ct.startsWith("A") ? "B" : "A"; // toujours un octet différent
    const altered = {
      ...genuine,
      sealed: { ...sealedBody, ct: `${flipped}${sealedBody.ct.slice(1)}` },
    };
    assert.equal(await verifyEnvelope(altered, alice.publicKey), false);
  });
});

describe("Chiffrement dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  /** Chaîne A — B — C : C n'est joignable que par B. */
  async function chain(extra: Partial<PlexusConfig> = {}) {
    const ids = await Promise.all([1, 2, 3].map(() => PlexusIdentity.generate()));
    const allowed = (i: number) => (peer: { nodeId: string }) =>
      [ids[i - 1], ids[i + 1]].some((id) => id?.nodeId === peer.nodeId);
    return Promise.all(
      ["a", "b", "c"].map((label, i) =>
        mesh.create(label, { identity: ids[i], acceptPeer: allowed(i), ...extra }),
      ),
    );
  }

  /** Trames reçues par `node`, telles qu'elles arrivent du réseau. */
  function spy(node: Plexus): string[] {
    const frames: string[] = [];
    const target = node as unknown as { receive(from: string, data: string): Promise<void> };
    const receive = target.receive.bind(node);
    target.receive = (from, data) => {
      frames.push(data);
      return receive(from, data);
    };
    return frames;
  }

  it("un relais ne lit ni le message, ni la requête, ni la réponse", async () => {
    const [a, b, c] = await chain();
    const relayed = spy(b);
    const received: unknown[] = [];
    c.onMessageReceived.subscribe(({ body }) => received.push(body));
    c.onRequest.subscribe(({ body, reply }) => reply({ answer: `réponse-${body}` }));
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(() => routeTo(a, c)?.state === "routed", { label: "route A → C" });

    await a.send({ to: c.nodeId, type: "NOTE", body: "secret-du-message" });
    assert.deepEqual(await a.request({ to: c.nodeId, type: "ASK", body: "secret-de-la-requete" }), {
      answer: "réponse-secret-de-la-requete",
    });
    await waitFor(() => received.length === 1, { label: "livraison" });
    assert.deepEqual(received, ["secret-du-message"]);
    const seen = relayed.join("\n");
    assert.ok(seen.includes('"sealed"'), "le relais a bien vu passer les messages");
    assert.equal(seen.includes("secret-"), false);
  });

  it("un message envoyé avant toute route est chiffré une fois la clé connue", async () => {
    const [a, b, c] = await chain({ pendingTtlMs: 3_000 });
    const relayed = spy(b);
    const received: unknown[] = [];
    c.onMessageReceived.subscribe(({ body }) => received.push(body));
    await Promise.all([a.join(), b.join()]);
    const sent = a.send({ to: c.nodeId, type: "EARLY", body: "secret-en-attente" });
    await c.join();
    await sent;
    await waitFor(() => received.length === 1, { label: "livraison différée" });
    assert.deepEqual(received, ["secret-en-attente"]);
    assert.equal(relayed.join("\n").includes("secret-"), false);
  });

  it("un message adressé en clair est refusé", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b");
    await a.join();
    await b.join();
    await waitFor(() => connectedIds(b).length === 1, { label: "connexion" });
    const received: unknown[] = [];
    const dropped: string[] = [];
    b.onMessageReceived.subscribe(({ body }) => received.push(body));
    b.onMessageDropped.subscribe(({ reason }) => dropped.push(reason));

    const plain = await signEnvelope(
      a.identity,
      { from: a.nodeId, to: b.nodeId, type: "PLAIN" },
      "en clair",
      16,
    );
    const target = b as unknown as { receive(from: string, data: string): Promise<void> };
    await target.receive(a.nodeId, JSON.stringify(plain));
    assert.deepEqual(received, []);
    assert.deepEqual(dropped, ["badPayload"]);
  });
});
