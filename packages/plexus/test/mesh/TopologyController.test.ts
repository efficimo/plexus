import { describe, it } from "node:test";

describe("TopologyController", () => {
  // TODO: sélectionner les hotCandidates par exchangeMap.count décroissant
  // TODO: sélectionner les diversityCandidates — un représentant par région (via)
  //   score = tailleRégion × 0.6 + (1 / latency) × 0.4
  // TODO: émettre DIRECT_PROPOSAL pour à_connecter = desiredDirect \ currentDirect
  // TODO: émettre DIRECT_RELEASE pour à_libérer = currentDirect \ desiredDirect (hysterèse)
  // TODO: ne jamais libérer un lien si régions couvertes < minDiversity
  // TODO: anti-spam — max 1 proposition par paire par fenêtre meshWindow
});
