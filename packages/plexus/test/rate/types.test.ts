import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import type { Plexus } from "../../src/Plexus.js";
import { RateLimiter, type RateOptions, resolveRate } from "../../src/rate/limits.js";
import { AdvertVerifier, createAdvert } from "../../src/routing/advert.js";
import type { DropReason } from "../../src/types.js";
import { MAX_ANNOUNCED_TYPES } from "../../src/wire.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

const frozen = () => 0;

describe("Limites par type : le limiteur", () => {
  it("un type surchargé remplace perOrigin pour les messages adressés, pas pour les broadcasts", () => {
    const limiter = new RateLimiter(
      resolveRate({
        perOrigin: { messages: 1, burst: 1, broadcasts: 1 },
        types: { chat: { messages: 3, burst: 3 } },
      }) as never,
      frozen,
    );
    for (let i = 0; i < 3; i++)
      assert.equal(limiter.admit("u1", "delivered", false, "chat"), undefined);
    assert.ok(limiter.admit("u1", "delivered", false, "chat"), "le seau du type est vide");
    // Le seau perOrigin n'a pas été touché par le type surchargé.
    assert.equal(limiter.admit("u1", "delivered", false, "autre"), undefined);
    assert.ok(limiter.admit("u1", "delivered", false, "autre"));
    // Un broadcast du type garde la limite des broadcasts (rafale : deux fois le débit).
    for (let i = 0; i < 2; i++)
      assert.equal(limiter.admit("u1", "broadcast", false, "chat"), undefined);
    assert.ok(limiter.admit("u1", "broadcast", false, "chat"));
  });

  it("la limite de handle l'emporte sur rate.types", () => {
    const limiter = new RateLimiter(
      resolveRate({ types: { chat: { messages: 1, burst: 1 } } }) as never,
      frozen,
    );
    assert.equal(limiter.setHandlerRates({ chat: { messages: 5, burst: 5 } }), true);
    for (let i = 0; i < 5; i++)
      assert.equal(limiter.admit("u1", "delivered", false, "chat"), undefined);
    assert.deepEqual(limiter.announcedTypes(), { chat: { messages: 5, burst: 5 } });
    // Rien ne change : pas de nouvelle annonce.
    assert.equal(limiter.setHandlerRates({ chat: { messages: 5, burst: 5 } }), false);
    // Le handler parti, rate.types reprend la main.
    assert.equal(limiter.setHandlerRates({}), true);
    assert.deepEqual(limiter.announcedTypes(), { chat: { messages: 1, burst: 1 } });
  });

  it("l'annonce : par ordre de nom, sans announce: false, 32 types au plus", () => {
    const types = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`t${String(i).padStart(2, "0")}`, { messages: 10 }]),
    );
    types.t00 = { messages: 10, announce: false } as never;
    const limiter = new RateLimiter(resolveRate({ types }) as never, frozen);
    const announced = Object.keys(limiter.announcedTypes());
    assert.equal(announced.length, MAX_ANNOUNCED_TYPES);
    assert.equal(announced[0], "t01");
    assert.deepEqual(announced, [...announced].sort());
    // Un type tu est appliqué quand même.
    assert.deepEqual(limiter.typeRate("t00"), { messages: 10, announce: false });
  });

  it("refuse un débit invalide, dans la configuration comme dans handle", () => {
    assert.throws(() => resolveRate({ types: { chat: { messages: 0 } } }), TypeError);
    assert.throws(() => resolveRate({ types: { chat: { messages: 5, burst: 0 } } }), TypeError);
    const limiter = new RateLimiter(resolveRate(undefined) as never, frozen);
    assert.throws(() => limiter.setHandlerRates({ chat: { messages: Number.NaN } }), TypeError);
  });
});

describe("Limites par type : l'annonce de route", () => {
  it("les limites par type sont signées : un relais ne peut pas les modifier", async () => {
    const identity = await PlexusIdentity.generate();
    const limits = {
      perOrigin: { messages: 50, burst: 100, broadcasts: 5 },
      types: { chat: { messages: 5 }, upload: { messages: 1, burst: 2 } },
    };
    const advert = await createAdvert(
      identity,
      await createPlexusUser(identity, identity),
      7,
      limits,
    );
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify(advert), true);
    // Même contenu, clés dans un autre ordre : toujours valide.
    const reordered = {
      ...limits,
      types: { upload: limits.types.upload, chat: limits.types.chat },
    };
    assert.equal(await verifier.verify({ ...advert, limits: reordered }), true);
    const loosened = { ...limits, types: { ...limits.types, chat: { messages: 500 } } };
    assert.equal(await verifier.verify({ ...advert, limits: loosened }), false);
    const { types: _, ...stripped } = limits;
    assert.equal(await verifier.verify({ ...advert, limits: stripped }), false);
  });
});

describe("Limites par type : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  type Advertised = { advert: { limits?: { types?: Record<string, unknown> } } };
  const routerOf = (node: Plexus) =>
    (node as unknown as { router: { get(nodeId: string): Advertised | undefined } }).router;

  async function pair(receiver: RateOptions) {
    const a = await mesh.create("a");
    const b = await mesh.create("b", { rate: receiver });
    await Promise.all([a.join(), b.join()]);
    await waitFor(
      () => connectedIds(a).length === 1 && routerOf(a).get(b.nodeId)?.advert.limits !== undefined,
      { label: "lien et annonce" },
    );
    const drops: DropReason[] = [];
    b.onMessageDropped.subscribe(({ reason }) => drops.push(reason));
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    return { a, b, drops, received: () => received };
  }

  it("l'émetteur se règle sur la limite annoncée du type : rien n'est refusé", async () => {
    // Rafale par défaut 2 × 20 : sans la file, une vingtaine des 60 messages seraient refusés.
    const { a, b, drops, received } = await pair({ types: { lent: { messages: 20 } } });
    await Promise.all(
      Array.from({ length: 60 }, (_, i) => a.send({ to: b.nodeId, type: "lent", body: i })),
    );
    await waitFor(() => received() === 60, { label: "tout reçu", timeoutMs: 5_000 });
    assert.deepEqual(drops, []);
  });

  it("un type non annoncé n'est pas connu de l'émetteur, mais reste appliqué", async () => {
    const { a, b, drops } = await pair({
      types: { secret: { messages: 1, burst: 1, announce: false } },
    });
    assert.equal(routerOf(a).get(b.nodeId)?.advert.limits?.types, undefined);
    await Promise.all(
      Array.from({ length: 5 }, (_, i) => a.send({ to: b.nodeId, type: "secret", body: i })),
    );
    await waitFor(() => drops.length > 0, { label: "refus" });
    assert.ok(drops.every((reason) => reason === "rateLimited"));
  });

  it("setTypeRates réannonce la limite aussitôt", async () => {
    const { a, b } = await pair({});
    b.setTypeRates({ chat: { messages: 7 } });
    await waitFor(() => routerOf(a).get(b.nodeId)?.advert.limits?.types?.chat !== undefined, {
      label: "nouvelle annonce",
    });
    assert.deepEqual(routerOf(a).get(b.nodeId)?.advert.limits?.types, { chat: { messages: 7 } });
  });
});
