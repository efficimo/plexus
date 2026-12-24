import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PlexusStateError } from "../../src/errors.js";
import { fromBase64Url, toBase64Url } from "../../src/identity/encoding.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { Plexus } from "../../src/Plexus.js";
import { inspectSignal } from "../../src/signaling/invitation.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import type { PlexusConfig, SessionSettled } from "../../src/types.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "../helpers.js";

/** Ce que l'application ferait : écrire le signal dans une URL ou un QR code, puis le relire. */
const carry = (signal: Uint8Array): Uint8Array => fromBase64Url(toBase64Url(signal));
/** Le même signal, un octet changé. */
const tamper = (signal: Uint8Array, at: number): Uint8Array => {
  const copy = signal.slice();
  copy[at] = (copy[at] as number) ^ 1;
  return copy;
};

/** Des nœuds sans lobby : seuls les signaux remis par l'application peuvent les relier. */
async function isolated(count: number, overrides: Partial<PlexusConfig> = {}) {
  const w = memoryMesh(overrides);
  const nodes: Plexus[] = [];
  for (let i = 0; i < count; i++) {
    nodes.push(await w.create(String.fromCharCode(97 + i), { lobby: undefined }));
  }
  await Promise.all(nodes.map((node) => node.join()));
  return { w, nodes };
}

/** Relie `from` à `to` par une offre que l'application porte dans les deux sens. */
async function link(from: Plexus, to: Plexus): Promise<void> {
  const offer = await from.createOffer();
  const accepted = await to.acceptSignal(carry(offer.signal));
  assert.equal(accepted.kind, "answer");
  if (accepted.kind !== "answer") return;
  const done = await from.acceptSignal(carry(accepted.signal));
  assert.deepEqual(done, { kind: "connected", sessionId: offer.sessionId, nodeId: to.nodeId });
}

function settled(node: Plexus): SessionSettled[] {
  const events: SessionSettled[] = [];
  node.onSessionSettled.subscribe((event) => events.push(event));
  return events;
}

