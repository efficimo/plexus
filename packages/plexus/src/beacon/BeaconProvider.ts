export interface BeaconEntry {
  nodeId: string;
  userId: string;
  sdpOffer: string;
  freeSlots: number;
  publishedAt: number;
  // Clé publique ECDH P-256 du nœud — distribuée dès le premier contact
  // Permet aux nœuds se connectant de chiffrer leurs premiers messages
  // avant même d'avoir reçu un STATE_UPDATE gossippant la clé
  publicKey: JsonWebKey;
}

export interface BeaconProvider {
  publish(entry: BeaconEntry): Promise<void>;
  withdraw(nodeId: string): Promise<void>;
  list(): Promise<BeaconEntry[]>;
  reply(targetNodeId: string, sdpAnswer: string): Promise<void>;
  readReplies(nodeId: string): Promise<string[]>;
  clearReplies(nodeId: string): Promise<void>;
}
