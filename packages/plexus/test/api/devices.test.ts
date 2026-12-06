import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ConnectOptions } from "../../src/api/connect.js";
import { decodeInvite, encodeInvite } from "../../src/api/devices.js";
import type { Mesh } from "../../src/api/Mesh.js";
import { PlexusInviteError, PlexusStateError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import type { KeyValueStorage } from "../../src/identity/stores/EncryptedIdentityStore.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import { waitFor } from "../helpers.js";

function mapStorage(): KeyValueStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];
  return {
    async connect(
      name: string,
      options: Omit<ConnectOptions, "identity"> & {
        node?: PlexusIdentity;
        identity?: ConnectOptions["identity"];
      } = {},
    ): Promise<Mesh> {
      const node = options.node ?? (await PlexusIdentity.generate());
      const mesh = await Plexus.connect(lobby, {
        profile: { name },
        ...options,
        identity: { store: "memory", ...options.identity, node },
        transport: new MemoryTransport(network, node.nodeId),
        timing: {
          connectTimeoutMs: 500,
          retryDelayMs: 100,
          requestTimeoutMs: 1_000,
          routeAdvertIntervalMs: 100,
          pendingTtlMs: 2_000,
          enrollTimeoutMs: 3_000,
        },
      });
      meshes.push(mesh);
      return mesh;
    },
    async teardown() {
      await Promise.all(meshes.map((mesh) => mesh.close()));
    },
  };
}

const otherNodes = (mesh: Mesh) => mesh.me.user.nodes.getValue().map((peer) => peer.nodeId);

