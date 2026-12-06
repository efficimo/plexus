import { Observable } from "@efficimo/observable";
import type { ReadonlyObservable } from "../observable.js";
import type {
  AddressedSignal,
  Lobby,
  LobbyIntervals,
  LobbyOptions,
  PresenceEntry,
  SignalMessage,
} from "./Lobby.js";

/**
 * Plusieurs lobbys vus comme un seul : plus de point unique de défaillance pour l'amorçage.
 * Sans risque, car présences et signaux sont signés : un lobby malveillant parmi d'autres ne peut
 * rien falsifier, seulement se taire. Une opération n'échoue que si tous les lobbys échouent ;
 * les échecs partiels sont publiés sur `errors`, que le nœud relaie par `onError`.
 */
export class MultiLobby implements Lobby {
  readonly intervals: Partial<LobbyIntervals>;
  readonly errors: ReadonlyObservable<unknown>;
  private readonly errors$ = new Observable<unknown>();

  static create(lobbies: Lobby[], options: LobbyOptions = {}): MultiLobby {
    return new MultiLobby(lobbies, options);
  }

  constructor(
    private readonly lobbies: Lobby[],
    options: LobbyOptions = {},
  ) {
    if (lobbies.length === 0) throw new TypeError("MultiLobby needs at least one lobby");
    this.intervals = options;
    this.errors = this.errors$;
    // Les erreurs des lobbys composés (eux-mêmes multiples, par exemple) remontent aussi.
    for (const lobby of lobbies) lobby.errors?.subscribe((error) => this.errors$.next(error));
  }

  async announce(entry: PresenceEntry): Promise<void> {
    await this.all((lobby) => lobby.announce(entry));
  }

  async withdraw(nodeId: string): Promise<void> {
    await this.all((lobby) => lobby.withdraw(nodeId));
  }

  /** Une présence par nœud : la plus récente. */
  async list(): Promise<PresenceEntry[]> {
    const latest = new Map<string, PresenceEntry>();
    for (const entries of await this.all((lobby) => lobby.list())) {
      for (const entry of entries) {
        const known = latest.get(entry.nodeId);
        if (!known || entry.publishedAt > known.publishedAt) latest.set(entry.nodeId, entry);
      }
    }
    return [...latest.values()];
  }

  async signal(message: AddressedSignal): Promise<void> {
    await this.all((lobby) => lobby.signal(message));
  }

  /** Relève sur tous les lobbys ; un signal reçu par plusieurs d'entre eux n'est gardé qu'une fois. */
  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    const unique = new Map<string, SignalMessage>();
    for (const messages of await this.all((lobby) => lobby.drainSignals(nodeId))) {
      for (const message of messages) {
        unique.set(`${message.from}|${message.sessionId}|${message.kind}`, message);
      }
    }
    return [...unique.values()];
  }

  private async all<T>(operation: (lobby: Lobby) => Promise<T>): Promise<T[]> {
    const results = await Promise.allSettled(this.lobbies.map(operation));
    const fulfilled: T[] = [];
    const failures: unknown[] = [];
    for (const result of results) {
      if (result.status === "fulfilled") fulfilled.push(result.value);
      else failures.push(result.reason);
    }
    if (fulfilled.length === 0) throw new AggregateError(failures, "Every lobby failed");
    for (const failure of failures) this.errors$.next(failure);
    return fulfilled;
  }
}
