import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { AdvertVerifier, createAdvert } from "../../src/routing/advert.js";

describe("RouteAdvert", () => {
  it("une annonce signée par la destination est valide", async () => {
    const identity = await PlexusIdentity.generate();
    const advert = await createAdvert(identity, "alice", 7);
    assert.equal(advert.nodeId, identity.nodeId);
    assert.equal(await new AdvertVerifier().verify(advert), true);
  });

  it("rejette un numéro de séquence ou un nom modifié par un relais", async () => {
    const identity = await PlexusIdentity.generate();
    const advert = await createAdvert(identity, "alice", 7);
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify({ ...advert, seq: 8 }), false);
    assert.equal(await verifier.verify({ ...advert, userId: "mallory" }), false);
  });

  it("rejette une annonce dont le nodeId n'est pas l'empreinte de la clé", async () => {
    const victim = await PlexusIdentity.generate();
    const attacker = await PlexusIdentity.generate();
    const forged = await createAdvert(attacker, "victim", 7);
    assert.equal(await new AdvertVerifier().verify({ ...forged, nodeId: victim.nodeId }), false);
  });

  it("rejette une annonce mal formée", async () => {
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify(null as never), false);
    assert.equal(await verifier.verify({ nodeId: "x" } as never), false);
  });
});
