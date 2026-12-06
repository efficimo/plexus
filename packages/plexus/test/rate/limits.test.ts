import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusRemoteError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { Plexus } from "../../src/Plexus.js";
import {
  RATE_PRESETS,
  RateLimiter,
  type RateOptions,
  resolveRate,
  TokenBucket,
} from "../../src/rate/limits.js";
import type { DropReason } from "../../src/types.js";
import { connectedIds, memoryMesh, routeTo, waitFor } from "../helpers.js";

/** Une horloge qu'on avance à la main. */
function clock(start = 0) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("Limites de débit : configuration", () => {
  it("balanced par défaut ; un preset ; false coupe tout", () => {
    assert.deepEqual(resolveRate(undefined), RATE_PRESETS.balanced);
    assert.deepEqual(resolveRate("strict"), RATE_PRESETS.strict);
    assert.equal(resolveRate(false), undefined);
  });

  it("un champ précisé remplace celui du preset, sous-champ par sous-champ", () => {
    const rate = resolveRate({ preset: "trusted", perOrigin: { broadcasts: 50 } });
    assert.deepEqual(rate?.perOrigin, { ...RATE_PRESETS.trusted.perOrigin, broadcasts: 50 });
    assert.deepEqual(rate?.perLink, RATE_PRESETS.trusted.perLink);
    // Sans preset : balanced comme base.
    assert.equal(resolveRate({ relayFactor: 2 })?.perOrigin.messages, 50);
    // Les presets ne sont jamais modifiés.
    assert.equal(RATE_PRESETS.trusted.perOrigin.broadcasts, 20);
  });

  it("refuse un preset inconnu", () => {
    assert.throws(() => resolveRate("lax" as RateOptions), TypeError);
    assert.throws(() => resolveRate({ preset: "lax" } as unknown as RateOptions), TypeError);
  });
});

describe("Limites de débit : seaux", () => {
  it("un seau se vide, puis se remplit au débit prévu, sans dépasser sa rafale", () => {
    const bucket = new TokenBucket(10, 20, 0);
    for (let i = 0; i < 20; i++) assert.ok(bucket.take(1, 0));
    assert.equal(bucket.take(1, 0), false);
    assert.equal(bucket.retryAfter(1, 0), 100);
    assert.ok(bucket.take(1, 100));
    assert.equal(bucket.available(60_000), 20);
  });

  it("par lien : en trames et en octets", () => {
    const time = clock();
    const limiter = new RateLimiter(
      resolveRate({ perLink: { messages: 2, burst: 2, bytes: 100 } }) as never,
      time.now,
    );
    assert.ok(limiter.admitFrame("n1", 10));
    assert.ok(limiter.admitFrame("n1", 10));
    assert.equal(limiter.admitFrame("n1", 10), false, "plus de trame");
    assert.ok(limiter.admitFrame("n2", 10), "chaque lien a son seau");
    time.advance(1_000);
    assert.equal(limiter.admitFrame("n2", 500), false, "trop d'octets d'un coup");
    limiter.forgetLink("n1");
    assert.ok(limiter.admitFrame("n1", 10));
  });

  it("par origine : messages, broadcasts et relais ont chacun leur seau", () => {
    const time = clock();
    const limiter = new RateLimiter(
      resolveRate({ perOrigin: { messages: 1, burst: 1, broadcasts: 1 }, relayFactor: 3 }) as never,
      time.now,
    );
    assert.equal(limiter.admit("u1", "delivered", false), undefined);
    assert.deepEqual(limiter.admit("u1", "delivered", false), { retryAfter: 1_000 });
    assert.equal(limiter.admit("u1", "broadcast", false), undefined);
    for (let i = 0; i < 3; i++) assert.equal(limiter.admit("u1", "relayed", false), undefined);
    assert.ok(limiter.admit("u1", "relayed", false));
    assert.equal(limiter.admit("u2", "delivered", false), undefined, "un autre utilisateur");
  });

  it("étrangers : mille identités se partagent un seul seau, les connus n'y touchent pas", () => {
    const limiter = new RateLimiter(
      resolveRate({ strangers: { messages: 5, burst: 5 } }) as never,
      clock().now,
    );
    const admitted = Array.from({ length: 1_000 }, (_, i) =>
      limiter.admit(`sybil-${i}`, "delivered", true),
    ).filter((refusal) => refusal === undefined);
    assert.equal(admitted.length, 5);
    assert.equal(limiter.admit("friend", "delivered", false), undefined);
  });

  it("requêtes en cours, et refus bornés à deux fois la limite", () => {
    const limiter = new RateLimiter(
      resolveRate({ perOrigin: { messages: 2, burst: 2, requests: 2 } }) as never,
      clock().now,
    );
    assert.ok(limiter.startRequest("u1"));
    assert.ok(limiter.startRequest("u1"));
    assert.equal(limiter.startRequest("u1"), false);
    limiter.endRequest("u1");
    assert.ok(limiter.startRequest("u1"));

    assert.ok(limiter.mayRefuse("u1"));
    assert.ok(limiter.mayRefuse("u1"));
    assert.equal(limiter.mayRefuse("u1"), false);
  });
});

