import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { Plexus } from "../../src/Plexus.js";
import {
  RATE_PRESETS,
  RateLimiter,
  type RateOptions,
  type RatePeer,
  resolvePeerRate,
  resolveRate,
} from "../../src/rate/limits.js";
import type { DropReason, PlexusConfig } from "../../src/types.js";
import type { AnnouncedLimits } from "../../src/wire.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "../helpers.js";

const frozen = () => 0;
const limiter = (options: RateOptions, onError?: (peer: RatePeer, error: unknown) => void) =>
  new RateLimiter(resolveRate(options) as never, frozen, onError);
const from = (nodeId: string, direct = false) => ({ nodeId, direct });

describe("Surcharge par pair : configuration", () => {
  const base = resolveRate({ preset: "strict", perOrigin: { broadcasts: 3 } }) as never;

  it("un preset tel quel ; un preset et des champs ; des champs sur la base globale", () => {
    assert.deepEqual(resolvePeerRate(base, "trusted").perOrigin, RATE_PRESETS.trusted.perOrigin);
    assert.deepEqual(
      resolvePeerRate(base, { preset: "trusted", perOrigin: { messages: 7 } }).perOrigin,
      {
        ...RATE_PRESETS.trusted.perOrigin,
        messages: 7,
      },
    );
    const fields = resolvePeerRate(base, { perLink: { messages: 5 } });
    assert.deepEqual(fields.perLink, { ...RATE_PRESETS.strict.perLink, messages: 5 });
    assert.equal(fields.perOrigin.broadcasts, 3, "le reste vient de la base globale");
  });

  it("refuse un preset inconnu, un débit invalide, un rate.for qui n'est pas une fonction", () => {
    assert.throws(() => resolvePeerRate(base, "lax" as never), TypeError);
    assert.throws(() => resolvePeerRate(base, { perOrigin: { messages: 0 } }), TypeError);
    assert.throws(() => resolvePeerRate(base, { types: { chat: { messages: -1 } } }), TypeError);
    assert.throws(() => resolveRate({ for: "trusted" as never }), TypeError);
  });
});

describe("Surcharge par pair : le limiteur", () => {
  it("rate.for est appelé une fois par utilisateur ; sa limite remplace perOrigin pour lui seul", () => {
    const calls: RatePeer[] = [];
    const rate = limiter({
      perOrigin: { messages: 1, burst: 1 },
      for: (peer) => {
        calls.push(peer);
        return peer.userId === "friend" ? { perOrigin: { messages: 3, burst: 3 } } : undefined;
      },
    });
    for (let i = 0; i < 3; i++) {
      assert.equal(rate.admit("friend", "delivered", false, "chat", from("n1", true)), undefined);
    }
    assert.ok(rate.admit("friend", "delivered", false, "chat", from("n1", true)));
    assert.equal(rate.admit("other", "delivered", false, "chat", from("n2")), undefined);
    assert.ok(rate.admit("other", "delivered", false, "chat", from("n2")));
    assert.deepEqual(calls, [
      { userId: "friend", nodeId: "n1", direct: true },
      { userId: "other", nodeId: "n2", direct: false },
    ]);
    // Un nœud sans utilisateur connu n'est pas soumis à rate.for.
    rate.admit("node:n3", "delivered", false, "chat", from("n3"));
    assert.equal(calls.length, 2);
  });

  it("un utilisateur surchargé n'est jamais étranger", () => {
    const rate = limiter({
      strangers: { messages: 1, burst: 1 },
      for: ({ userId }) => (userId === "friend" ? "trusted" : undefined),
    });
    assert.equal(rate.admit("sybil", "delivered", true, "chat", from("s")), undefined);
    assert.ok(rate.admit("sybil-2", "delivered", true, "chat", from("s2")), "seau commun vide");
    assert.equal(rate.admit("friend", "delivered", true, "chat", from("f")), undefined);
    assert.equal(rate.overridden("friend"), true);
    assert.equal(rate.overridden("sybil"), false);
  });

  it("types de la surcharge > handle > rate.types", () => {
    const rate = limiter({
      types: { chat: { messages: 1 }, search: { messages: 2 } },
      for: ({ userId }) => (userId === "friend" ? { types: { chat: { messages: 9 } } } : undefined),
    });
    rate.setHandlerRates({ search: { messages: 4 } });
    const forFriend = rate.limitsFor("friend", from("f"));
    assert.deepEqual(forFriend.types, { chat: { messages: 9 }, search: { messages: 4 } });
    assert.deepEqual(rate.limitsFor("other", from("o")).types, {
      chat: { messages: 1 },
      search: { messages: 4 },
    });
  });

  it("limitsFor tait les types tus", () => {
    const rate = limiter({
      for: () => ({ types: { audit: { messages: 1, announce: false }, chat: { messages: 5 } } }),
    });
    assert.deepEqual(rate.limitsFor("friend", from("f")).types, { chat: { messages: 5 } });
  });

  it("la limite par lien d'un voisin surchargé, réglée à l'ouverture du lien", () => {
    const rate = limiter({
      perLink: { messages: 1, burst: 1 },
      for: ({ nodeId, direct }) =>
        direct && nodeId === "relay" ? { perLink: { messages: 3, burst: 3 } } : undefined,
    });
    rate.meetLink("relay", "u1");
    rate.meetLink("other", "u2");
    for (let i = 0; i < 3; i++) assert.ok(rate.admitFrame("relay", 10));
    assert.equal(rate.admitFrame("relay", 10), false);
    assert.ok(rate.admitFrame("other", 10));
    assert.equal(rate.admitFrame("other", 10), false);
  });

  it("un rate.for qui lève : la base globale, et l'erreur signalée", () => {
    const errors: string[] = [];
    const rate = limiter(
      {
        perOrigin: { messages: 1, burst: 1 },
        for: () => {
          throw new Error("kaput");
        },
      },
      (peer) => errors.push(peer.userId),
    );
    assert.equal(rate.admit("u1", "delivered", false, "chat", from("n1")), undefined);
    assert.ok(rate.admit("u1", "delivered", false, "chat", from("n1")));
    assert.deepEqual(errors, ["u1"]);
  });
});

