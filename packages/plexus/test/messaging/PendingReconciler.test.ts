import { describe, it } from "node:test";

describe("PendingReconciler", () => {
  // TODO: expirer les messages dont âge > pendingTtl + émettre onMessageExpired
  // TODO: expirer les messages dont attempts >= pendingMaxAttempts
  // TODO: onRouteExpired — expirer toute la queue de la destination concernée
  // TODO: onRouteRestored — drain immédiat de la queue de la destination concernée
});
