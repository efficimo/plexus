import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PlexusUser } from "../../src/identity/user.js";
import type { RouteAdvert } from "../../src/routing/advert.js";
import { Router } from "../../src/routing/Router.js";

/** Les signatures sont vérifiées avant le Router : une annonce factice suffit ici. */
const advert = (nodeId: string, seq: number): RouteAdvert => ({
  nodeId,
  user: {} as PlexusUser,
  publicKey: { kty: "EC", crv: "P-256", x: nodeId, y: nodeId },
  seq,
  issuedAt: 0,
  signature: "sig",
});

describe("Router", () => {
  it("apprend une route à distance du voisin + 1, et ignore sa propre annonce", () => {
    const router = new Router("self");
    assert.deepEqual(
      router.apply("b", [
        { advert: advert("b", 1), distance: 0 },
        { advert: advert("c", 1), distance: 1 },
        { advert: advert("self", 9), distance: 1 },
      ]),
      ["b", "c"],
    );
    assert.equal(router.get("b")?.distance, 1);
    assert.equal(router.get("c")?.distance, 2);
    assert.equal(router.get("c")?.nextHop, "b");
    assert.equal(router.get("self"), undefined);
  });

  it("préfère une annonce plus récente, même plus longue", () => {
    const router = new Router("self");
    router.apply("b", [{ advert: advert("x", 1), distance: 0 }]);
    router.apply("c", [{ advert: advert("x", 2), distance: 3 }]);
    assert.equal(router.get("x")?.nextHop, "c");
    assert.equal(router.get("x")?.distance, 4);
  });

  it("à numéro égal, ne retient qu'une distance strictement plus courte", () => {
    const router = new Router("self");
    router.apply("b", [{ advert: advert("x", 5), distance: 2 }]);
    assert.deepEqual(router.apply("c", [{ advert: advert("x", 5), distance: 2 }]), []);
    assert.equal(router.get("x")?.nextHop, "b");
    assert.deepEqual(router.apply("d", [{ advert: advert("x", 5), distance: 1 }]), ["x"]);
    assert.equal(router.get("x")?.nextHop, "d");
  });

  it("ignore une annonce plus ancienne et une distance invalide", () => {
    const router = new Router("self");
    router.apply("b", [{ advert: advert("x", 5), distance: 3 }]);
    assert.deepEqual(router.apply("c", [{ advert: advert("x", 4), distance: 0 }]), []);
    assert.deepEqual(router.apply("c", [{ advert: advert("y", 1), distance: -1 }]), []);
    assert.deepEqual(router.apply("c", [{ advert: advert("y", 1), distance: 0.5 }]), []);
  });

  it("plafonne la distance à maxHops", () => {
    const router = new Router("self", { maxHops: 4 });
    assert.deepEqual(router.apply("b", [{ advert: advert("x", 1), distance: 3 }]), []);
    assert.deepEqual(router.apply("b", [{ advert: advert("x", 1), distance: 2 }]), ["x"]);
  });

  it("n'exporte pas vers un voisin les routes apprises de lui (split horizon)", () => {
    const router = new Router("self");
    router.apply("b", [
      { advert: advert("b", 1), distance: 0 },
      { advert: advert("x", 1), distance: 1 },
    ]);
    router.apply("c", [{ advert: advert("c", 1), distance: 0 }]);
    assert.deepEqual(
      router.exportFor("b").map((offer) => [offer.advert.nodeId, offer.distance]),
      [["c", 1]],
    );
    assert.deepEqual(
      router
        .exportFor("c")
        .map((offer) => offer.advert.nodeId)
        .sort(),
      ["b", "x"],
    );
  });

  it("un voisin ne retire que les routes qui passent par lui", () => {
    const router = new Router("self");
    router.apply("b", [{ advert: advert("x", 1), distance: 0 }]);
    router.apply("c", [{ advert: advert("y", 1), distance: 0 }]);
    assert.deepEqual(router.withdraw("c", ["x", "y"]), ["y"]);
    assert.equal(router.get("x")?.nextHop, "b");
    assert.equal(router.get("y"), undefined);
  });

  it("removeVia oublie les routes du voisin perdu", () => {
    const router = new Router("self");
    router.apply("b", [
      { advert: advert("b", 1), distance: 0 },
      { advert: advert("x", 1), distance: 1 },
    ]);
    router.apply("c", [{ advert: advert("c", 1), distance: 0 }]);
    assert.deepEqual(router.removeVia("b").sort(), ["b", "x"]);
    assert.deepEqual([...router.all().keys()], ["c"]);
  });

  it("une route perdue ne revient qu'avec une annonce plus récente de la destination", () => {
    const router = new Router("self");
    router.apply("b", [{ advert: advert("x", 3), distance: 0 }]);
    router.removeVia("b");
    // Un autre voisin propage encore l'ancienne annonce : le chemin n'existe peut-être plus.
    assert.deepEqual(router.apply("c", [{ advert: advert("x", 3), distance: 1 }]), []);
    assert.deepEqual(router.apply("c", [{ advert: advert("x", 4), distance: 1 }]), ["x"]);
  });

  it("expire les routes non rafraîchies par une annonce plus récente", () => {
    let now = 0;
    const router = new Router("self", { now: () => now });
    router.apply("b", [
      { advert: advert("x", 1), distance: 0 },
      { advert: advert("y", 1), distance: 0 },
    ]);
    now = 800;
    router.apply("b", [{ advert: advert("y", 2), distance: 0 }]);
    // Même numéro : ne compte pas comme un rafraîchissement.
    router.apply("c", [{ advert: advert("x", 1), distance: 0 }]);
    now = 1_200;
    assert.deepEqual(router.expire(1_000), ["x"]);
    assert.deepEqual([...router.all().keys()], ["y"]);
  });
});
