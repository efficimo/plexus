import { describe, it } from "node:test";

describe("RouteAuditor", () => {
  // TODO: marquer stale les routes dont lastSeen > staleThreshold
  // TODO: supprimer les routes dont lastSeen > expireThreshold + émettre onRouteExpired
  // TODO: émettre onRouteRestored quand une route supprimée réapparaît
  // TODO: adopter la valeur d'un pair si sa distance est supérieure à la nôtre (vue plus fraîche)
});