describe("Limites de débit : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  async function pair(rate: RateOptions) {
    const a = await mesh.create("a", { rate: false });
    const b = await mesh.create("b", { rate });
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1, {
      label: "lien direct",
    });
    const drops: DropReason[] = [];
    b.onMessageDropped.subscribe(({ reason }) => drops.push(reason));
    return { a, b, drops };
  }

  it("au-delà de sa limite, un utilisateur voit ses messages abandonnés (rateLimited)", async () => {
    const { a, b, drops } = await pair({ perOrigin: { messages: 1, burst: 5 } });
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    for (let i = 0; i < 20; i++) await a.send({ to: b.nodeId, type: "spam", body: i });
    await waitFor(() => received + drops.length === 20, { label: "tri" });
    assert.ok(received >= 5 && received <= 6, `reçus : ${received}`);
    assert.ok(drops.every((reason) => reason === "rateLimited"));
  });

  it("une requête hors limite échoue chez l'appelant avec RATE_LIMITED et retryAfter", async () => {
    const { a, b } = await pair({ perOrigin: { messages: 1, burst: 1 } });
    b.onRequest.subscribe(({ reply }) => reply("ok"));
    assert.equal(await a.request({ to: b.nodeId, type: "ping" }), "ok");
    await assert.rejects(a.request({ to: b.nodeId, type: "ping" }), (error) => {
      assert.ok(error instanceof PlexusRemoteError);
      const payload = error.payload as { error: string; retryAfter: number };
      assert.equal(payload.error, "RATE_LIMITED");
      assert.ok(payload.retryAfter > 0 && payload.retryAfter <= 1_000);
      return true;
    });
  });

  it("requêtes en cours : la suivante est refusée tant que les premières attendent", async () => {
    const { a, b } = await pair({ perOrigin: { requests: 2 } });
    const pending: (() => void)[] = [];
    b.onRequest.subscribe(({ reply }) => pending.push(() => reply("fini")));
    const first = a.request({ to: b.nodeId, type: "slow", timeout: 3_000 });
    const second = a.request({ to: b.nodeId, type: "slow", timeout: 3_000 });
    await waitFor(() => pending.length === 2, { label: "deux requêtes en cours" });
    await assert.rejects(a.request({ to: b.nodeId, type: "slow" }), PlexusRemoteError);
    for (const reply of pending.splice(0)) reply();
    assert.deepEqual(await Promise.all([first, second]), ["fini", "fini"]);
    // Les places sont rendues.
    const third = a.request({ to: b.nodeId, type: "slow" });
    await waitFor(() => pending.length === 1, { label: "place rendue" });
    pending[0]();
    assert.equal(await third, "fini");
  });

  it("par lien : un voisin qui inonde est coupé avant décodage, et signalé", async () => {
    const { a, b } = await pair({ perLink: { messages: 5, burst: 5 } });
    const reports: string[] = [];
    b.onError.subscribe(({ context }) => reports.push(context));
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    for (let i = 0; i < 30; i++) await a.send({ to: b.nodeId, type: "spam", body: i });
    await waitFor(() => reports.length > 0, { label: "signalement" });
    assert.ok(received < 30, `reçus : ${received}`);
    assert.equal(reports[0], `rate limit ${a.nodeId}`);
  });

  it("rate: false : aucune limite", async () => {
    const { a, b, drops } = await pair(false);
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    for (let i = 0; i < 300; i++) await a.send({ to: b.nodeId, type: "flot", body: i });
    await waitFor(() => received === 300, { label: "tout reçu" });
    assert.deepEqual(drops, []);
  });

  it("un relais limite les broadcasts de chaque origine : le flood s'arrête au premier saut", async () => {
    const ids = await Promise.all([0, 1, 2].map(() => PlexusIdentity.generate()));
    const neighbours = (i: number) => (peer: { nodeId: string }) =>
      [ids[i - 1], ids[i + 1]].some((id) => id?.nodeId === peer.nodeId);
    const [a, b, c]: Plexus[] = await Promise.all(
      ids.map((identity, i) =>
        mesh.create(`n${i}`, {
          identity,
          acceptPeer: neighbours(i),
          // Rafale des broadcasts : deux fois leur débit.
          rate: i === 1 ? { perOrigin: { broadcasts: 1 } } : false,
        }),
      ),
    );
    await Promise.all([a, b, c].map((node) => node.join()));
    await waitFor(() => routeTo(a, c)?.distance === 2, { label: "route a — c" });
    let atC = 0;
    c.onMessageReceived.subscribe(() => atC++);
    let atB = 0;
    b.onMessageReceived.subscribe(() => atB++);
    for (let i = 0; i < 5; i++) await a.broadcast({ type: "news", body: i });
    await waitFor(() => atB >= 2, { label: "rafale" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(atB, 2);
    assert.equal(atC, 2);
  });
});