describe("Signaux portés par l'application", () => {
  let teardown: () => Promise<void> = async () => {};
  afterEach(async () => {
    await teardown();
    teardown = async () => {};
  });

  it("une offre et sa réponse, portées par l'application, relient deux nœuds sans lobby", async () => {
    const { w, nodes } = await isolated(2);
    teardown = w.teardown;
    const [a, b] = nodes as [Plexus, Plexus];
    const onA = settled(a);
    const onB = settled(b);

    const offer = await a.createOffer({ ttlMs: 60_000 });
    const info = await inspectSignal(carry(offer.signal));
    assert.ok(info.kind === "offer" && info.format === "signed");
    assert.equal(info.from.nodeId, a.nodeId);
    assert.equal(info.from.metadata.name, "user-a");
    assert.equal(info.expiresAt, offer.expiresAt);
    // Tant que personne n'y a répondu, l'offre n'occupe pas d'emplacement.
    assert.equal(a.capacity.getValue().freeSlots, a.capacity.getValue().maxDirect);

    const accepted = await b.acceptSignal(carry(offer.signal));
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") return;
    assert.equal(accepted.from?.nodeId, a.nodeId);
    assert.equal(accepted.from?.metadata.name, "user-a");

    assert.deepEqual(await a.acceptSignal(carry(accepted.signal)), {
      kind: "connected",
      sessionId: offer.sessionId,
      nodeId: b.nodeId,
    });
    await waitFor(() => routeTo(b, a)?.state === "connected", { label: "lien vu de b" });
    assert.deepEqual(onA, [{ sessionId: offer.sessionId, nodeId: b.nodeId }]);
    assert.deepEqual(onB, [{ sessionId: offer.sessionId, nodeId: a.nodeId }]);

    // Une offre ne sert qu'une fois.
    await assert.rejects(a.acceptSignal(carry(accepted.signal)), /No pending offer/);
  });

  it("un nœud joint par lien découvre le reste du maillage et s'y relie directement", async () => {
    const { w, nodes } = await isolated(3);
    teardown = w.teardown;
    const [a, b, c] = nodes as [Plexus, Plexus, Plexus];
    await link(a, b);
    await link(c, b);
    // a et c ne se sont jamais échangé de signal par l'application : le maillage les relie.
    await waitFor(
      () => routeTo(a, c)?.state === "connected" && routeTo(c, a)?.state === "connected",
      { label: "lien direct a — c" },
    );
    assert.deepEqual(connectedIds(a), [b.nodeId, c.nodeId].sort());
  });

  it("une offre expirée est refusée, et sa session prend fin", async () => {
    const { w, nodes } = await isolated(2);
    teardown = w.teardown;
    const [a, b] = nodes as [Plexus, Plexus];
    const onA = settled(a);
    const offer = await a.createOffer({ ttlMs: 50 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await assert.rejects(b.acceptSignal(carry(offer.signal)), /Expired signal/);
    await waitFor(() => onA.length === 1, { label: "fin de l'offre" });
    assert.deepEqual(onA, [{ sessionId: offer.sessionId, reason: "offer expired" }]);
  });

  it("un signal modifié en route est rejeté", async () => {
    const { w, nodes } = await isolated(2);
    teardown = w.teardown;
    const [a, b] = nodes as [Plexus, Plexus];
    const offer = await a.createOffer();
    // Session, échéance, clé, profil, signature : tout est couvert.
    for (const at of [5, 38, 45, 200, offer.signal.length - 1]) {
      await assert.rejects(
        b.acceptSignal(tamper(offer.signal, at)),
        /unauthenticated|Malformed signal/,
        `octet ${at}`,
      );
    }
    await assert.rejects(b.acceptSignal(offer.signal.slice(0, -1)), /Malformed signal/);
    await assert.rejects(b.acceptSignal(new Uint8Array()), /Malformed signal/);
    await assert.rejects(b.acceptSignal({ kind: "offer" } as never), /Malformed signal/);
    await assert.rejects(a.acceptSignal(carry(offer.signal)), /not addressed to this node/);
  });

  it("une réponse ne vaut que pour l'auteur de l'offre", async () => {
    const { w, nodes } = await isolated(3);
    teardown = w.teardown;
    const [a, b, c] = nodes as [Plexus, Plexus, Plexus];
    const accepted = await b.acceptSignal(carry((await a.createOffer()).signal));
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") return;
    await assert.rejects(c.acceptSignal(carry(accepted.signal)), /unauthenticated/);
  });

  it("acceptPeer s'applique des deux côtés", async () => {
    const w = memoryMesh();
    teardown = w.teardown;
    const a = await w.create("a", { lobby: undefined, acceptPeer: () => false });
    const b = await w.create("b", { lobby: undefined });
    const c = await w.create("c", { lobby: undefined, acceptPeer: () => false });
    await Promise.all([a.join(), b.join(), c.join()]);

    // c refuse l'offre de b : rien à lui rapporter.
    await assert.rejects(c.acceptSignal(carry((await b.createOffer()).signal)), /Offer refused/);

    // a refuse la réponse de b ; l'offre reste en attente d'une autre réponse.
    const offer = await a.createOffer();
    const accepted = await b.acceptSignal(carry(offer.signal));
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") return;
    await assert.rejects(a.acceptSignal(carry(accepted.signal)), /refused/);
    assert.equal(a.cancelOffer(offer.sessionId), true);
  });

  it("cancelOffer abandonne l'offre ; sa réponse n'ouvre plus rien", async () => {
    const { w, nodes } = await isolated(2);
    teardown = w.teardown;
    const [a, b] = nodes as [Plexus, Plexus];
    const onA = settled(a);
    const offer = await a.createOffer();
    const accepted = await b.acceptSignal(carry(offer.signal));
    assert.equal(a.cancelOffer(offer.sessionId), true);
    assert.equal(a.cancelOffer(offer.sessionId), false);
    assert.deepEqual(onA, [{ sessionId: offer.sessionId, reason: "cancelled" }]);
    if (accepted.kind !== "answer") return;
    await assert.rejects(a.acceptSignal(carry(accepted.signal)), /No pending offer/);
  });

  it("les offres en attente sont bornées, leur durée aussi", async () => {
    const { w, nodes } = await isolated(1);
    teardown = w.teardown;
    const [a] = nodes as [Plexus];
    await assert.rejects(a.createOffer({ ttlMs: 0 }), RangeError);
    await assert.rejects(a.createOffer({ ttlMs: 2 * 60 * 60_000 }), RangeError);
    const offers = await Promise.all(Array.from({ length: 8 }, () => a.createOffer()));
    await assert.rejects(a.createOffer(), PlexusStateError);
    a.cancelOffer(offers[0]?.sessionId ?? "");
    await a.createOffer();
  });
});

describe("Mesh : createOffer et acceptSignal", () => {
  it("chaque côté obtient son pair quand le lien s'ouvre", async () => {
    const network = new MemoryNetwork();
    const connect = async (name: string) => {
      const node = await PlexusIdentity.generate();
      return Plexus.connect({
        profile: { name },
        identity: { store: "memory", node },
        transport: new MemoryTransport(network, node.nodeId),
        tabs: "independent",
      });
    };
    const alice = await connect("alice");
    const bob = await connect("bob");
    try {
      const offer = await alice.createOffer();
      const accepted = await bob.acceptSignal(carry(offer.signal));
      assert.equal(accepted.kind, "answer");
      if (accepted.kind !== "answer") return;
      assert.equal(accepted.from?.metadata.name, "alice");
      const done = await alice.acceptSignal(carry(accepted.signal));
      assert.equal(done.kind, "connected");
      assert.equal(done.kind === "connected" && done.peer.nodeId, bob.me.nodeId);
      assert.equal((await offer.peer).nodeId, bob.me.nodeId);
      assert.equal((await accepted.peer).nodeId, alice.me.nodeId);

      const cancelled = await alice.createOffer();
      assert.equal(await cancelled.cancel(), true);
      await assert.rejects(cancelled.peer, /cancelled/);
    } finally {
      await bob.close();
      await alice.close();
    }
  });
});
