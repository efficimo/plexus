// Types locaux alignés sur PresenceEntry / SignalMessage de @efficimo/plexus — sans dépendance de build.
export interface PresenceEntry {
  nodeId: string;
  instanceId: string;
  // Utilisateur (certificat et profil signés) : opaque pour le lobby, vérifié par les nœuds.
  user: unknown;
  freeSlots: number;
  publishedAt: number;
  // Clé publique et signature : opaques pour le lobby, vérifiées par les nœuds.
  publicKey: unknown;
  signature: string;
}

export interface SignalMessage {
  from: string;
  fromInstanceId: string;
  fromUser: unknown;
  to: string;
  sessionId: string;
  kind: "offer" | "answer" | "reject";
  sdp?: string;
  sentAt: number;
  publicKey: unknown;
  signature: string;
}

export interface LobbyStoreOptions {
  /** Durée de vie d'une présence non rafraîchie (défaut : 60 s). */
  presenceTtlMs?: number;
  /** Durée de vie d'un signal non relevé (défaut : 30 s). */
  signalTtlMs?: number;
  now?: () => number;
}

interface Stored<T> {
  value: T;
  storedAt: number;
}

/** Lobby en mémoire. Les entrées expirent : un nœud disparu sans `withdraw` ne reste pas listé. */
export class LobbyStore {
  private readonly presences = new Map<string, Stored<PresenceEntry>>();
  private readonly signals = new Map<string, Stored<SignalMessage>[]>();
  private readonly presenceTtlMs: number;
  private readonly signalTtlMs: number;
  private readonly now: () => number;

  constructor(options: LobbyStoreOptions = {}) {
    this.presenceTtlMs = options.presenceTtlMs ?? 60_000;
    this.signalTtlMs = options.signalTtlMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  announce(entry: PresenceEntry): void {
    this.presences.set(entry.nodeId, { value: entry, storedAt: this.now() });
  }

  withdraw(nodeId: string): void {
    this.presences.delete(nodeId);
  }

  list(): PresenceEntry[] {
    const deadline = this.now() - this.presenceTtlMs;
    const alive: PresenceEntry[] = [];
    for (const [nodeId, stored] of this.presences) {
      if (stored.storedAt < deadline) this.presences.delete(nodeId);
      else alive.push(stored.value);
    }
    return alive;
  }

  signal(message: SignalMessage): void {
    const inbox = this.signals.get(message.to) ?? [];
    inbox.push({ value: message, storedAt: this.now() });
    this.signals.set(message.to, inbox);
  }

  drainSignals(nodeId: string): SignalMessage[] {
    const inbox = this.signals.get(nodeId) ?? [];
    this.signals.delete(nodeId);
    const deadline = this.now() - this.signalTtlMs;
    return inbox.filter((stored) => stored.storedAt >= deadline).map((stored) => stored.value);
  }
}
