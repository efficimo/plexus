import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import type { Plexus } from "../../src/Plexus.js";
import {
  encodeMinimalAnswer,
  encodeMinimalOffer,
  inspectSignal,
} from "../../src/signaling/invitation.js";
import { MemoryTransport } from "../../src/transport/MemoryTransport.js";
import type { PeerLink } from "../../src/transport/PeerTransport.js";
import type { PeerCandidate, PlexusConfig, SessionSettled } from "../../src/types.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

const MINIMAL = { format: "minimal" } as const;
const ALLOW = { allowMinimal: true } as const;

function settled(node: Plexus): SessionSettled[] {
  const events: SessionSettled[] = [];
  node.onSessionSettled.subscribe((event) => events.push(event));
  return events;
}

describe("Invitation minimale", () => {
  let w: ReturnType<typeof memoryMesh>;
  afterEach(() => w.teardown());

  async function pair(a: Partial<PlexusConfig> = {}, b: Partial<PlexusConfig> = {}) {
    w = memoryMesh({ lobby: undefined });
    const nodes = [await w.create("a", a), await w.create("b", b)] as const;
    await Promise.all(nodes.map((node) => node.join()));
    return nodes;
  }

  async function answerTo(node: Plexus, signal: Uint8Array) {
    const accepted = await node.acceptSignal(signal, ALLOW);
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") throw new Error("unreachable");
    return accepted;
  }

  it("le lien s'ouvre, puis chacun reconnaît l'autre", async () => {
    const asked: PeerCandidate[] = [];
    const accept = (peer: PeerCandidate) => {
      asked.push(peer);
      return true;
    };
    const [a, b] = await pair({ acceptPeer: accept }, { acceptPeer: accept });
    const [onA, onB] = [settled(a), settled(b)];
    const offer = await a.createOffer({ ...MINIMAL, label: "Zoé 🎲" });
    assert.deepEqual(await inspectSignal(offer.signal), {
      kind: "offer",
      format: "minimal",
      label: "Zoé 🎲",
    });
    const accepted = await answerTo(b, offer.signal);
    assert.equal(accepted.from, undefined);
    assert.equal(accepted.label, "Zoé 🎲");
    assert.ok(asked.length === 0, "personne n'est connu avant l'ouverture");

    assert.deepEqual(await a.acceptSignal(accepted.signal), {
      kind: "connected",
      sessionId: offer.sessionId,
      nodeId: b.nodeId,
    });
    await waitFor(() => connectedIds(b).length === 1, { label: "lien vu de b" });
    assert.deepEqual(asked.map((peer) => peer.metadata.name).sort(), ["user-a", "user-b"]);
    assert.deepEqual(onA, [{ sessionId: offer.sessionId, nodeId: b.nodeId }]);
    assert.deepEqual(onB, [{ sessionId: accepted.sessionId, nodeId: a.nodeId }]);

    const received: unknown[] = [];
    b.onMessageReceived.subscribe(({ body }) => received.push(body));
    await a.send({ to: b.nodeId, type: "HELLO", body: "salut" });
    await waitFor(() => received.length === 1, { label: "message" });

    // Une offre ne sert qu'une fois.
    await assert.rejects(a.acceptSignal(accepted.signal), /No pending offer/);
  });

  it("refusée sans allowMinimal ; un nœud n'accepte pas sa propre offre", async () => {
    const [a, b] = await pair();
    const offer = await a.createOffer(MINIMAL);
    await assert.rejects(b.acceptSignal(offer.signal), /allowMinimal/);
    await assert.rejects(a.acceptSignal(offer.signal, ALLOW), /not addressed to this node/);
  });

  it("celui qui offre refuse le pair : aucun des deux n'est relié", async () => {
    const [a, b] = await pair({ acceptPeer: () => false });
    const onB = settled(b);
    const offer = await a.createOffer(MINIMAL);
    const accepted = await answerTo(b, offer.signal);
    await assert.rejects(a.acceptSignal(accepted.signal), /refused/);
    await waitFor(() => onB.length === 1, { label: "échec vu de b" });
    assert.match(onB[0]?.reason ?? "", /refused/);
    assert.deepEqual([connectedIds(a), connectedIds(b)], [[], []]);
  });

  it("celui qui répond refuse le pair : aucun des deux n'est relié", async () => {
    const [a, b] = await pair({}, { acceptPeer: () => false });
    const offer = await a.createOffer(MINIMAL);
    const accepted = await answerTo(b, offer.signal);
    await assert.rejects(a.acceptSignal(accepted.signal), /refused/);
    assert.deepEqual([connectedIds(a), connectedIds(b)], [[], []]);
    assert.equal(a.capacity.getValue().freeSlots, a.capacity.getValue().maxDirect);
  });

  it("un intermédiaire ne peut pas faire suivre l'identité d'un autre", async () => {
    const [a, b] = await pair();
    // Mallory ouvre un lien avec chacun, sous ses propres paramètres, et relaie les trames.
    const mallory = new MemoryTransport(w.network, "mallory");
    const offer = await a.createOffer(MINIMAL);
    const forged = await mallory.createOffer();
    const forgedOffer = encodeMinimalOffer(forged.sdp);
    const fromBob = await answerTo(b, forgedOffer);
    const token = new TextDecoder().decode(offer.signal.slice(3));
    const toAlice = await mallory.acceptOffer(undefined, token);
    const relay = (from: PeerLink, to: PeerLink) =>
      from.onMessage.subscribe((data) => to.send(data));
    const opening = a.acceptSignal(await encodeMinimalAnswer(offer.signal, toAlice.sdp));
    const [withAlice, withBob] = await Promise.all([
      toAlice.link,
      forged.complete(new TextDecoder().decode(fromBob.signal.slice(6))),
    ]);
    relay(withAlice, withBob);
    relay(withBob, withAlice);
    await assert.rejects(opening, /unauthenticated link/);
    assert.deepEqual([connectedIds(a), connectedIds(b)], [[], []]);
  });

  it("un pair muet, ou qui envoie autre chose, n'entre pas", async () => {
    const [a] = await pair({ connectTimeoutMs: 100 });
    const stranger = new MemoryTransport(w.network, "stranger");
    for (const frame of [undefined, "{}", "pas du JSON", JSON.stringify({ link: "ready" })]) {
      const offer = await a.createOffer(MINIMAL);
      const token = new TextDecoder().decode(offer.signal.slice(3));
      const answer = await stranger.acceptOffer(undefined, token);
      const opening = a.acceptSignal(await encodeMinimalAnswer(offer.signal, answer.sdp));
      const link = await answer.link;
      if (frame !== undefined) link.send(frame);
      await assert.rejects(opening, /Unexpected frame|left before/);
    }
    assert.deepEqual(connectedIds(a), []);
  });

  it("un format ne répond pas à l'autre", async () => {
    const [a, b] = await pair();
    const minimal = await answerTo(b, (await a.createOffer(MINIMAL)).signal);
    // La réponse minimale désigne une offre que ce nœud n'a pas faite.
    await assert.rejects(b.acceptSignal(minimal.signal), /No pending offer/);
    await a.createOffer();
    const other = await encodeMinimalAnswer((await a.createOffer()).signal, "jeton");
    await assert.rejects(a.acceptSignal(other), /No pending offer/);
  });

  it("le nom est borné en octets, et sans caractère de contrôle", async () => {
    const [a] = await pair();
    await assert.rejects(a.createOffer({ ...MINIMAL, label: "é".repeat(11) }), RangeError);
    await assert.rejects(a.createOffer({ ...MINIMAL, label: "a\nb" }), TypeError);
    await assert.rejects(a.createOffer({ ...MINIMAL, label: "\u202eabc" }), TypeError);
    await assert.rejects(a.createOffer({ label: "Zoé" }), TypeError);
    // Une offre qui échoue ne laisse pas de session derrière elle.
    for (let i = 0; i < 8; i++) await a.createOffer({ ...MINIMAL, label: "é".repeat(10) });
  });

  it("expire chez celui qui l'a faite", async () => {
    const [a, b] = await pair();
    const onA = settled(a);
    const offer = await a.createOffer({ ...MINIMAL, ttlMs: 50 });
    const accepted = await answerTo(b, offer.signal);
    await waitFor(() => onA.length === 1, { label: "fin de l'offre" });
    assert.deepEqual(onA, [{ sessionId: offer.sessionId, reason: "offer expired" }]);
    await assert.rejects(a.acceptSignal(accepted.signal), /No pending offer/);
  });
});

