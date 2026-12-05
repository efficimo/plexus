export class PlexusTimeoutError extends Error {
  readonly requestId: string;

  constructor(requestId: string, timeoutMs: number) {
    super(`Request ${requestId} timed out after ${timeoutMs}ms`);
    this.name = "PlexusTimeoutError";
    this.requestId = requestId;
  }
}

export class PlexusRemoteError extends Error {
  readonly requestId: string;
  readonly payload: unknown;

  constructor(requestId: string, payload: unknown) {
    super(`Remote error for request ${requestId}`);
    this.name = "PlexusRemoteError";
    this.requestId = requestId;
    this.payload = payload;
  }
}

/** Aucun lien direct vers le destinataire (le routage multi-sauts n'existe pas encore). */
export class PlexusNoRouteError extends Error {
  readonly nodeId: string;

  constructor(nodeId: string) {
    super(`No route to node ${nodeId}`);
    this.name = "PlexusNoRouteError";
    this.nodeId = nodeId;
  }
}

/** Le lobby a répondu par une erreur HTTP. */
export class PlexusBeaconError extends Error {
  readonly status: number;

  constructor(method: string, path: string, status: number) {
    super(`Beacon ${method} ${path} failed with HTTP ${status}`);
    this.name = "PlexusBeaconError";
    this.status = status;
  }
}

/** Opération impossible dans l'état courant du nœud (pas encore rejoint, ou déjà quitté). */
export class PlexusStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlexusStateError";
  }
}

/** Identité invalide, non exportable, sauvegarde illisible ou mauvaise phrase de passe. */
export class PlexusIdentityError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PlexusIdentityError";
  }
}
