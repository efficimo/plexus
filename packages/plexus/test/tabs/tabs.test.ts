import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { defineChannel } from "../../src/api/channel.js";
import { type Mesh, NO_HANDLER } from "../../src/api/Mesh.js";
import { PlexusRemoteError, PlexusStateError } from "../../src/errors.js";
import { PlexusIdentity } from "../../src/identity/PlexusIdentity.js";
import { MemoryLobby } from "../../src/lobby/MemoryLobby.js";
import { Plexus } from "../../src/Plexus.js";
import { MemoryTabs } from "../../src/tabs/environment.js";
import { MemoryNetwork, MemoryTransport } from "../../src/transport/MemoryTransport.js";
import { waitFor } from "../helpers.js";

const TIMING = {
  connectTimeoutMs: 500,
  retryDelayMs: 100,
  requestTimeoutMs: 1_000,
  routeAdvertIntervalMs: 100,
  pendingTtlMs: 2_000,
  enrollTimeoutMs: 2_000,
};

function world() {
  const lobby = MemoryLobby.create({
    announceIntervalMs: 50,
    discoveryIntervalMs: 20,
    signalPollIntervalMs: 10,
  });
  const network = new MemoryNetwork();
  const meshes: Mesh[] = [];

  /** Un navigateur : ses onglets partagent un nœud et un utilisateur. */
  async function browser(name: string) {
    const tabs = new MemoryTabs();
    const user = await PlexusIdentity.generate({ exportable: true });
    const node = await PlexusIdentity.generate();
    return {
      user,
      async tab(options: { invite?: string; withoutUserKey?: boolean } = {}): Promise<Mesh> {
        const mesh = await Plexus.connect(lobby, {
          profile: { name },
          identity: {
            store: "memory",
            node,
            user: options.invite || options.withoutUserKey ? undefined : user,
          },
          invite: options.invite,
          transport: new MemoryTransport(network, node.nodeId),
          tabs,
          timing: TIMING,
        });
        meshes.push(mesh);
        return mesh;
      },
    };
  }

  /** Un nœud sans lobby ni onglets : seuls les signaux de l'application le relient. */
  async function alone(name: string): Promise<Mesh> {
    const node = await PlexusIdentity.generate();
    const mesh = await Plexus.connect({
      profile: { name },
      identity: { store: "memory", node },
      transport: new MemoryTransport(network, node.nodeId),
      tabs: "independent",
      timing: TIMING,
    });
    meshes.push(mesh);
    return mesh;
  }

  return {
    browser,
    alone,
    async teardown() {
      // Satellites d'abord, gateways ensuite.
      for (const mesh of [...meshes].reverse()) await mesh.close();
    },
  };
}

