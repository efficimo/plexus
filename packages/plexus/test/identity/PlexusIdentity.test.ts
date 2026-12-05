import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentityError } from "../../src/errors.js";
import { exportIdentityBackup, importIdentityBackup } from "../../src/identity/backup.js";
import { canonicalBytes } from "../../src/identity/encoding.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";

const FAST = { iterations: 1_000 };

describe("PlexusIdentity", () => {
  it("le nodeId est l'empreinte stable de la clé publique", async () => {
    const identity = await PlexusIdentity.generate();
    assert.match(identity.nodeId, /^[0-9a-f]{32}$/);
    assert.equal(await PlexusIdentity.nodeIdOf(identity.publicKey), identity.nodeId);
    const other = await PlexusIdentity.generate();
    assert.notEqual(other.nodeId, identity.nodeId);
  });

  it("signe ; la vérification rejette une donnée, une signature ou une clé différente", async () => {
    const identity = await PlexusIdentity.generate();
    const other = await PlexusIdentity.generate();
    const data = canonicalBytes(["hello", 1]);
    const signature = await identity.sign(data);
    assert.equal(await PlexusIdentity.verify(identity.publicKey, data, signature), true);
    assert.equal(
      await PlexusIdentity.verify(identity.publicKey, canonicalBytes(["hello", 2]), signature),
      false,
    );
    assert.equal(await PlexusIdentity.verify(other.publicKey, data, signature), false);
    assert.equal(await PlexusIdentity.verify(identity.publicKey, data, "not-base64!"), false);
  });

  it("les clés privées sont non extractibles", async () => {
    const { signingKey, agreementKey, exportKey } = (await PlexusIdentity.generate()).toKeys();
    assert.equal(signingKey.extractable, false);
    assert.equal(agreementKey.extractable, false);
    assert.equal(exportKey, undefined);
    await assert.rejects(crypto.subtle.exportKey("pkcs8", signingKey));
  });

  it("ECDH : les deux pairs obtiennent le même secret avec la même paire de clés", async () => {
    const alice = await PlexusIdentity.generate();
    const bob = await PlexusIdentity.generate();
    const a = new Uint8Array(await alice.deriveSharedSecret(bob.publicKey));
    const b = new Uint8Array(await bob.deriveSharedSecret(alice.publicKey));
    assert.equal(a.length, 32);
    assert.deepEqual(a, b);
  });

  it("une identité non exportable refuse l'export", async () => {
    const identity = await PlexusIdentity.generate();
    assert.equal(identity.exportable, false);
    await assert.rejects(exportIdentityBackup(identity, "secret", FAST), PlexusIdentityError);
  });
});

describe("Sauvegarde d'identité", () => {
  it("aller-retour : même nodeId, même capacité de signature", async () => {
    const identity = await PlexusIdentity.generate({ exportable: true });
    const backup = await exportIdentityBackup(identity, "phrase secrète", FAST);
    assert.equal(backup.nodeId, identity.nodeId);
    assert.ok(!JSON.stringify(backup).includes("phrase"));

    const restored = await importIdentityBackup(
      JSON.parse(JSON.stringify(backup)),
      "phrase secrète",
    );
    assert.equal(restored.nodeId, identity.nodeId);
    assert.equal(restored.exportable, false);
    const data = canonicalBytes(["x"]);
    assert.ok(await PlexusIdentity.verify(identity.publicKey, data, await restored.sign(data)));
  });

  it("rejette une mauvaise phrase de passe et un format inconnu", async () => {
    const identity = await PlexusIdentity.generate({ exportable: true });
    const backup = await exportIdentityBackup(identity, "bonne", FAST);
    await assert.rejects(importIdentityBackup(backup, "mauvaise"), PlexusIdentityError);
    await assert.rejects(importIdentityBackup({ format: "autre" }, "bonne"), PlexusIdentityError);
  });

  it("rejette une sauvegarde dont la clé ne correspond pas au nodeId annoncé", async () => {
    const identity = await PlexusIdentity.generate({ exportable: true });
    const backup = await exportIdentityBackup(identity, "p", FAST);
    await assert.rejects(
      importIdentityBackup({ ...backup, nodeId: "0".repeat(32) }, "p"),
      /does not match/,
    );
  });
});