describe("Surcharge par pair : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  type Internals = {
    peers: Map<string, { limits?: { origin?: AnnouncedLimits } }>;
    router: { get(nodeId: string): { advert: { limits?: AnnouncedLimits } } | undefined };
    limitAnswers: { get(nodeId: string): { limits: AnnouncedLimits | null } | undefined };
  };
  const internals = (node: Plexus) => node as unknown as Internals;

  /** Base lente (10 / s), et 1 000 / s pour le seul utilisateur `favoured`. */
  const slowExcept = (favoured: string): RateOptions => ({
    perOrigin: { messages: 10 },
    for: ({ userId }) => (userId === favoured ? { perOrigin: { messages: 1_000 } } : undefined),
  });

  function receiver(node: Plexus) {
    const drops: DropReason[] = [];
    node.onMessageDropped.subscribe(({ reason }) => drops.push(reason));
    let received = 0;
    node.onMessageReceived.subscribe(() => received++);
    return { drops, received: () => received };
  }

  it("voisin direct : la trame limits porte sa surcharge, l'annonce publique ne la dit pas", async () => {
    const aIdentity = await PlexusIdentity.generate();
    const a = await mesh.create("a", { identity: aIdentity });
    const b = await mesh.create("b", { rate: slowExcept(aIdentity.nodeId) });
    await Promise.all([a.join(), b.join()]);
    await waitFor(
      () =>
        connectedIds(a).length === 1 &&
        internals(a).peers.get(b.nodeId)?.limits !== undefined &&
        internals(a).router.get(b.nodeId) !== undefined,
      { label: "lien, trame limits et annonce" },
    );
    assert.equal(internals(a).peers.get(b.nodeId)?.limits?.origin?.perOrigin.messages, 1_000);
    assert.equal(internals(a).router.get(b.nodeId)?.advert.limits?.perOrigin.messages, 10);

    const { drops, received } = receiver(b);
    const started = Date.now();
    // À 10 / s, il faudrait plus de 5 s.
    await Promise.all(
      Array.from({ length: 60 }, (_, i) => a.send({ to: b.nodeId, type: "flot", body: i })),
    );
    await waitFor(() => received() === 60, { label: "tout reçu" });
    assert.ok(Date.now() - started < 2_000, `60 messages en ${Date.now() - started} ms`);
    assert.deepEqual(drops, []);
  });

  it("pair lointain : sa file attend, il demande plexus:limits et accélère", async () => {
    const identities = await Promise.all(["a", "b", "c"].map(() => PlexusIdentity.generate()));
    const [aId, bId, cId] = identities.map((identity) => identity.nodeId);
    const only = (...allowed: string[]): Partial<PlexusConfig> => ({
      acceptPeer: (peer) => allowed.includes(peer.nodeId),
    });
    // Sous charge, la question `plexus:limits` peut dépasser les 500 ms des tests, et la réponse
    // tarder assez pour que la fin de la file dépasse les 5 s d'attente par défaut.
    const a = await mesh.create("a", {
      identity: identities[0],
      ...only(bId),
      requestTimeoutMs: 3_000,
      rate: { queue: { maxWaitMs: 15_000 } },
    });
    const b = await mesh.create("b", { identity: identities[1], ...only(aId, cId) });
    const c = await mesh.create("c", {
      identity: identities[2],
      ...only(bId),
      rate: slowExcept(aId),
      pendingTtlMs: 3_000,
    });
    await Promise.all([a.join(), b.join(), c.join()]);
    // Dans les deux sens : C doit connaître l'utilisateur de A pour lui répondre sa surcharge.
    await waitFor(
      () =>
        routeTo(a, c)?.state === "routed" &&
        routeTo(a, c)?.distance === 2 &&
        routeTo(c, a)?.state === "routed",
      { label: "routes A ⇄ C par B", timeoutMs: 10_000 },
    );
    assert.equal(internals(a).router.get(cId)?.advert.limits?.perOrigin.messages, 10);

    const { drops, received } = receiver(c);
    const started = Date.now();
    // À la limite publique (10 / s), 100 messages prendraient plus de 10 s.
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => a.send({ to: cId, type: "flot", body: i })),
    );
    await waitFor(() => received() === 100, { label: "tout reçu", timeoutMs: 15_000 });
    // Sans la réponse, il faudrait au moins 10 s.
    assert.ok(Date.now() - started < 8_000, `100 messages en ${Date.now() - started} ms`);
    assert.deepEqual(drops, []);
    assert.equal(internals(a).limitAnswers.get(cId)?.limits?.perOrigin.messages, 1_000);
  });
});
