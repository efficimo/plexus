import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusRateLimitError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../../src/identity/user.js";
import type { RateOptions } from "../../src/rate/limits.js";
import { SendPacer } from "../../src/rate/pacer.js";
import { AdvertVerifier, createAdvert } from "../../src/routing/advert.js";
import type { DropReason } from "../../src/types.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

const QUEUE = { maxPending: 100, maxWaitMs: 5_000 };
const rate = (messages: number, burst?: number) => ({ key: "k", rate: { messages, burst } });

describe("Limites annoncées : l'annonce de route", () => {
  it("les limites sont signées : un relais ne peut pas les modifier", async () => {
    const identity = await PlexusIdentity.generate();
    const limits = { perOrigin: { messages: 50, burst: 100, broadcasts: 5 } };
    const advert = await createAdvert(
      identity,
      await createPlexusUser(identity, identity),
      7,
      limits,
    );
    const verifier = new AdvertVerifier();
    assert.equal(await verifier.verify(advert), true);
    const loosened = { perOrigin: { ...limits.perOrigin, messages: 5_000 } };
    assert.equal(await verifier.verify({ ...advert, limits: loosened }), false);
    const { limits: _, ...stripped } = advert;
    assert.equal(await verifier.verify(stripped), false);
  });
});

describe("Limites annoncées : la file de l'émetteur", () => {
  it("laisse passer la rafale, puis espace les envois", async () => {
    const pacer = new SendPacer(QUEUE);
    // Rafale annoncée 2 → 1 avec la marge ; 10 / s annoncés → 9 / s.
    const started = Date.now();
    await Promise.all([0, 1, 2].map(() => pacer.acquire("a", () => [rate(10, 2)])));
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 200, `trois envois en ${elapsed} ms`);
  });

  it("sans limite connue, rien n'attend", async () => {
    const pacer = new SendPacer(QUEUE);
    const started = Date.now();
    await Promise.all(Array.from({ length: 50 }, () => pacer.acquire("a", () => [])));
    assert.ok(Date.now() - started < 50);
  });

  it("une destination lente ne retarde pas les autres", async () => {
    const pacer = new SendPacer(QUEUE);
    await pacer.acquire("slow", () => [{ key: "slow", rate: { messages: 1, burst: 2 } }]);
    const blocked = pacer.acquire("slow", () => [{ key: "slow", rate: { messages: 1, burst: 2 } }]);
    const started = Date.now();
    await pacer.acquire("fast", () => [{ key: "fast", rate: { messages: 1, burst: 2 } }]);
    assert.ok(Date.now() - started < 50);
    pacer.clear(new Error("fin"));
    await assert.rejects(blocked, /fin/);
  });

  it("file pleine ou attente trop longue : PlexusRateLimitError", async () => {
    const full = new SendPacer({ maxPending: 1, maxWaitMs: 5_000 });
    const first = full.acquire("a", () => [rate(1, 2)]);
    const second = full.acquire("a", () => [rate(1, 2)]);
    await first;
    await assert.rejects(
      full.acquire("a", () => []),
      PlexusRateLimitError,
    );
    full.clear(new Error("fin"));
    await assert.rejects(second);

    const impatient = new SendPacer({ maxPending: 10, maxWaitMs: 100 });
    await impatient.acquire("a", () => [rate(1, 2)]);
    await assert.rejects(
      impatient.acquire("a", () => [rate(1, 2)]),
      (error) => {
        assert.ok(error instanceof PlexusRateLimitError);
        assert.ok(error.retryAfter > 100);
        return true;
      },
    );
  });
});

describe("Limites annoncées : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  async function pair(receiver: RateOptions, sender?: RateOptions) {
    const a = await mesh.create("a", { rate: sender });
    const b = await mesh.create("b", { rate: receiver });
    await Promise.all([a.join(), b.join()]);
    // Le lien direct suffit à `routeTo`, la file attend l'annonce signée, qui porte les limites.
    // La trame `limits` du lien part avant les annonces : elle est arrivée aussi.
    const { router } = a as unknown as {
      router: { get(nodeId: string): { advert: { limits?: unknown } } | undefined };
    };
    await waitFor(
      () => connectedIds(a).length === 1 && router.get(b.nodeId)?.advert.limits !== undefined,
      { label: "lien et annonce" },
    );
    const drops: DropReason[] = [];
    b.onMessageDropped.subscribe(({ reason }) => drops.push(reason));
    const errors: string[] = [];
    b.onError.subscribe(({ context }) => errors.push(context));
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    return { a, b, drops, errors, received: () => received };
  }

  it("l'émetteur se règle sur la limite par origine annoncée : rien n'est refusé", async () => {
    // Rafale de 100 : sans la file, une cinquantaine des 150 messages seraient abandonnés.
    const { a, b, drops, received } = await pair({ perOrigin: { messages: 50 } });
    await Promise.all(
      Array.from({ length: 150 }, (_, i) => a.send({ to: b.nodeId, type: "flot", body: i })),
    );
    await waitFor(() => received() === 150, { label: "tout reçu" });
    assert.deepEqual(drops, []);
  });

  it("et sur la limite par lien annoncée à l'ouverture du lien", async () => {
    // Limite par origine relevée : c'est la limite du lien qui règle l'émetteur.
    const { a, b, errors, received } = await pair({
      perLink: { messages: 50 },
      perOrigin: { messages: 1_000 },
    });
    await Promise.all(
      Array.from({ length: 150 }, (_, i) => a.send({ to: b.nodeId, type: "flot", body: i })),
    );
    await waitFor(() => received() === 150, { label: "tout reçu" });
    assert.deepEqual(errors, []);
  });

  it("les broadcasts aussi, sur la limite annoncée par chaque voisin", async () => {
    const { a, drops, received } = await pair({ perOrigin: { broadcasts: 20 } });
    for (let i = 0; i < 30; i++) await a.broadcast({ type: "news", body: i });
    await waitFor(() => received() === 30, { label: "tout reçu", timeoutMs: 5_000 });
    assert.deepEqual(drops, []);
  });

  it("au-delà de la file, l'envoi échoue localement, avant le réseau", async () => {
    const { a, b, drops } = await pair(
      { perOrigin: { messages: 1, burst: 2 } },
      { queue: { maxPending: 2, maxWaitMs: 5_000 } },
    );
    // Le premier part sur la rafale, les deux suivants remplissent la file.
    const first = a.send({ to: b.nodeId, type: "lent", body: 0 });
    for (const body of [1, 2]) a.send({ to: b.nodeId, type: "lent", body }).catch(() => {});
    await first;
    await assert.rejects(a.send({ to: b.nodeId, type: "lent", body: 3 }), PlexusRateLimitError);
    assert.deepEqual(drops, []);
  });
});
