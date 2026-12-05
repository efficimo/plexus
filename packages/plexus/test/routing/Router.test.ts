import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Router } from "../../src/routing/Router.js";

describe("Router", () => {
  it("retourne undefined pour un nœud inconnu", () => {
    const router = new Router();
    assert.equal(router.get("unknown"), undefined);
  });

  it("retourne une table vide à l'initialisation", () => {
    const router = new Router();
    assert.equal(router.all().size, 0);
  });

  // TODO: Bellman-Ford — accepter une route moins coûteuse
  // TODO: Bellman-Ford — ignorer une route plus coûteuse
  // TODO: split horizon — ne pas inclure les routes apprises via B dans STATE_UPDATE envoyé à B
  // TODO: removePeer — supprimer toutes les routes dont nextHop === peerId
  // TODO: capacityUpdate — mettre à jour freeSlots sans changer distance/latency
});
