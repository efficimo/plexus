import type { BeaconProvider, PresenceEntry, SignalMessage } from "./BeaconProvider.js";

/** Lobby en mémoire, partagé entre plusieurs nœuds d'un même processus. Pour les tests. */
export class MemoryBeacon implements BeaconProvider {
  private readonly entries = new Map<string, PresenceEntry>();
  private readonly signals = new Map<string, SignalMessage[]>();

  async announce(entry: PresenceEntry): Promise<void> {
    this.entries.set(entry.nodeId, { ...entry });
  }

  async withdraw(nodeId: string): Promise<void> {
    this.entries.delete(nodeId);
  }

  async list(): Promise<PresenceEntry[]> {
    return Array.from(this.entries.values(), (entry) => ({ ...entry }));
  }

  async signal(message: SignalMessage): Promise<void> {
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
