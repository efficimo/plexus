import { describe } from "node:test";

describe("RouteAuditor", () => {
  // TODO: marquer stale les routes dont lastSeen > staleThreshold
  // TODO: supprimer les routes dont lastSeen > expireThreshold + émettre onRouteExpired
  // TODO: émettre onRouteRestored quand une route supprimée réapparaît
  // TODO: n'adopter une route que si son numéro de séquence, signé par la destination, est plus récent
  // TODO: rejeter une annonce de route dont la signature de la destination est invalide
});
