import { PlexusBeaconError } from "../errors.js";
import type { BeaconProvider, PresenceEntry, SignalMessage } from "./BeaconProvider.js";

export interface HttpBeaconOptions {
  url: string;
  /** Implémentation de `fetch` à utiliser (défaut : `globalThis.fetch`). */
  fetch?: typeof fetch;
}

/** Lobby HTTP, compatible avec le serveur de `local-lobby/`. Sans chiffrement : développement seulement. */
export class HttpBeacon implements BeaconProvider {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpBeaconOptions) {
    this.baseUrl = options.url.replace(/\/$/, "");
    this.fetchFn = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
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

  async signal(message: SignalMessage): Promise<void> {
    await this.request("POST", "/signal", message);
  }

  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    const path = `/signals/${encodeURIComponent(nodeId)}/drain`;
    return (await this.request("POST", path)) as SignalMessage[];
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      throw new PlexusBeaconError(method, path, res.status);
    }
    return res.status === 204 ? undefined : res.json();
  }
}
