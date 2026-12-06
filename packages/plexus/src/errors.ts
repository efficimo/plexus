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
export class PlexusLobbyError extends Error {
  readonly status: number;

  constructor(method: string, path: string, status: number) {
    super(`Lobby ${method} ${path} failed with HTTP ${status}`);
    this.name = "PlexusLobbyError";
    this.status = status;
  }
}

/**
 * Envoi refusé localement : la file d'attente de l'émetteur est pleine, ou l'attente dépasserait
 * `rate.queue.maxWaitMs`. Les limites annoncées par les pairs ne laissent pas partir plus vite.
 */
export class PlexusRateLimitError extends Error {
  /** Attente estimée, en millisecondes, avant qu'un envoi puisse partir. */
  readonly retryAfter: number;

  constructor(retryAfter: number, message = `Rate limit reached: retry in ${retryAfter}ms`) {
    super(message);
    this.name = "PlexusRateLimitError";
    this.retryAfter = retryAfter;
  }
}

/** Opération impossible dans l'état courant du nœud (pas encore rejoint, ou déjà quitté). */
export class PlexusStateError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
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

/** Ajout d'appareil impossible : invitation invalide, expirée, déjà utilisée ou refusée. */
export class PlexusInviteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PlexusInviteError";
  }
}
