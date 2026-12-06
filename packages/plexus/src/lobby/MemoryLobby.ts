import type {
  AddressedSignal,
  Lobby,
  LobbyIntervals,
  LobbyOptions,
  PresenceEntry,
  SignalMessage,
} from "./Lobby.js";

/** Lobby en mémoire, partagé entre plusieurs nœuds d'un même processus. Pour les tests et les démos. */
export class MemoryLobby implements Lobby {
  readonly intervals: Partial<LobbyIntervals>;
  private readonly entries = new Map<string, PresenceEntry>();
  private readonly signals = new Map<string, SignalMessage[]>();

  static create(options: LobbyOptions = {}): MemoryLobby {
    return new MemoryLobby(options);
  }

  constructor(options: LobbyOptions = {}) {
    this.intervals = options;
  }

  async announce(entry: PresenceEntry): Promise<void> {
    this.entries.set(entry.nodeId, { ...entry });
  }

  async withdraw(nodeId: string): Promise<void> {
    this.entries.delete(nodeId);
  }

  async list(): Promise<PresenceEntry[]> {
    return Array.from(this.entries.values(), (entry) => ({ ...entry }));
  }

  async signal(message: AddressedSignal): Promise<void> {
    const inbox = this.signals.get(message.to) ?? [];
    inbox.push({ ...message });
    this.signals.set(message.to, inbox);
  }

  async drainSignals(nodeId: string): Promise<SignalMessage[]> {
    const inbox = this.signals.get(nodeId) ?? [];
    this.signals.delete(nodeId);
    return inbox;
  }
}
