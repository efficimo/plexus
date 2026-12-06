import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { PlexusRateLimitError } from "../../src/errors.js";
import type { Plexus } from "../../src/Plexus.js";
import { RATE_PRESETS, resolveRate } from "../../src/rate/limits.js";
import { SendPacer } from "../../src/rate/pacer.js";
import { connectedIds, memoryMesh, waitFor } from "../helpers.js";

const QUEUE = { maxPending: 100, maxWaitMs: 5_000 };
const link = (nodeId: string) => () => [{ key: `link:${nodeId}`, rate: { messages: 1_000 } }];

describe("slowDown : la file de l'émetteur", () => {
  it("un seau suspendu fait attendre ce qui passe par lui, pas le reste", async () => {
    const pacer = new SendPacer(QUEUE);
    pacer.hold("link:slow", 300);
    const started = Date.now();
    await pacer.acquire("to:other", link("fast"));
    assert.ok(Date.now() - started < 50, "un autre voisin n'attend pas");
    await pacer.acquire("to:x", link("slow"));
    assert.ok(Date.now() - started >= 290, `attendu ${Date.now() - started} ms`);
  });

  it("une pause plus longue que maxWaitMs fait échouer l'envoi localement", async () => {
    const pacer = new SendPacer({ maxPending: 10, maxWaitMs: 100 });
    pacer.hold("link:slow", 1_000);
    await assert.rejects(pacer.acquire("to:x", link("slow")), PlexusRateLimitError);
  });

  it("banMs : 10 min par défaut, 1 h en strict", () => {
    assert.equal(resolveRate(undefined)?.banMs, 600_000);
    assert.equal(RATE_PRESETS.strict.banMs, 3_600_000);
  });
});

describe("slowDown : dans le maillage", () => {
  let mesh: ReturnType<typeof memoryMesh>;
  beforeEach(() => {
    mesh = memoryMesh();
  });
  afterEach(() => mesh.teardown());

  /** Un émetteur sans limite ni file (`rate: false`) : il inonde, comme un nœud malveillant. */
  async function flooder(receiverRate: Parameters<typeof resolveRate>[0]) {
    const a = await mesh.create("a", { rate: false });
    const b = await mesh.create("b", { rate: receiverRate });
    await Promise.all([a.join(), b.join()]);
    await waitFor(() => connectedIds(a).length === 1 && connectedIds(b).length === 1, {
      label: "lien direct",
    });
    const slowDowns: number[] = [];
    const internals = a as unknown as {
      receiveControl(from: string, frame: { control: string; retryAfter?: number }): Promise<void>;
    };
    const original = internals.receiveControl.bind(a);
    internals.receiveControl = (from, frame) => {
      if (frame.control === "slowDown") slowDowns.push(frame.retryAfter ?? -1);
      return original(from, frame);
    };
    const errors: string[] = [];
    b.onError.subscribe(({ error }) => errors.push(String((error as Error).message)));
    return { a, b, slowDowns, errors };
  }

  const flood = (from: Plexus, to: Plexus, count: number) =>
    Promise.all(
      Array.from({ length: count }, (_, i) =>
        from.send({ to: to.nodeId, type: "flot", body: i }).catch(() => {}),
      ),
    );

  it("un voisin qui dépasse sa limite par origine reçoit slowDown, une fois par seconde", async () => {
    const { a, b, slowDowns } = await flooder({ perOrigin: { messages: 1, burst: 1 } });
    await flood(a, b, 10);
    await waitFor(() => slowDowns.length > 0, { label: "slowDown reçu" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(slowDowns.length, 1);
    assert.ok(slowDowns[0] > 0 && slowDowns[0] <= 1_000, `retryAfter ${slowDowns[0]}`);
    assert.equal(
      connectedIds(b).length,
      1,
      "le lien reste ouvert : la limite par origine ne ferme rien",
    );
  });

  it("récidive sur la limite par lien : lien fermé, voisin refusé pendant banMs", async () => {
    const { a, b, slowDowns, errors } = await flooder({
      perLink: { messages: 5, burst: 5 },
      perOrigin: { messages: 1_000 },
    });
    // Trois secondes de dépassement : une rafale toutes les 100 ms.
    const deadline = Date.now() + 3_500;
    while (connectedIds(b).length > 0 && Date.now() < deadline) {
      await flood(a, b, 10);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(connectedIds(b).length, 0, "lien fermé");
    assert.ok(slowDowns.length >= 1, "prévenu avant la fermeture");
    assert.ok(errors.some((message) => message.includes("link closed")));
    // Sans refus, le lien se rouvrirait en une centaine de millisecondes (retryDelayMs).
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(connectedIds(b).length, 0, "le voisin reste refusé");
    assert.equal(connectedIds(a).length, 0);
  });
});
