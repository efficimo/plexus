import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { ExpiringMap, SeenMessages } from "../../src/messaging/dedup.js";
import { signEnvelope, verifyEnvelope } from "../../src/messaging/envelope.js";

function clock(start = 1_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("ExpiringMap", () => {
  it("garde une entrée jusqu'à son échéance, puis l'oublie", () => {
    const time = clock();
    const map = new ExpiringMap<string>({ now: time.now });
    map.set("a", "A", time.now() + 100);
    time.advance(100);
    assert.equal(map.get("a"), "A");
    time.advance(1);
    assert.equal(map.get("a"), undefined);
    map.set("b", "B", time.now() + 100);
    assert.equal(map.size, 1, "l'entrée expirée est retirée à l'écriture suivante");
  });

  it("delete retire une entrée avant son échéance", () => {
    const time = clock();
    const map = new ExpiringMap<true>({ now: time.now });
    map.set("a", true, time.now() + 1_000);
    map.delete("a");
    assert.equal(map.has("a"), false);
    assert.equal(map.size, 0);
  });

  it("au plafond, oublie la plus ancienne et le signale", () => {
    const time = clock();
    const forgotten: string[] = [];
    const map = new ExpiringMap<true>({
      now: time.now,
      maxEntries: 2,
      onOverflow: (key) => forgotten.push(key),
    });
    map.set("a", true, time.now() + 1_000);
    map.set("b", true, time.now() + 1_000);
    map.set("c", true, time.now() + 1_000);
    assert.deepEqual(forgotten, ["a"]);
    assert.equal(map.has("a"), false);
    assert.equal(map.has("c"), true);
  });
});

describe("SeenMessages", () => {
  it("garde un msgId toute la fenêtre anti-rejeu, quel que soit le trafic", () => {
    const time = clock();
    const seen = new SeenMessages(5 * 60_000, { now: time.now });
    assert.equal(seen.markIfNew("first", time.now()), true);
    // Bien plus que l'ancien plafond de 2 000 entrées.
    for (let i = 0; i < 10_000; i++) seen.markIfNew(`m${i}`, time.now());
    time.advance(5 * 60_000);
    assert.equal(seen.markIfNew("first", time.now() - 5 * 60_000), false);
    time.advance(1);
    // Au-delà, la fenêtre anti-rejeu rejette le message avant même ce contrôle.
    assert.equal(seen.has("first"), false);
  });

  it("l'échéance suit l'horodatage du message, pas l'instant de réception", () => {
    const time = clock(10_000);
    const seen = new SeenMessages(1_000, { now: time.now });
    seen.markIfNew("late", time.now() - 900);
    time.advance(101);
    assert.equal(seen.has("late"), false);
  });
});

describe("dedupId", () => {
  it("est couvert par la signature, et absent ne change pas la forme signée", async () => {
    const identity = await PlexusIdentity.generate();
    const stamps = { from: identity.nodeId, to: "broadcast", type: "T" };
    const plain = await signEnvelope(identity, stamps, { x: 1 }, 16);
    assert.equal(await verifyEnvelope(plain, identity.publicKey), true);
    assert.equal("dedupId" in plain.stamps, false);

    const keyed = await signEnvelope(identity, { ...stamps, dedupId: "op-1" }, { x: 1 }, 16);
    assert.equal(await verifyEnvelope(keyed, identity.publicKey), true);
    const swapped = { ...keyed, stamps: { ...keyed.stamps, dedupId: "op-2" } };
    assert.equal(await verifyEnvelope(swapped, identity.publicKey), false);
    const stripped = { ...keyed, stamps: { ...stamps } };
    assert.equal(await verifyEnvelope(stripped, identity.publicKey), false);
  });
});
