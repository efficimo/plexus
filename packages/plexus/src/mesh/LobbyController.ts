import type { Lobby } from "../lobby/Lobby.js";

export class LobbyController {
  constructor(private readonly lobby: Lobby) {}

  // TODO: reconcile — vérifier sa propre présence dans le lobby
  //   entrée absente ou stale → republier
  //   freeSlots divergents   → mettre à jour
  //   freeSlots=0            → retirer (withdraw)
  //   erreur réseau          → conserver état précédent, retry au prochain cycle
  // TODO: onEntries(entries) — recevoir le résultat partagé de lobby.list()
  //   pour éviter un double appel API avec LobbyObserver
}
