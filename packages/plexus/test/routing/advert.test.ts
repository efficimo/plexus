import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import { AdvertVerifier, createAdvert } from "../../src/routing/advert.js";

describe("RouteAdvert", () => {
  it("une annonce signée par la destination est valide", async () => {
    const identity = await PlexusIdentity.generate();
    const advert = await createAdvert(identity, await createPlexusUser(identity, identity), 7);
    assert.equal(advert.nodeId, identity.nodeId);
    assert.equal(await new AdvertVerifier().verify(advert), true);
  });

  it("rejette un numéro de séquence ou un utilisateur modifiés par un relais", async () => {
    const identity = await PlexusIdentity.generate();
    const alice = await PlexusIdentity.generate();
    const advert = await createAdvert(
      identity,
      await createPlexusUser(alice, identity, { name: "Alice" }),
      7,
    );
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify({ ...advert, seq: 8 }), false);
    // Un autre profil valide d'Alice, que le relais aurait substitué : la signature de l'annonce
    // ne le couvre pas.
    const other = await createPlexusUser(alice, identity, { name: "Alice (ancien)" });
    assert.equal(await verifier.verify({ ...advert, user: other }), false);
  });

  it("les places libres sont signées : un relais ne peut ni les changer ni les ajouter", async () => {
    const identity = await PlexusIdentity.generate();
    const user = await createPlexusUser(identity, identity);
    const verifier = new AdvertVerifier();
    const full = await createAdvert(identity, user, 7, undefined, 0);
    assert.equal(await verifier.verify(full), true);
    assert.equal(await verifier.verify({ ...full, freeSlots: 5 }), false);
    const silent = await createAdvert(identity, user, 8);
    assert.equal(await verifier.verify({ ...silent, freeSlots: 5 }), false);
  });

  it("rejette une annonce dont l'utilisateur ne certifie pas ce nœud", async () => {
    const identity = await PlexusIdentity.generate();
    const other = await PlexusIdentity.generate();
    const alice = await PlexusIdentity.generate();
    const advert = await createAdvert(identity, await createPlexusUser(alice, other), 7);
    assert.equal(await new AdvertVerifier().verify(advert), false);
  });

  it("rejette une annonce dont le nodeId n'est pas l'empreinte de la clé", async () => {
    const victim = await PlexusIdentity.generate();
    const attacker = await PlexusIdentity.generate();
    const forged = await createAdvert(attacker, await createPlexusUser(attacker, attacker), 7);
    assert.equal(await new AdvertVerifier().verify({ ...forged, nodeId: victim.nodeId }), false);
  });

  it("rejette une annonce mal formée", async () => {
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify(null as never), false);
    assert.equal(await verifier.verify({ nodeId: "x" } as never), false);
  });
});
