import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlexusIdentity } from "../src/identity/PlexusIdentity.js";
import { createPlexusUser } from "../src/identity/user.js";
import { signEnvelope } from "../src/messaging/envelope.js";
import {
  ControlFrameSchema,
  MAX_AVOID,
  PlexusEnvelopeSchema,
  PlexusUserSchema,
  UserMetadataSchema,
} from "../src/wire.js";

const roundTrip = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));

describe("Schémas des formats réseau", () => {
  it("accepte une enveloppe signée, sans corps, et retire les champs inconnus", async () => {
    const identity = await PlexusIdentity.generate();
    const envelope = await signEnvelope(
      identity,
      { from: identity.nodeId, to: "b", type: "T" },
      undefined,
      16,
    );
    const parsed = PlexusEnvelopeSchema.parse({ ...(roundTrip(envelope) as object), extra: "x" });
    assert.equal(parsed.msgId, envelope.msgId);
    assert.equal("extra" in parsed, false);
  });

  it("rejette une liste avoid trop longue, des sauts mal formés ou une clé d'un autre type", async () => {
    const identity = await PlexusIdentity.generate();
    const envelope = roundTrip(
      await signEnvelope(identity, { from: identity.nodeId, to: "b", type: "T" }, 1, 16),
    ) as Record<string, unknown>;
    const ids = Array.from({ length: MAX_AVOID + 1 }, (_, i) => `n${i}`);
    assert.equal(PlexusEnvelopeSchema.safeParse({ ...envelope, avoid: ids }).success, false);
    assert.equal(
      PlexusEnvelopeSchema.safeParse({ ...envelope, hops: [{ nodeId: 1 }] }).success,
      false,
    );
    const publicKey = { ...(envelope.publicKey as object), crv: "P-384" };
    assert.equal(PlexusEnvelopeSchema.safeParse({ ...envelope, publicKey }).success, false);
    assert.equal(PlexusEnvelopeSchema.safeParse({ ...envelope, maxHops: -1 }).success, false);
  });

  it("borne les métadonnées et refuse un profil qui n'est pas un objet", async () => {
    const identity = await PlexusIdentity.generate();
    const user = roundTrip(await createPlexusUser(identity, identity, { name: "a" })) as {
      profile: Record<string, unknown>;
    };
    assert.equal(PlexusUserSchema.safeParse(user).success, true);
    const profile = { ...user.profile, metadata: ["a"] };
    assert.equal(PlexusUserSchema.safeParse({ ...user, profile }).success, false);
    assert.equal(UserMetadataSchema.safeParse({ blob: "x".repeat(4_096) }).success, false);
  });

  it("distingue les trames de contrôle par leur champ control", () => {
    assert.equal(
      ControlFrameSchema.safeParse({ control: "withdraw", nodeIds: ["a"] }).success,
      true,
    );
    assert.equal(
      ControlFrameSchema.safeParse({ control: "withdraw", nodeIds: [1] }).success,
      false,
    );
    assert.equal(ControlFrameSchema.safeParse({ control: "routes", offers: [{}] }).success, false);
    assert.equal(ControlFrameSchema.safeParse({ control: "other" }).success, false);
  });
});
