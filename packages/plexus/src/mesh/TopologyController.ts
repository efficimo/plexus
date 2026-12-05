export class TopologyController {
  // TODO: reconcile — calculer desiredDirect = hotCandidates ∪ diversityCandidates
  //   à_connecter = desiredDirect \ currentDirect → DIRECT_PROPOSAL
  //   à_libérer   = currentDirect \ desiredDirect (filtré par hysterèse) → DIRECT_RELEASE
  // TODO: selectHotCandidates — top hotSlots par exchangeMap.count
  // TODO: selectDiversityCandidates — un représentant par région topologique (groupé par via)
  //   score = tailleRégion × 0.6 + (1 / latency) × 0.4
  // TODO: onMessageRouted(destNodeId) — incrémenter exchangeMap pour la fenêtre glissante
}
