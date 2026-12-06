import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Plexus } from "../../src/Plexus.js";
import { RateLimiter, type RateOptions, resolveRate } from "../../src/rate/limits.js";
import type { AnnouncedLimits } from "../../src/wire.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

const frozen = () => 0;
const limiter = (options: RateOptions) => new RateLimiter(resolveRate(options) as never, frozen);
const from = (nodeId: string, direct = false) => ({ nodeId, direct });

describe("Vider le cache de rate.for : le limiteur", () => {
  it("une surcharge retirée cesse d'agir ; les autres utilisateurs gardent la leur", () => {
    const team = new Set(["friend", "mate"]);
    let calls = 0;
    const rate = limiter({
      perOrigin: { messages: 1, burst: 1 },
      for: ({ userId }) => {
        calls++;
        return team.has(userId) ? { perOrigin: { messages: 3, burst: 3 } } : undefined;
      },
    });
    assert.equal(rate.overridden("friend"), false, "pas encore rencontré");
    rate.admit("friend", "delivered", false, "chat", from("f"));
    rate.admit("mate", "delivered", false, "chat", from("m"));
    assert.equal(rate.overridden("friend"), true);
    assert.equal(calls, 2);

    team.delete("friend");
    rate.refresh("friend");
    assert.equal(rate.limitsFor("friend", from("f")).perOrigin.messages, 1);
    assert.equal(rate.overridden("friend"), false);
    assert.equal(rate.overridden("mate"), true, "mate n'est pas recalculé");
    assert.equal(calls, 3);
  });

  it("rend les voisins directs de l'utilisateur et règle leur limite par lien", () => {
    const team = new Set(["friend"]);
    const rate = limiter({
      perLink: { messages: 1, burst: 1 },
      for: ({ userId }) => (team.has(userId) ? { perLink: { messages: 3, burst: 3 } } : undefined),
    });
    rate.meetLink("f1", "friend");
    rate.meetLink("f2", "friend");
    rate.meetLink("o1", "other");
    for (let i = 0; i < 3; i++) assert.ok(rate.admitFrame("f1", 10));
    assert.equal(rate.admitFrame("f1", 10), false);

    team.delete("friend");
    assert.deepEqual(rate.refresh("friend").sort(), ["f1", "f2"]);
    // Seau neuf, à la base globale : un jeton, pas trois.
    assert.ok(rate.admitFrame("f1", 10));
    assert.equal(rate.admitFrame("f1", 10), false);

    team.add("other");
    assert.deepEqual(rate.refresh().sort(), ["f1", "f2", "o1"], "sans argument : tous");
    assert.equal(rate.meetLink("o1", "other").messages, 3);
  });
});

describe("Vider le cache de rate.for : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  type Internals = { peers: Map<string, { limits?: { origin?: AnnouncedLimits } }> };
  const originOf = (node: Plexus, peer: Plexus) =>
    (node as unknown as Internals).peers.get(peer.nodeId)?.limits?.origin;

  it("un voisin direct reçoit la nouvelle trame limits", async () => {
    const team = new Set<string>();
    const a = await mesh.create("a");
    const b = await mesh.create("b", {
      rate: {
        perOrigin: { messages: 10 },
        for: ({ userId }) => (team.has(userId) ? { perOrigin: { messages: 1_000 } } : undefined),
      },
    });
    team.add(a.userId);
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => connectedIds(a).length === 1 && originOf(a, b) !== undefined, {
      label: "lien et trame limits surchargée",
    });
    assert.equal(originOf(a, b)?.perOrigin.messages, 1_000);

    team.delete(a.userId);
    b.refreshRates(a.userId);
    await waitFor(() => originOf(a, b) === undefined, { label: "surcharge retirée" });

    team.add(a.userId);
    b.refreshRates();
    await waitFor(() => originOf(a, b)?.perOrigin.messages === 1_000, {
      label: "surcharge rendue",
    });
  });
});
