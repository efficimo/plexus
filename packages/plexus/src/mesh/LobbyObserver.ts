import type { PresenceEntry } from "../beacon/BeaconProvider.js";

export class LobbyObserver {
  // TODO: reconcile — si freeSlots > 0, chercher de nouveaux pairs dans le lobby
  //   freeSlots = 0 → skip
  //   cache valid   → utiliser le cache
  //   candidat trouvé → déléguer à ConnectionRecovery
  // TODO: onEntries(entries: PresenceEntry[]) — recevoir le résultat partagé de beacon.list()
  //   partagé avec BeaconController pour n'émettre qu'un seul appel API par tick
  // TODO: onDirectRelease — déclencher immédiatement un cycle de découverte
}
