import type { PendingQueue } from "./PendingQueue.js";

export class PendingReconciler {
  constructor(private readonly queue: PendingQueue) {}

  // TODO: reconcile — drain toutes les queues non vides, expirer les messages âgés/trop tentés
  // TODO: onRouteExpired(nodeId) — expirer immédiatement toute la queue de cette destination
  // TODO: onRouteRestored(nodeId) — drain immédiat de la queue de cette destination
}
