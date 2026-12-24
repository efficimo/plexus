# Feuille de route : briques prévues

Ces briques existaient sous forme de classes vides (`gateway/`, `mesh/`, `connection/`), jamais
branchées : `Plexus` fait déjà lui-même la présence au lobby et la découverte des pairs. Leurs
notes de conception sont gardées ici ; le code viendra avec chaque fonctionnalité.

## Gateway par navigateur (`GatewayManager`)

Conception retenue : « Plusieurs onglets » dans [la proposition d'API](./api-proposal.md).
L'élection par `ANNOUNCE`, horodatage et `GATEWAY_HEARTBEAT` envisagée ici est remplacée par un
verrou Web Locks, que le navigateur libère seul à la fermeture ou au plantage de l'onglet.

- Rôles d'onglet, échanges par `BroadcastChannel` et passation : livrés (étape 7).
- Passation préventive sur `visibilitychange=hidden` : écartée tant qu'un onglet caché garde son
  nœud ; à revoir si un navigateur gèle les onglets cachés sans libérer leurs verrous.
- Pré-alimenter la table de routage du nouveau gateway avec un instantané : écarté, une route
  sans voisin réel serait ré-annoncée et jamais retirée. Le [carnet des utilisateurs vus](./seen.md)
  garde à la place qui existe, hors du routage.

## Topologie des liens directs (`TopologyController`)

- `desiredDirect = hotCandidates ∪ diversityCandidates`.
  - liens chauds : les `hotSlots` pairs avec qui l'on échange le plus (fenêtre glissante) ;
  - diversité : un représentant par région topologique (nœuds groupés par `via`),
    score = tailleRégion × 0,6 + (1 / latence) × 0,4.
- À connecter : `desiredDirect \ currentDirect` → `DIRECT_PROPOSAL` ; à libérer :
  `currentDirect \ desiredDirect`, avec hystérèse → `DIRECT_RELEASE`.
- Ne jamais libérer un lien si les régions couvertes passent sous `minDiversity`.
- Anti-spam : une proposition par paire et par fenêtre au plus.

## Reprise des connexions (`ConnectionRecovery`)

- Retenter les pairs perdus ou suspects de `desiredDirect`, par priorité : diversité, puis liens
  chauds, puis les autres ; au plus `recoveryParallelism` tentatives WebRTC simultanées.
- Backoff exponentiel plafonné ; état `lost` après `maxRetries` échecs.
- Sonder un pair perdu par le maillage (`DIRECT_PROBE`) avant de rouvrir un lien.
- Au retour de visibilité de l'onglet, marquer `suspected` les DataChannels non ouverts et
  relancer la reprise.

## Lobby (`LobbyController`, `LobbyObserver`)

- Un seul `lobby.list()` par tick, partagé entre la vérification de sa propre présence et la
  recherche de pairs.
- Présence absente ou périmée → republier ; `freeSlots` divergents → mettre à jour ;
  `freeSlots = 0` → se retirer ; erreur réseau → garder l'état, réessayer au tick suivant.
- Découverte seulement s'il reste des places ; une libération de lien direct déclenche aussitôt
  un cycle.

## Limite de débit par pair (`RateLimiter`)

Conception : [rate-limit.md](./rate-limit.md). Livrée en quatre étapes : seaux et limites à
l'arrivée et aux relais, presets ; annonce et file de l'émetteur ; surcharges par type et par pair ;
avis `slowDown` et refus temporaire du voisin récidiviste.

## Messagerie par portées

Conception : [messaging-api.md](./messaging-api.md). Quatre portées (maillage, pair, canal, canal
d'un pair), contrats `defineChannel` qui typent message, requête et réponse. Découpée en trois
PR : contrats et portée du type ; portées d'un pair ; handlers par pair.

## Connexion par lien, sans lobby

Conception : [link-join.md](./link-join.md). Le lobby, le maillage et un lien partagé à la main
deviennent trois porteurs d'un même signal, traité par un seul automate de connexion : le lobby
devient facultatif. Découpée en quatre PR : sessions et porteurs ; porteur maillage et lobby
facultatif ; porteur applicatif (offre et réponse transportées par l'application) ; démo.
Complétée par deux formats d'invitation compacts, `signed` et `minimal` (section 8).
