import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { canonicalBytes } from "../src/identity/encoding.js";
import { PlexusIdentity } from "../src/identity/PlexusIdentity.js";
import { createPlexusUser, signProfile, type UserSummary } from "../src/identity/user.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "./helpers.js";

type Mesh = ReturnType<typeof memoryMesh>;

describe("Utilisateurs du maillage", () => {
  let mesh: Mesh;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  it("regroupe les nœuds d'un même utilisateur et expose ses métadonnées signées", async () => {
    const alice = await PlexusIdentity.generate();
    const laptop = await mesh.create("laptop", { userIdentity: alice });
    const phone = await mesh.create("phone", { userIdentity: alice });
    const bob = await mesh.create("bob");
    await Promise.all([laptop, phone, bob].map((node) => node.join()));
    await waitFor(() => Object.keys(bob.nodes.getValue()).length === 2, { label: "nœuds" });
    await waitFor(() => bob.users.getValue()[alice.nodeId]?.nodeIds.length === 2, {
      label: "regroupement",
    });

    assert.equal(laptop.userId, alice.nodeId);
    const entry = bob.users.getValue()[alice.nodeId];
    assert.deepEqual(entry.nodeIds, [laptop.nodeId, phone.nodeId].sort());
    assert.deepEqual(entry.publicKey, alice.publicKey);
    assert.equal(bob.nodes.getValue()[laptop.nodeId].userId, alice.nodeId);
  });

  it("un message reçu expose l'utilisateur vérifié de l'émetteur, même relayé", async () => {
    // Chaîne A — B — C : C ne voit A que par l'annonce de route relayée par B.
    const ids = await Promise.all([1, 2, 3].map(() => PlexusIdentity.generate()));
    const allowed = (i: number) => (peer: { nodeId: string }) =>
      [ids[i - 1], ids[i + 1]].some((id) => id?.nodeId === peer.nodeId);
    const [a, b, c] = await Promise.all(
      ["a", "b", "c"].map((label, i) =>
        mesh.create(label, { identity: ids[i], acceptPeer: allowed(i) }),
      ),
    );
    const received: (UserSummary | undefined)[] = [];
    c.onMessageReceived.subscribe(({ user }) => received.push(user));
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(() => routeTo(c, a)?.state === "routed", { label: "route C → A" });
    assert.equal(routeTo(c, a)?.metadata.name, "user-a");
    assert.deepEqual(connectedIds(c), [b.nodeId]);

    await a.send({ to: c.nodeId, type: "HELLO" });
    await waitFor(() => received.length === 1, { label: "livraison" });
    assert.deepEqual(received[0], { userId: a.userId, metadata: { name: "user-a" } });
  });

  it("updateProfile propage le nouveau profil ; un profil d'un autre utilisateur est refusé", async () => {
    const alice = await PlexusIdentity.generate();
    const a = await mesh.create("a", { userIdentity: alice });
    const b = await mesh.create("b");
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => connectedIds(b).length === 1, { label: "connexion" });

    await a.updateProfile(await signProfile(alice, { name: "Alice", role: "lead" }));
    await waitFor(() => b.nodes.getValue()[a.nodeId]?.metadata.name === "Alice", {
      label: "nouveau profil",
    });
    assert.deepEqual(b.users.getValue()[alice.nodeId].metadata, { name: "Alice", role: "lead" });

    const mallory = await PlexusIdentity.generate();
    await assert.rejects(a.updateProfile(await signProfile(mallory, { name: "Alice" })));
  });

  it("le profil appartient à l'utilisateur : ses autres nœuds l'adoptent", async () => {
    const alice = await PlexusIdentity.generate();
    const laptop = await mesh.create("laptop", { userIdentity: alice });
    const phone = await mesh.create("phone", { userIdentity: alice });
    const bob = await mesh.create("bob");
    await Promise.all([laptop, phone, bob].map((node) => node.join()));
    await waitFor(() => Object.keys(bob.nodes.getValue()).length === 2, { label: "nœuds" });

    await laptop.updateProfile(await signProfile(alice, { name: "Alice" }));
    await waitFor(() => phone.user.profile.metadata.name === "Alice", { label: "adoption" });
    await waitFor(
      () => Object.values(bob.nodes.getValue()).every((node) => node.metadata.name === "Alice"),
      { label: "nom sur les deux nœuds" },
    );
    assert.equal(bob.users.getValue()[alice.nodeId].metadata.name, "Alice");
  });

  it("acceptPeer peut filtrer par utilisateur", async () => {
    const team = await PlexusIdentity.generate();
    const accept = ({ userId }: { userId: string }) => userId === team.nodeId;
    const a = await mesh.create("a", { userIdentity: team, acceptPeer: accept });
    const b = await mesh.create("b", { userIdentity: team, acceptPeer: accept });
    const outsider = await mesh.create("outsider", { acceptPeer: accept });
    await Promise.all([a, b, outsider].map((node) => node.join()));
    await waitFor(() => connectedIds(a).length === 1, { label: "lien d'équipe" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(connectedIds(a), [b.nodeId]);
    assert.deepEqual(connectedIds(outsider), []);
  });

  it("ignore une présence dont le certificat a été falsifié", async () => {
    const a = await mesh.create("a");
    const node = await PlexusIdentity.generate();
    const alice = await PlexusIdentity.generate();
    const genuine = await createPlexusUser(alice, node, { name: "Alice" });
    // Le nœud se réclame d'Alice avec un profil modifié : la signature d'Alice ne le couvre pas.
    const user = { ...genuine, profile: { ...genuine.profile, metadata: { name: "Admin" } } };
    const entry = {
      nodeId: node.nodeId,
      instanceId: "i",
      user,
      freeSlots: 8,
      publishedAt: Date.now(),
    };
    await mesh.beacon.announce({
      ...entry,
      publicKey: node.publicKey,
      signature: await node.sign(
        canonicalBytes([
          "plexus-presence",
          entry.nodeId,
          entry.instanceId,
          user.certificate.signature,
          user.profile.signature,
          entry.freeSlots,
          entry.publishedAt,
        ]),
      ),
    });
    const attempts: string[] = [];
    a.onPeerConnecting.subscribe(({ nodeId }) => attempts.push(nodeId));
    await a.join();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(attempts, []);
  });

  it("refuse un utilisateur qui ne certifie pas ce nœud", async () => {
    const identity = await PlexusIdentity.generate();
    const other = await PlexusIdentity.generate();
    await assert.rejects(
      mesh.create("x", { identity, user: await createPlexusUser(other, other) }),
      TypeError,
    );
  });
});
