import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createLobbyServer } from "@efficimo/plexus-local-lobby";
import { PlexusLobbyError } from "../../src/errors.js";
import type { PlexusUser } from "../../src/identity/user.js";
import { HttpLobby } from "../../src/lobby/HttpLobby.js";

const key = { kty: "EC" as const, crv: "P-256" as const, x: "x", y: "y" };
/** Opaque pour le lobby : seuls les nœuds vérifient l'utilisateur. */
const user = {} as PlexusUser;

describe("HttpLobby contre le lobby local", () => {
  const server = createLobbyServer();
  let lobby: HttpLobby;
  let url: string;

  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    lobby = HttpLobby.create(url);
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
    await lobby.announce(entry);
    assert.deepEqual(await lobby.list(), [entry]);
    await lobby.withdraw("a");
    assert.deepEqual(await lobby.list(), []);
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
    await lobby.signal(message);
    assert.deepEqual(await lobby.drainSignals("b/c"), [message]);
    assert.deepEqual(await lobby.drainSignals("b/c"), []);
  });

  it("lève PlexusLobbyError sur une réponse en erreur", async () => {
    const invalid = HttpLobby.create(`${url}/nowhere`);
    await assert.rejects(invalid.list(), PlexusLobbyError);
    await assert.rejects(
      lobby.announce({
        nodeId: "",
        instanceId: "i",
        user,
        freeSlots: 1,
        publishedAt: 0,
        publicKey: key,
        signature: "s",
      }),
      (error: PlexusLobbyError) => error.status === 400,
    );
  });

  it("ajoute les en-têtes fournis et passe par le fetch fourni", async () => {
    const seen: Headers[] = [];
    const custom = HttpLobby.create(url, {
      headers: { authorization: "Bearer t" },
      fetch: (input, init) => {
        seen.push(new Headers(init?.headers));
        return fetch(input, init);
      },
      discoveryIntervalMs: 50,
    });
    assert.deepEqual(custom.intervals, { discoveryIntervalMs: 50 });
    await custom.list();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].get("authorization"), "Bearer t");
  });
});