describe("Taille des invitations", () => {
  const uuid = "ad55b861-6254-4014-82f9-c5e8e4aa0951";
  const sdp = (ufrag: string, pwd: string) =>
    [
      "v=0",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      `a=candidate:1 1 udp 2113937151 ${uuid}.local 45113 typ host`,
      "a=candidate:2 1 udp 1677729535 203.0.113.9 45113 typ srflx raddr 0.0.0.0 rport 0",
      `a=ice-ufrag:${ufrag}`,
      `a=ice-pwd:${pwd}`,
      `a=fingerprint:sha-256 ${Array(32).fill("AB").join(":")}`,
      "a=setup:actpass",
      "a=mid:0",
      "a=sctp-port:5000",
      "a=max-message-size:262144",
      "",
    ].join("\r\n");

  it("une offre minimale tient en 100 octets, nom compris", () => {
    const chrome = sdp("rymO", "16NvIdBTixS0tHPW8m8zl/+a");
    const firefox = sdp("a1b2c3d4", "00112233445566778899aabbccddeeff");
    const label = "é".repeat(10);
    assert.equal(encodeMinimalOffer(chrome).length, 85);
    assert.equal(encodeMinimalOffer(chrome, label).length, 98);
    assert.equal(encodeMinimalOffer(firefox).length, 84);
    assert.equal(encodeMinimalOffer(firefox, label).length, 97);
  });

  it("une offre signée reste sous 450 octets avec un profil court", async () => {
    const { encodeSigned } = await import("../../src/signaling/invitation.js");
    const [node, user] = [await PlexusIdentity.generate(), await PlexusIdentity.generate()];
    const signal = await encodeSigned(
      {
        kind: "offer",
        sessionId: uuid,
        instanceId: uuid,
        user: await createPlexusUser(user, node, { name: "Alice" }),
        expiresAt: Date.now() + 60_000,
        sdp: sdp("rymO", "16NvIdBTixS0tHPW8m8zl/+a"),
      },
      node,
    );
    assert.ok(signal.length < 450, `${signal.length} octets`);
  });
});