/** Comme `waitFor`, pour une condition qui demande un aller-retour. */
async function eventually(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const connected = (mesh: Mesh, nodeId: string) =>
  mesh.peers
    .getValue()
    .find((peer) => peer.nodeId === nodeId)
    ?.state.getValue() === "connected";

const rejectsWith = (code: string) => (error: unknown) => {
  assert.ok(error instanceof PlexusRemoteError);
  assert.equal((error.payload as { error?: string }).error, code);
  return true;
};

describe("Onglets : un nœud par navigateur", () => {
  let w: ReturnType<typeof world>;
  afterEach(async () => {
    await w.teardown();
  });

  async function setup() {
    w = world();
    const alice = await w.browser("alice");
    const first = await alice.tab();
    const second = await alice.tab();
    const bob = await (await w.browser("bob")).tab();
    await waitFor(() => connected(bob, first.me.nodeId) && connected(second, bob.me.nodeId), {
      label: "lien direct, vu des deux onglets",
    });
    return { alice, first, second, bob };
  }

  it("les onglets partagent un seul nœud, vu comme tel par les autres", async () => {
    const { first, second, bob } = await setup();
    assert.equal(first.me.role.getValue(), "gateway");
    assert.equal(second.me.role.getValue(), "satellite");
    assert.equal(second.me.nodeId, first.me.nodeId);
    assert.equal(second.me.user.userId, first.me.user.userId);
    assert.deepEqual(
      bob.peers.getValue().map((peer) => peer.nodeId),
      [first.me.nodeId],
    );
    assert.ok(first.plexus instanceof Plexus);
    assert.throws(() => second.plexus, PlexusStateError);
  });

  it("un message reçu arrive dans tous les onglets ; un satellite envoie par le gateway", async () => {
    const { first, second, bob } = await setup();
    const inbox = (mesh: Mesh) =>
      new Promise<unknown>((resolve) => mesh.subscribe((m) => resolve(m.body)));
    const both = Promise.all([inbox(first), inbox(second)]);
    await bob.send(first.me.nodeId, "hello", "tous");
    assert.deepEqual(await both, ["tous", "tous"]);

    const fromSatellite = inbox(bob);
    await second.send(bob.me.nodeId, "hi", "du satellite");
    assert.equal(await fromSatellite, "du satellite");
    assert.equal(await second.broadcast("ping", 1), 1);
  });

  it("la réponse revient au seul onglet qui a fait la requête", async () => {
    const { first, second, bob } = await setup();
    bob.handle<number, number>("double", ({ body }) => body * 2);
    assert.equal(await second.request(bob.me.nodeId, "double", 21), 42);
    assert.equal(await first.request(bob.me.nodeId, "double", 2), 4);
  });

  it("une requête va au plus ancien onglet qui la traite ; un canal peut être propre à un onglet", async () => {
    const { first, second, bob } = await setup();
    const target = first.me.nodeId;
    const answer = (type: string, body?: unknown) =>
      bob.request(target, type, body).catch((error: PlexusRemoteError) => error.payload);

    second.handle("who", () => "second");
    await eventually(async () => (await answer("who")) === "second", "handler du satellite");
    first.handle("who", () => "first");
    assert.equal(await bob.request(target, "who"), "first");

    second
      .channel(defineChannel<never, string>("edit:abc"))
      .handle(({ body }) => `édité : ${body}`);
    await eventually(async () => (await answer("edit:abc", "x")) === "édité : x", "canal");

    await second.close();
    await eventually(
      async () => ((await answer("edit:abc", "z")) as { error?: string }).error === NO_HANDLER,
      "canal fermé avec l'onglet",
    );
    await assert.rejects(bob.request(target, "edit:abc", "z"), rejectsWith(NO_HANDLER));
    assert.equal(await bob.request(target, "who"), "first");
  });

  it("par portée : un onglet répond à un pair pendant qu'un autre répond à tous", async () => {
    const { first, second, bob } = await setup();
    const carol = await (await w.browser("carol")).tab();
    const target = first.me.nodeId;
    await waitFor(() => connected(carol, target), { label: "carol reliée" });
    await waitFor(() => second.peers.getValue().some((peer) => peer.nodeId === bob.me.nodeId), {
      label: "bob vu du satellite",
    });
    const bobFrom = (mesh: Mesh) => mesh.peers.getValue().find((p) => p.nodeId === bob.me.nodeId);

    first.handle("who", () => "first, pour tous");
    bobFrom(first)?.user.handle("who", () => "first, pour l'utilisateur bob");
    // Le plus précis l'emporte sur le plus ancien.
    const forBob = bobFrom(second)?.handle("who", () => "second, pour le nœud de bob");
    await eventually(
      async () => (await bob.request(target, "who")) === "second, pour le nœud de bob",
      "handler du nœud, dans le satellite",
    );
    assert.equal(await carol.request(target, "who"), "first, pour tous");

    forBob?.unsubscribe();
    await eventually(
      async () => (await bob.request(target, "who")) === "first, pour l'utilisateur bob",
      "repli sur le handler de l'utilisateur",
    );
  });

  it("exclusive : un seul onglet du navigateur traite le type", async () => {
    const { first, second, bob } = await setup();
    const refused = (attempt: () => { unsubscribe(): void }) => {
      try {
        attempt().unsubscribe();
        return false;
      } catch (error) {
        return error instanceof PlexusStateError;
      }
    };
    first.handle("solo", () => 1, { exclusive: true });
    await waitFor(() => refused(() => second.handle("solo", () => 2)), {
      label: "registre des handlers reçu par le satellite",
    });
    assert.equal(await bob.request(first.me.nodeId, "solo"), 1);

    second.handle("shared", () => 2);
    await eventually(
      async () => (await bob.request(first.me.nodeId, "shared").catch(() => 0)) === 2,
      "handler du satellite connu du gateway",
    );
    assert.throws(() => first.handle("shared", () => 1, { exclusive: true }), PlexusStateError);
  });

  it("rate : la limite du plus ancien onglet qui traite le type est celle du nœud", async () => {
    const { first, second } = await setup();
    const announced = () =>
      (
        first.plexus as unknown as { limiter: { announcedTypes(): Record<string, unknown> } }
      ).limiter.announcedTypes();
    const fromSatellite = second.handle("upload", () => 2, { rate: { messages: 3 } });
    await waitFor(() => announced().upload !== undefined, { label: "limite du satellite" });
    assert.deepEqual(announced(), { upload: { messages: 3 } });
    // Le gateway, plus ancien, déclare le même type : sa limite l'emporte.
    const fromGateway = first.handle("upload", () => 1, { rate: { messages: 9 } });
    assert.deepEqual(announced(), { upload: { messages: 9 } });
    fromGateway.unsubscribe();
    assert.deepEqual(announced(), { upload: { messages: 3 } });
    fromSatellite.unsubscribe();
    await waitFor(() => announced().upload === undefined, { label: "limite retirée" });
  });

  it("le profil signé dans un satellite passe par le gateway et revient à tous les onglets", async () => {
    const { first, second, bob } = await setup();
    await second.me.user.setProfile({ name: "Alice B." });
    await waitFor(() => first.me.user.profile.getValue().name === "Alice B.", {
      label: "profil dans le gateway",
    });
    const peer = () => bob.peers.getValue().find((p) => p.nodeId === first.me.nodeId);
    await waitFor(() => peer()?.user.profile.getValue().name === "Alice B.", {
      label: "profil chez bob",
    });
    await first.me.user.setProfile({ name: "Alice C." });
    await waitFor(() => second.me.user.profile.getValue().name === "Alice C.", {
      label: "profil dans le satellite",
    });
  });

  it("une offre créée dans un satellite relie le nœud du navigateur à un nœud sans lobby", async () => {
    w = world();
    const alice = await w.browser("alice");
    await alice.tab();
    const second = await alice.tab();
    const carol = await w.alone("carol");
    const offer = await second.createOffer();
    const accepted = await carol.acceptSignal(JSON.parse(JSON.stringify(offer.signal)));
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") return;
    const done = await second.acceptSignal(JSON.parse(JSON.stringify(accepted.signal)));
    assert.equal(done.kind === "connected" && done.peer.nodeId, carol.me.nodeId);
    assert.equal((await offer.peer).nodeId, carol.me.nodeId);
    assert.equal((await accepted.peer).nodeId, second.me.nodeId);
    const cancelled = await second.createOffer();
    assert.equal(await cancelled.cancel(), true);
    await assert.rejects(cancelled.peer, /cancelled/);
  });

  it("une offre créée dans l'onglet qui porte le nœud", async () => {
    w = world();
    const alice = await w.browser("alice");
    const first = await alice.tab();
    await alice.tab();
    const carol = await w.alone("carol");
    const offer = await first.createOffer();
    const accepted = await carol.acceptSignal(JSON.parse(JSON.stringify(offer.signal)));
    assert.equal(accepted.kind, "answer");
    if (accepted.kind !== "answer") return;
    await first.acceptSignal(JSON.parse(JSON.stringify(accepted.signal)));
    assert.equal((await offer.peer).nodeId, carol.me.nodeId);
  });

  it("une invitation créée dans un satellite lui est présentée", async () => {
    const { first, second } = await setup();
    const invite = await second.me.user.inviteDevice();
    const phone = await (await w.browser("phone")).tab({ invite: invite.token });
    assert.equal(phone.me.user.userId, first.me.user.userId);
    assert.equal(phone.storage.user, "invited");
  });

  it("un satellite refuse une invitation : le navigateur a déjà son nœud", async () => {
    const { alice, second } = await setup();
    const invite = await second.me.user.inviteDevice();
    await assert.rejects(alice.tab({ invite: invite.token }), PlexusStateError);
  });

  it("une requête en cours échoue explicitement si son onglet se ferme", async () => {
    const { first, second, bob } = await setup();
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    second.handle("slow", async () => {
      started();
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return "trop tard";
    });
    // Déclaré après « slow » : quand le gateway le connaît, il connaît aussi « slow ».
    second.handle("ready", () => true);
    await eventually(
      async () => (await bob.request(first.me.nodeId, "ready").catch(() => false)) === true,
      "handlers du satellite connus du gateway",
    );
    const pending = bob.request(first.me.nodeId, "slow", undefined, { timeout: 3_000 });
    await running;
    await second.close();
    await assert.rejects(pending, rejectsWith("TAB_CLOSED"));
  });

  it("l'onglet suivant reprend le nœud du navigateur une fois les autres fermés", async () => {
    w = world();
    const alice = await w.browser("alice");
    const first = await alice.tab();
    const second = await alice.tab();
    const nodeId = first.me.nodeId;
    await second.close();
    await first.close();
    const third = await alice.tab();
    assert.equal(third.me.role.getValue(), "gateway");
    assert.equal(third.me.nodeId, nodeId);
  });

  describe("perte de l'onglet gateway", () => {
    it("le plus ancien satellite reprend le nœud ; les autres passent par lui", async () => {
      w = world();
      const alice = await w.browser("alice");
      const first = await alice.tab();
      const second = await alice.tab();
      const third = await alice.tab();
      const bob = await (await w.browser("bob")).tab();
      const nodeId = first.me.nodeId;
      bob.handle<number, number>("double", ({ body }) => body * 2);
      await waitFor(() => connected(bob, nodeId), { label: "lien direct" });

      await first.close();
      await waitFor(() => second.me.role.getValue() === "gateway", { label: "reprise" });
      assert.equal(second.me.nodeId, nodeId);
      assert.ok(second.plexus instanceof Plexus);
      assert.equal(third.me.role.getValue(), "satellite");
      assert.equal(third.me.nodeId, nodeId);

      // Le nœud revient sur le maillage, sous le même nodeId : bob le joint, et réciproquement.
      assert.equal(await second.request(bob.me.nodeId, "double", 4), 8);
      await eventually(
        async () => (await third.request(bob.me.nodeId, "double", 5).catch(() => 0)) === 10,
        "satellite rattaché au nouveau gateway",
      );
      third.handle("who", () => "third");
      await eventually(
        async () => (await bob.request(nodeId, "who").catch(() => "")) === "third",
        "nœud joignable après la reprise",
      );
    });

    it("une opération en cours échoue explicitement ; les suivantes attendent la reprise", async () => {
      const { first, second, bob } = await setup();
      let started!: () => void;
      const running = new Promise<void>((resolve) => {
        started = resolve;
      });
      bob.handle("slow", async () => {
        started();
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        return "trop tard";
      });
      bob.handle<number, number>("double", ({ body }) => body * 2);
      const pending = second.request(bob.me.nodeId, "slow", undefined, { timeout: 4_000 });
      await running;
      await first.close();
      await assert.rejects(pending, PlexusStateError);
      // Demandée pendant la reprise : part une fois le nœud repris.
      assert.equal(await second.request(bob.me.nodeId, "double", 21), 42);
      assert.equal(second.me.role.getValue(), "gateway");
    });

    it("les handlers, canaux et invitations d'un satellite le suivent après la reprise", async () => {
      w = world();
      const alice = await w.browser("alice");
      const first = await alice.tab();
      const second = await alice.tab();
      const third = await alice.tab();
      const bob = await (await w.browser("bob")).tab();
      const nodeId = first.me.nodeId;
      second.handle("who", () => "second");
      third
        .channel(defineChannel<never, string>("edit:abc"))
        .handle(({ body }) => `édité : ${body}`);
      third.handle("solo", () => "third", { exclusive: true });
      const invite = await third.me.user.inviteDevice();
      await eventually(
        async () => (await bob.request(nodeId, "edit:abc", "x").catch(() => "")) === "édité : x",
        "canal du satellite",
      );

      await first.close();
      await waitFor(() => second.me.role.getValue() === "gateway", { label: "reprise" });
      await eventually(
        async () => (await bob.request(nodeId, "edit:abc", "y").catch(() => "")) === "édité : y",
        "canal du satellite après la reprise",
      );
      assert.equal(await bob.request(nodeId, "who"), "second");
      assert.equal(await bob.request(nodeId, "solo"), "third");
      assert.throws(() => second.handle("solo", () => "second"), PlexusStateError);

      const phone = await (await w.browser("phone")).tab({ invite: invite.token });
      assert.equal(phone.me.user.userId, first.me.user.userId);
    });

    it("le nœud repris passe à nouveau la main, puis revient au prochain onglet", async () => {
      w = world();
      const alice = await w.browser("alice");
      const first = await alice.tab();
      const second = await alice.tab();
      const nodeId = first.me.nodeId;
      await first.close();
      await waitFor(() => second.me.role.getValue() === "gateway", { label: "reprise" });
      await second.close();
      const third = await alice.tab();
      assert.equal(third.me.role.getValue(), "gateway");
      assert.equal(third.me.nodeId, nodeId);
    });

    it("un satellite sans la clé utilisateur ne reprend pas le nœud, et le dit", async () => {
      w = world();
      const alice = await w.browser("alice");
      const first = await alice.tab();
      const second = await alice.tab({ withoutUserKey: true });
      const errors: unknown[] = [];
      second.diagnostics.errors.subscribe(({ error }) => errors.push(error));
      await first.close();
      await waitFor(() => errors.length > 0, { label: "reprise refusée" });
      assert.ok(errors[0] instanceof PlexusStateError);
      await assert.rejects(second.broadcast("ping", 1), PlexusStateError);
      // Rien n'a été pris : un onglet qui a la clé porte le nœud.
      const third = await alice.tab();
      assert.equal(third.me.role.getValue(), "gateway");
    });
  });
});
