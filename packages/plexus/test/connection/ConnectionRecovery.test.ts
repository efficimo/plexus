import { describe, it } from "node:test";

describe("ConnectionRecovery", () => {
  // TODO: tenter reconnexion des pairs failed dans desiredDirect
  // TODO: respecter recoveryParallelism — max N tentatives simultanées
  // TODO: priorité : diversity links > hot links > autres
  // TODO: backoff exponentiel : retryDelay = min(retryDelay × 2, retryDelayMax)
  // TODO: transition vers "lost" après maxRetries tentatives échouées
});
