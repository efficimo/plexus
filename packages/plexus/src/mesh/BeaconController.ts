import type { BeaconProvider } from "../beacon/BeaconProvider.js";

export class BeaconController {
  constructor(private readonly beacon: BeaconProvider) {}

  // TODO: reconcile — vérifier sa propre présence dans le lobby
  //   entrée absente ou stale → republier
  //   freeSlots divergents   → mettre à jour
  //   freeSlots=0            → retirer (withdraw)
  //   erreur réseau          → conserver état précédent, retry au prochain cycle
  // TODO: onEntries(entries) — recevoir le résultat partagé de beacon.list()
  //   pour éviter un double appel API avec LobbyObserver
}
