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
