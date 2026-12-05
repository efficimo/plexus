import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Scheduler } from "../../src/scheduler/Scheduler.js";
import { waitFor } from "../helpers.js";

describe("Scheduler", () => {
  it("exécute immédiatement puis périodiquement", async () => {
    let runs = 0;
    const scheduler = new Scheduler(() => {}).every("t", 10, () => {
      runs++;
    });
    scheduler.start();
    assert.equal(runs, 1);
    await waitFor(() => runs >= 3);
    scheduler.stop();
  });

  it("une erreur est remontée sans arrêter la boucle", async () => {
    const errors: string[] = [];
    let runs = 0;
    const scheduler = new Scheduler((task) => errors.push(task)).every("boom", 10, () => {
      runs++;
      throw new Error("boom");
    });
    scheduler.start();
    await waitFor(() => runs >= 3);
    scheduler.stop();
    assert.ok(errors.length >= 3);
    assert.equal(errors[0], "boom");
  });

  it("ne lance jamais deux exécutions d'une même tâche en parallèle", async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const scheduler = new Scheduler(() => {}).every("slow", 1, async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      runs++;
    });
    scheduler.start();
    scheduler.runNow("slow");
    scheduler.runNow("slow");
    await waitFor(() => runs >= 3);
    scheduler.stop();
    assert.equal(maxActive, 1);
  });

  it("stop empêche toute nouvelle exécution", async () => {
    let runs = 0;
    const scheduler = new Scheduler(() => {}).every("t", 5, () => {
      runs++;
    });
    scheduler.start();
    scheduler.stop();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(runs, 1);
  });
});
