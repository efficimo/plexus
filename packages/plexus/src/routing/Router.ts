import type { RoutingEntry } from "../types.js";

export class Router {
  private readonly table = new Map<string, RoutingEntry>();

  get(nodeId: string): RoutingEntry | undefined {
    return this.table.get(nodeId);
  }

  all(): Map<string, RoutingEntry> {
    return this.table;
  }

  // TODO: applyStateUpdate — Bellman-Ford depuis les routes d'un pair
  //   Inclure publicKey dans la mise à jour : si absent dans la table locale, stocker
  //   Si déjà présent, ne pas écraser (une clé publique est stable dans la vie d'un nœud)
  // TODO: applySplitHorizon — filtrer les routes apprises via un pair avant envoi
  //   Inclure publicKey dans les routes exportées vers le pair (propagation gossip)
  // TODO: removePeer — supprimer toutes les routes via un pair direct perdu
  // TODO: capacityUpdate — mettre à jour freeSlots d'un nœud connu
  // TODO(@efficimo/cipher): getPublicKey(nodeId) — accès rapide à la clé publique d'un nœud
  //   pour que Plexus.send() puisse chiffrer le body sans parcourir toute la table
}
