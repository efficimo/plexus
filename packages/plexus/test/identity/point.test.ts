import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { compressKey, decompressKey } from "../../src/identity/point.js";

describe("Clé publique compressée", () => {
  it("revient à l'identique, quelle que soit la parité", async () => {
    const parities = new Set<number>();
    for (let i = 0; i < 24; i++) {
      const { publicKey } = await PlexusIdentity.generate();
      const bytes = compressKey(publicKey);
      assert.equal(bytes.length, 33);
      parities.add(bytes[0] as number);
      const { kty, crv, x, y } = publicKey;
      assert.deepEqual(decompressKey(bytes), { kty, crv, x, y });
    }
    assert.deepEqual([...parities].sort(), [2, 3]);
  });

  it("refuse ce qui n'est pas un point de la courbe", async () => {
    const bytes = compressKey((await PlexusIdentity.generate()).publicKey);
    assert.throws(() => decompressKey(bytes.slice(1)), TypeError);
    assert.throws(() => decompressKey(new Uint8Array([4, ...bytes.slice(1)])), TypeError);
    // x ≥ p : seconde écriture d'un même point.
    assert.throws(() => decompressKey(new Uint8Array([2, ...Array(32).fill(255)])), TypeError);
    // x = 1 n'a pas de y sur P-256.
    const one = new Uint8Array(33);
    one.set([2]);
    one[32] = 1;
    assert.throws(() => decompressKey(one), TypeError);
  });
});
