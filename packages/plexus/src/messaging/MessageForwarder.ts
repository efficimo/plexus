import type { PlexusEnvelope, DropReason } from "../types.js";

export class MessageForwarder {
  private readonly seenMessages = new Set<string>();
  private readonly seenOrder: string[] = [];
  private seenMessagesMax: number;

  constructor(seenMessagesMax = 500) {
    this.seenMessagesMax = seenMessagesMax;
  }

  forward(msg: PlexusEnvelope): DropReason | "delivered" | "forwarded" | "pending" {
    // TODO: implémenter l'algorithme complet
    // 1. Boucle détectée (hops.includes(myNodeId)) → DROP sans markSeen
    // 2. Déduplication (seenMessages.has(msgId)) → DROP
    // 3. Message pour moi → markSeen + decrypt + deliver
    //    TODO(@efficimo/cipher): déchiffrer body avant de l'exposer via onMessageReceived
    //      body entrant = { epk: JsonWebKey, ct: string } (ECIES)
    //      1. ECDH(myPrivateKey, epk) → shared secret
    //      2. HKDF → clé AES-GCM
    //      3. cipher.decrypt(ct, aesKey) → JSON.parse → body applicatif
    //      Si body n'est pas au format ECIES (ex: ancienne version) → livrer en clair
    // 4. Broadcast → markSeen + deliver EN CLAIR + retransmettre à tous sauf source
    //    Pas de déchiffrement : les broadcasts ne sont pas chiffrés (pas de destinataire unique)
    // 5. maxHops dépassé → DROP
    // 6. Route inconnue → file pendante (sans markSeen)
    // 7. Route connue → markSeen + envoyer au nextHop (body chiffré opaque, pas touché)
    throw new Error("TODO: implement MessageForwarder.forward");
  }

  private markSeen(msgId: string): void {
    if (this.seenMessages.size >= this.seenMessagesMax) {
      const oldest = this.seenOrder.shift()!;
      this.seenMessages.delete(oldest);
    }
    this.seenMessages.add(msgId);
    this.seenOrder.push(msgId);
  }
}
