import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentityError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import {
  certifyNode,
  createPlexusUser,
  MAX_METADATA_BYTES,
  signProfile,
  UserVerifier,
  verifyProfile,
} from "../../src/identity/user.js";

async function setup() {
  const [alice, laptop, phone] = await Promise.all([
    PlexusIdentity.generate(),
    PlexusIdentity.generate(),
    PlexusIdentity.generate(),
  ]);
  return { alice, laptop, phone };
}

describe("Utilisateur", () => {
  it("le userId est l'empreinte de la clé utilisateur ; plusieurs nœuds le partagent", async () => {
    const { alice, laptop, phone } = await setup();
    const verifier = new UserVerifier();
    const onLaptop = await createPlexusUser(alice, laptop, { name: "Alice" });
    const onPhone = await createPlexusUser(alice, phone, { name: "Alice" });
    assert.equal(onLaptop.certificate.userId, alice.nodeId);
    assert.equal(onPhone.certificate.userId, alice.nodeId);
    assert.equal(await verifier.verify(onLaptop, laptop.nodeId), true);
    assert.equal(await verifier.verify(onPhone, phone.nodeId), true);
  });

  it("la même identité peut servir d'utilisateur et de nœud", async () => {
    const { alice } = await setup();
    const user = await createPlexusUser(alice, alice, { name: "Alice" });
    assert.equal(await new UserVerifier().verify(user, alice.nodeId), true);
  });

  it("rejette des métadonnées modifiées", async () => {
    const { alice, laptop } = await setup();
    const user = await createPlexusUser(alice, laptop, { name: "Alice", role: "member" });
    const tampered = {
      ...user,
      profile: { ...user.profile, metadata: { name: "Alice", role: "admin" } },
    };
    assert.equal(await new UserVerifier().verify(tampered, laptop.nodeId), false);
  });

  it("le cache ne valide pas un utilisateur modifié qui garde ses signatures", async () => {
    const { alice, laptop } = await setup();
    const user = await createPlexusUser(alice, laptop, { name: "Alice" });
    const verifier = new UserVerifier();
    assert.equal(await verifier.verify(user, laptop.nodeId), true);
    const renamed = { ...user, profile: { ...user.profile, metadata: { name: "Mallory" } } };
    assert.equal(await verifier.verify(renamed, laptop.nodeId), false);
    const reissued = { ...user, certificate: { ...user.certificate, issuedAt: 0 } };
    assert.equal(await verifier.verify(reissued, laptop.nodeId), false);
    assert.equal(await verifier.verify(user, laptop.nodeId), true);
  });

  it("un certificat ne vaut que pour le nœud qu'il désigne", async () => {
    const { alice, laptop, phone } = await setup();
    const user = await createPlexusUser(alice, laptop);
    assert.equal(await new UserVerifier().verify(user, phone.nodeId), false);
  });

  it("on ne peut pas se réclamer du userId d'un autre", async () => {
    const { alice, laptop } = await setup();
    const mallory = await PlexusIdentity.generate();
    const forged = await createPlexusUser(mallory, laptop, { name: "Alice" });
    const claimed = {
      certificate: { ...forged.certificate, userId: alice.nodeId },
      profile: { ...forged.profile, userId: alice.nodeId },
    };
    assert.equal(await new UserVerifier().verify(claimed, laptop.nodeId), false);
  });

  it("rejette un profil signé par un autre utilisateur que le certificat", async () => {
    const { alice, laptop } = await setup();
    const mallory = await PlexusIdentity.generate();
    const mixed = {
      certificate: await certifyNode(alice, laptop.nodeId),
      profile: await signProfile(mallory, { name: "Alice" }),
    };
    assert.equal(await new UserVerifier().verify(mixed, laptop.nodeId), false);
  });

  it("borne la taille des métadonnées et rejette une forme invalide", async () => {
    const { alice } = await setup();
    await assert.rejects(
      signProfile(alice, { blob: "x".repeat(MAX_METADATA_BYTES) }),
      PlexusIdentityError,
    );
    await assert.rejects(signProfile(alice, [] as never), PlexusIdentityError);
    assert.equal(await new UserVerifier().verify({ certificate: {} }, "x"), false);
  });

  it("verifyProfile : un profil se vérifie seul, sans certificat de nœud", async () => {
    const { alice } = await setup();
    const mallory = await PlexusIdentity.generate();
    const profile = await signProfile(alice, { name: "Alice" });
    assert.equal(await verifyProfile(profile), true);
    assert.equal(await verifyProfile({ ...profile, metadata: { name: "Mallory" } }), false);
    // Signé par une autre clé que celle dont `userId` est l'empreinte.
    const forged = await signProfile(mallory, { name: "Alice" });
    assert.equal(await verifyProfile({ ...forged, userId: alice.nodeId }), false);
    assert.equal(await verifyProfile({ userId: "x" }), false);
  });
});
