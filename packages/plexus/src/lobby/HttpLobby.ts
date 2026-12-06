import { PlexusLobbyError } from "../errors.js";
import type {
  AddressedSignal,
  Lobby,
  LobbyIntervals,
  LobbyOptions,
  PresenceEntry,
  SignalMessage,
} from "./Lobby.js";

export interface HttpLobbyOptions extends LobbyOptions {
  /** En-têtes ajoutés à chaque requête (authentification…). */
  headers?: Record<string, string>;
  /** Implémentation de `fetch` à utiliser (défaut : `globalThis.fetch`). */
  fetch?: typeof fetch;
}

/** Lobby HTTP, compatible avec le serveur de `local-lobby/`. Servez-le en HTTPS hors développement. */
export class HttpLobby implements Lobby {
  readonly intervals: Partial<LobbyIntervals>;
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  private readonly fetchFn: typeof fetch;

  /** `HttpLobby.create("https://lobby.example", { headers })`. */
  static create(url: string, options: HttpLobbyOptions = {}): HttpLobby {
    return new HttpLobby(url, options);
  }

  constructor(url: string, options: HttpLobbyOptions = {}) {
    const { headers, fetch: fetchFn, ...intervals } = options;
    this.baseUrl = url.replace(/\/$/, "");
    this.headers = headers ?? {};
    this.fetchFn = fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.intervals = intervals;
  }

  async announce(entry: PresenceEntry): Promise<void> {
    await this.request("POST", "/announce", entry);
  }

  async withdraw(nodeId: string): Promise<void> {
    await this.request("POST", "/withdraw", { nodeId });
  }

  async list(): Promise<PresenceEntry[]> {
    return (await this.request("GET", "/list")) as PresenceEntry[];
  }

  async signal(message: AddressedSignal): Promise<void> {
    await this.request("POST", "/signal", message);
  }

  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    const path = `/signals/${encodeURIComponent(nodeId)}/drain`;
    return (await this.request("POST", path)) as SignalMessage[];
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...this.headers,
        ...(body !== undefined && { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new PlexusLobbyError(method, path, res.status);
    }
    return res.status === 204 ? undefined : res.json();
  }
}