describe("Appareils : invitation et profil relayé", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  it("un appareil invité rejoint l'utilisateur sans recevoir sa clé", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const invite = await laptop.me.user.inviteDevice();
    assert.ok(invite.expiresAt > Date.now());

    const phone = await w.connect("ignored", { invite: invite.token });
    assert.equal(phone.me.user.userId, laptop.me.user.userId);
    assert.equal(phone.me.user.holdsKey, false);
    assert.equal(phone.storage.user, "invited");
    assert.equal(phone.me.user.profile.getValue().name, "alice", "profil de l'utilisateur");
    await waitFor(() => otherNodes(laptop).includes(phone.me.nodeId), { label: "nœud vu" });
    await waitFor(() => otherNodes(phone).includes(laptop.me.nodeId), { label: "invitant vu" });
    await assert.rejects(phone.me.user.exportBackup("secret"), PlexusStateError);
  });

  it("une invitation ne sert qu'une fois, et pas après expiration", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const invite = await laptop.me.user.inviteDevice();
    await w.connect("phone", { invite: invite.token });
    await assert.rejects(w.connect("thief", { invite: invite.token }), PlexusInviteError);

    const short = await laptop.me.user.inviteDevice({ ttlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await assert.rejects(w.connect("late", { invite: short.token }), PlexusInviteError);

    const forged = encodeInvite({ ...decodeInvite(invite.token), secret: "x".repeat(43) });
    await assert.rejects(w.connect("forger", { invite: forged }), PlexusInviteError);
    await assert.rejects(w.connect("junk", { invite: "not-an-invite" }), PlexusInviteError);
  });

  it("confirm : les deux côtés voient le même code, et l'invitant peut refuser", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const seen: { code: string; nodeId: string }[] = [];
    const accepted = await laptop.me.user.inviteDevice({
      confirm: (request) => {
        seen.push(request);
        return true;
      },
    });
    let shown = "";
    const phone = await w.connect("phone", {
      invite: accepted.token,
      onInviteCode: (code) => {
        shown = code;
      },
    });
    assert.match(shown, /^\d{6}$/);
    assert.deepEqual(seen, [{ code: shown, nodeId: phone.me.nodeId }]);

    const declined = await laptop.me.user.inviteDevice({ confirm: () => false });
    await assert.rejects(w.connect("other", { invite: declined.token }), /declined/);
  });

  it("refuse une invitation dans un navigateur qui détient déjà une clé utilisateur", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const invite = await laptop.me.user.inviteDevice();
    const namespace = `ns-${crypto.randomUUID()}`;
    const existing = await w.connect("bob", { identity: { store: "auto", namespace } });
    assert.equal(existing.storage.user, "indexeddb");
    await assert.rejects(
      w.connect("bob-tab", { invite: invite.token, identity: { store: "auto", namespace } }),
      PlexusStateError,
    );
  });

  it("setProfile et inviteDevice passent par un appareil qui détient la clé", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const phone = await w.connect("phone", {
      invite: (await laptop.me.user.inviteDevice()).token,
    });
    await waitFor(() => otherNodes(phone).includes(laptop.me.nodeId), { label: "invitant vu" });

    await phone.me.user.setProfile({ name: "Alice B." });
    assert.equal(phone.me.user.profile.getValue().name, "Alice B.");
    assert.equal(laptop.me.user.profile.getValue().name, "Alice B.");

    await assert.rejects(phone.me.user.inviteDevice({ confirm: () => true }), PlexusStateError);
    const relayed = await phone.me.user.inviteDevice();
    assert.equal(decodeInvite(relayed.token).nodeId, laptop.me.nodeId);
    const tablet = await w.connect("tablet", { invite: relayed.token });
    assert.equal(tablet.me.user.userId, laptop.me.user.userId);

    await laptop.close();
    await waitFor(() => !otherNodes(phone).includes(laptop.me.nodeId), { label: "invitant parti" });
    await assert.rejects(phone.me.user.setProfile({ name: "x" }), PlexusStateError);
  });

  it("les autres onglets d'un appareil invité rejoignent le même utilisateur, sans invitation", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const browser = {
      store: "auto" as const,
      namespace: `ns-${crypto.randomUUID()}`,
      storage: mapStorage(),
    };
    const firstTab = await PlexusIdentity.generate();
    const phone = await w.connect("phone", {
      node: firstTab,
      identity: browser,
      invite: (await laptop.me.user.inviteDevice()).token,
    });

    // Nouvel onglet : même navigateur (clé d'appareil et délégation), autre nœud.
    const secondTab = await w.connect("tab", { identity: browser });
    assert.equal(secondTab.me.user.userId, laptop.me.user.userId);
    assert.equal(secondTab.storage.user, "invited");

    // Rechargement du premier onglet : son certificat est gardé, sans repasser par la clé.
    await phone.close();
    await laptop.close();
    const reloaded = await w.connect("phone", { node: firstTab, identity: browser });
    assert.equal(reloaded.me.user.userId, laptop.me.user.userId);
    assert.equal(reloaded.me.user.holdsKey, false);
  });

  it("un appareil invité garde le dernier profil adopté d'un démarrage à l'autre", async () => {
    w = world();
    const laptop = await w.connect("alice");
    const browser = {
      store: "auto" as const,
      namespace: `ns-${crypto.randomUUID()}`,
      storage: mapStorage(),
    };
    const tab = await PlexusIdentity.generate();
    const phone = await w.connect("phone", {
      node: tab,
      identity: browser,
      invite: (await laptop.me.user.inviteDevice()).token,
    });
    await waitFor(() => otherNodes(phone).includes(laptop.me.nodeId), { label: "invitant vu" });

    // Renommage depuis l'appareil qui détient la clé : l'invité adopte le nouveau profil.
    await laptop.me.user.setProfile({ name: "Alice B." });
    await waitFor(() => phone.me.user.profile.getValue().name === "Alice B.", {
      label: "profil adopté",
    });

    // Redémarrage sans l'invitant : le profil rangé est le dernier adopté.
    await phone.close();
    await laptop.close();
    const reloaded = await w.connect("phone", { node: tab, identity: browser });
    assert.equal(reloaded.me.user.profile.getValue().name, "Alice B.");
  });

  it("le préfixe plexus: est réservé", async () => {
    w = world();
    const mesh = await w.connect("alice");
    assert.throws(() => mesh.handle("plexus:invite", () => 0), PlexusStateError);
  });
});
