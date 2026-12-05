// Types locaux alignés sur BeaconEntry de @efficimo/plexus — sans dépendance de build
// publicKey : clé publique ECDH P-256 du nœud (JsonWebKey sérialisé en JSON)
// Le lobby ne l'utilise pas, il la stocke et la retransmet opaque
interface BeaconEntry {
  nodeId: string;
  userId: string;
  sdpOffer: string;
  freeSlots: number;
  publishedAt: number;
  publicKey: unknown; // JsonWebKey — opaque pour le serveur
}

export class LobbyStore {
  private readonly entries = new Map<string, BeaconEntry>();
  private readonly replies = new Map<string, string[]>();

  publish(entry: BeaconEntry): void {
    this.entries.set(entry.nodeId, entry);
  }

  withdraw(nodeId: string): void {
    this.entries.delete(nodeId);
  }

  list(): BeaconEntry[] {
    return Array.from(this.entries.values());
  }

  addReply(targetNodeId: string, sdpAnswer: string): void {
    const existing = this.replies.get(targetNodeId) ?? [];
    this.replies.set(targetNodeId, [...existing, sdpAnswer]);
  }

  readReplies(nodeId: string): string[] {
    return this.replies.get(nodeId) ?? [];
  }

  clearReplies(nodeId: string): void {
    this.replies.delete(nodeId);
  }
}
