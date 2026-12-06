import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { LobbyCarrier } from "../../src/signaling/carrier.js";
import { type Remote, type Session, Sessions } from "../../src/signaling/sessions.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";

async function remote(): Promise<Remote> {
  const identity = await PlexusIdentity.generate();
  return {
    nodeId: identity.nodeId,
    instanceId: crypto.randomUUID(),
    publicKey: identity.publicKey,
    user: await createPlexusUser(identity, identity, {}),
  };
}

const carrier = new LobbyCarrier(MemoryLobby.create(), "moi");
const session = (role: Session["role"], sessionId: string, peer?: Remote): Session => ({
  sessionId,
  role,
  remote: peer,
  carrier,
  startedAt: 0,
  deadline: 1,
});

describe("Sessions", () => {
  it("une par pair connu ; seules mes offres se retrouvent par sessionId", async () => {
    const [bob, carol] = await Promise.all([remote(), remote()]);
    const sessions = new Sessions();
    const mine = session("offer", "s-1", bob);
    sessions.add(mine);
    assert.equal(sessions.offer("s-1"), mine);
    assert.equal(sessions.forNode(bob.nodeId), mine);
    assert.equal(sessions.bound.size, 1);

    // Carol reprend mon identifiant pour son offre : ma session reste retrouvable.
    const theirs = session("answer", "s-1", carol);
    sessions.add(theirs);
    assert.equal(sessions.offer("s-1"), mine);
    assert.equal(sessions.forNode(carol.nodeId), theirs);
    assert.equal(sessions.bound.size, 2);

    assert.ok(sessions.delete(theirs));
    assert.ok(!sessions.delete(theirs));
    assert.equal(sessions.offer("s-1"), mine);
    assert.ok(sessions.has(mine) && !sessions.has(theirs));
  });

  it("une offre sans pair ne compte pas parmi les pairs connus", () => {
    const sessions = new Sessions();
    const open = session("offer", "s-2");
    sessions.add(open);
    assert.equal(sessions.bound.size, 0);
    assert.equal(sessions.offer("s-2"), open);
    assert.deepEqual(sessions.all(), [open]);
    sessions.delete(open);
    assert.equal(sessions.offer("s-2"), undefined);
  });
});

describe("MemoryTransport : offre sans pair", () => {
  it("le premier qui l'accepte devient le pair ; complete exige ce pair", async () => {
    const network = new MemoryNetwork();
    const alice = new MemoryTransport(network, "alice");
    const offer = await alice.createOffer();
    const answer = await new MemoryTransport(network, "bob").acceptOffer("alice", offer.sdp);
    await assert.rejects(
      new MemoryTransport(network, "carol").acceptOffer("alice", offer.sdp),
      /Unknown memory session/,
    );
    await assert.rejects(offer.complete(answer.sdp, "carol"), /Unknown memory session/);
    const link = await offer.complete(answer.sdp, "bob");
    assert.equal(link.remoteId, "bob");
    assert.equal((await answer.link).remoteId, "alice");
  });
});
