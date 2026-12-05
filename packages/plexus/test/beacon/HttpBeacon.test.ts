import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createLobbyServer } from "@efficimo/plexus-local-lobby";
import { HttpBeacon } from "../../src/beacon/HttpBeacon.js";
import { PlexusBeaconError } from "../../src/errors.js";
import type { PlexusUser } from "../../src/identity/user.js";

const key = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
/** Opaque pour le lobby : seuls les nœuds vérifient l'utilisateur. */
const user = {} as PlexusUser;

describe("HttpBeacon contre le lobby local", () => {
  const server = createLobbyServer();
  let beacon: HttpBeacon;
  let url: string;

  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    beacon = new HttpBeacon({ url });
  });

  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("announce, list, withdraw", async () => {
    const entry = {
      nodeId: "a",
      instanceId: "i",
      user,
      freeSlots: 3,
      publishedAt: 1,
      publicKey: key,
      signature: "s",
    };
    await beacon.announce(entry);
    assert.deepEqual(await beacon.list(), [entry]);
    await beacon.withdraw("a");
    assert.deepEqual(await beacon.list(), []);
  });

  it("signal puis drainSignals, une seule fois", async () => {
    const message = {
      from: "a",
      fromInstanceId: "i",
      fromUser: user,
      to: "b/c",
      sessionId: "s1",
      kind: "offer" as const,
      sdp: "v=0",
      sentAt: 1,
      publicKey: key,
      signature: "s",
    };
    await beacon.signal(message);
    assert.deepEqual(await beacon.drainSignals("b/c"), [message]);
    assert.deepEqual(await beacon.drainSignals("b/c"), []);
  });

  it("lève PlexusBeaconError sur une réponse en erreur", async () => {
    const invalid = new HttpBeacon({ url: `${url}/nowhere` });
    await assert.rejects(invalid.list(), PlexusBeaconError);
    await assert.rejects(
      beacon.announce({
        nodeId: "",
        instanceId: "i",
        user,
        freeSlots: 1,
        publishedAt: 0,
        publicKey: key,
        signature: "s",
      }),
      (error: PlexusBeaconError) => error.status === 400,
    );
  });
});
