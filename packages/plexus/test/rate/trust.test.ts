import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SeenBook } from "../../src/api/seen.js";
import type { UserProfile } from "../../src/identity/user.js";
import type { RateOptions } from "../../src/rate/limits.js";
import type { DropReason, NodeEntry, UserEntry } from "../../src/types.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

describe("Confiance acquise : le nœud", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  /** B n'accorde sa confiance qu'au bout d'une minute ; le seau commun des étrangers est petit. */
  const wary: RateOptions = { strangers: { messages: 1, burst: 2 }, strangerMs: 60_000 };

  async function pair(rate: RateOptions, known: (b: { userId: string }) => string[] = () => []) {
    const a = await mesh.create("a", { rate: false });
    const b = await mesh.create("b", { rate });
    b.setKnownUsers(known(a));
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1, {
      label: "lien direct",
    });
    const drops: DropReason[] = [];
    b.onMessageDropped.subscribe(({ reason }) => drops.push(reason));
    let received = 0;
    b.onMessageReceived.subscribe(() => received++);
    for (let i = 0; i < 10; i++) await a.send({ to: b.nodeId, type: "flot", body: i });
    await waitFor(() => received + drops.length === 10, { label: "tri" });
    return { a, b, drops, received };
  }

  it("un étranger puise dans le seau commun", async () => {
    const { drops, received } = await pair(wary);
    assert.ok(received <= 3, `reçus : ${received}`);
    assert.ok(drops.length > 0 && drops.every((reason) => reason === "rateLimited"));
  });

  it("un utilisateur rendu par setKnownUsers n'est pas étranger", async () => {
    const { drops, received } = await pair(wary, (a) => [a.userId]);
    assert.equal(received, 10);
    assert.deepEqual(drops, []);
  });

  it("users signale la confiance acquise quand le lien atteint strangerMs", async () => {
    const a = await mesh.create("a");
    const b = await mesh.create("b", { rate: { strangerMs: 150 } });
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => b.users.getValue()[a.userId] !== undefined, { label: "a en vue" });
    assert.equal(b.users.getValue()[a.userId]?.trusted, undefined, "pas avant strangerMs");
    await waitFor(() => b.users.getValue()[a.userId]?.trusted === true, {
      label: "confiance acquise",
    });
  });
});

describe("Confiance acquise : le carnet", () => {
  const profile = (userId: string) =>
    ({ userId, metadata: { name: userId }, issuedAt: 1 }) as unknown as UserProfile;
  const state = (userId: string, trusted?: boolean) =>
    [
      {
        [userId]: {
          userId,
          profile: profile(userId),
          metadata: { name: userId },
          nodeIds: [`n-${userId}`],
          ...(trusted && { trusted }),
        } as unknown as UserEntry,
      },
      { [`n-${userId}`]: { nodeId: `n-${userId}`, userId, state: "connected" } as NodeEntry },
    ] as const;

  it("range la confiance acquise une fois, et la garde quand l'utilisateur part", () => {
    const book = new SeenBook(() => "me");
    assert.equal(book.observe(...state("ada")), false, "lien neuf : pas encore");
    assert.deepEqual(book.trusted(), []);
    assert.equal(book.observe(...state("ada", true)), true, "acquise");
    assert.equal(book.observe(...state("ada", true)), false, "déjà rangée");
    assert.equal(book.observe({}, {}), false);
    assert.deepEqual(book.trusted(), ["ada"]);
    assert.equal(book.snapshot()[0]?.trusted, true);
  });

  it("la reprend d'un carnet rangé, et l'oublie avec l'utilisateur", () => {
    const book = new SeenBook(() => "me");
    book.restore([
      { profile: profile("ada"), lastSeen: Date.now(), direct: true, trusted: true },
      { profile: profile("bob"), lastSeen: Date.now(), direct: true },
    ]);
    assert.deepEqual(book.trusted(), ["ada"]);
    book.forget("ada");
    assert.deepEqual(book.trusted(), []);
  });
});
