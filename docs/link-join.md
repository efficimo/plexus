# Se connecter par lien, sans lobby

> Conception, rien n'est implémenté. Voir aussi le [modèle de menace](./threat-model.md) et la
> [limite de débit](./rate-limit.md) (inconnus, `strangerMs`).

## Le problème

Aujourd'hui, un nœud a besoin d'un lobby pour deux choses :

- la **présence** : savoir qui est là ;
- la **signalisation** : échanger l'offre et la réponse WebRTC avant qu'un lien existe.

Le lobby n'est pas de confiance : présences et signaux sont signés. Mais il doit exister et être
joignable. Il faut donc héberger `local-lobby`, ou un équivalent, pour la moindre démo. Cela pose
trois problèmes :

- **pas de démo statique** : GitHub Pages sert la page, mais pas le lobby ;
- **un point de passage obligé** : même relié à tout le maillage, un nœud passe par le lobby pour
  ouvrir un lien direct vers un nœud qu'il joint déjà par relais ;
- **pas de connexion « hors ligne »** : deux personnes qui se parlent (messagerie, QR code) n'ont
  aucun moyen de se relier sans serveur tiers.

Ajouter à côté du lobby un chemin par lien et un chemin par le maillage donnerait trois façons
de faire la même chose, avec trois codes qui divergent. Cette conception les unifie.

## Le principe : un signal, un automate, plusieurs porteurs

Le lobby, le maillage et un lien partagé à la main font la même chose : ils transportent un
`SignalMessage` d'un nœud à un autre. Ils ne diffèrent que sur deux points : comment le message
voyage, et comment on apprend qui contacter. On sépare donc quatre choses, aujourd'hui mêlées
dans `Plexus` :

| Brique                       | Rôle                                           | Aujourd'hui                                 |
| ---------------------------- | ---------------------------------------------- | ------------------------------------------- |
| **Le signal**                | offre, réponse, refus ; signé                  | `SignalMessage`, adressé (`to` obligatoire) |
| **L'automate**               | une tentative de connexion, de l'offre au lien | `connecting`, indexé par `nodeId`           |
| **Les porteurs**             | acheminer un signal                            | le lobby seul (`signal`, `drainSignals`)    |
| **Les sources de candidats** | dire qui contacter                             | le lobby seul (`list`)                      |

Avec un seul format, un seul automate et des porteurs interchangeables, il n'y a plus de cas
particulier. Le lobby devient un porteur et une source parmi d'autres, donc facultatif.

## 1. Un seul format de signal

`SignalMessage` sert pour tout, avec deux champs qui deviennent facultatifs :

- **`to`** : absent, c'est une **offre au porteur**. Celui qui l'ouvre peut y répondre ; c'est le
  cas d'un lien.
- **`expiresAt`**, couvert par la signature : au-delà, le signal est refusé. Il est obligatoire
  pour une offre au porteur, facultatif ailleurs.

Une offre sans `to` ne peut pas être détournée vers un lobby, qui achemine selon `to`. Un nœud
refuse d'ailleurs, par le lobby ou le maillage, une offre qui ne lui est pas adressée. Un format
à part (`LinkOffer`, avec son propre domaine de signature) n'apporterait donc rien.

Une **réponse** reste adressée (`to` = l'émetteur de l'offre) et porte le `sessionId` de l'offre.

## 2. Un seul automate de connexion

### Les sessions

Aujourd'hui, `connecting` est indexé par `nodeId` et suppose que l'on connaît le pair dès
l'offre. Les tentatives sont désormais des **sessions**, indexées par `sessionId` :

```ts
interface Session {
  sessionId: string;
  role: "offer" | "answer";
  /** Le pair : inconnu pour une offre au porteur tant qu'elle n'a pas de réponse. */
  remote?: { nodeId: string; instanceId: string; user: PlexusUser; publicKey: PublicKeyJwk };
  /** Par où répondre, et par où viennent les signaux de cette session. */
  carrier: SignalCarrier;
  /** `connectTimeoutMs` après le début, ou `expiresAt` pour une offre au porteur. */
  deadline: number;
  offer?: PendingOffer;
  answer?: PendingAnswer;
}
```

`handleOffer`, `handleAnswer` et `handleReject` deviennent communs à tous les porteurs. Chacun
applique la même vérification (signature, empreinte, utilisateur), le même `acceptPeer`, et
consulte `banned` et `retryAfter` de la même façon.

Ce qui ne change pas :

- **Au plus une tentative par pair connu** : une nouvelle offre d'un même `nodeId` remplace
  l'ancienne (`superseded`), comme aujourd'hui.
- **Une session sans pair** (offre au porteur en attente) n'occupe pas d'emplacement direct. Les
  offres en attente sont plafonnées (8 par défaut). À la réponse, la session prend son pair et
  compte comme les autres. S'il ne reste plus d'emplacement, la réponse est refusée.

### Ce que cela change dans le transport

`PeerTransport.createOffer(remoteId)` exige de connaître le pair ; une offre au porteur ne le
connaît pas encore. `remoteId` passe donc de `createOffer` à `complete` :
`createOffer(remoteId?)`, puis `complete(answerSdp, remoteId)`.

- `WebRtcTransport` ne s'en sert que pour nommer le lien.
- `MemoryTransport` vérifie aujourd'hui `session.answerer`. Pour une offre au porteur, il le
  laissera vide et le fixera à l'acceptation.

## 3. Les porteurs

```ts
interface SignalCarrier {
  readonly name: "lobby" | "mesh" | "app";
  send(message: SignalMessage): Promise<void>;
  readonly incoming: ReadonlyObservable<SignalMessage>;
}
```

Une session répond toujours par le porteur qui lui a apporté l'offre.

### Le lobby

C'est ce qui existe : `send` appelle `lobby.signal`, et `incoming` est alimenté par
`drainSignals` à chaque `signalPollIntervalMs`. `MultiLobby` ne change pas.

### Le maillage

`send` envoie un message adressé de type réservé `plexus:signal`, et `incoming` reçoit ceux qui
arrivent. Comme `plexus:limits`, ces messages sont traités par `Plexus` et jamais remis à
l'application.

- **Même vérification**, plus `stamps.from === message.from`.
- **Chiffré de bout en bout**, comme tout message adressé : les relais ne voient pas le SDP, donc
  pas les adresses IP des candidats, ce que le lobby, lui, voit.
- **Limite de débit** : la limite par origine s'applique, avec un plafond propre et bas pour les
  signaux.
- Une option `meshSignaling: false` le coupe.

### Le porteur applicatif

L'application transporte elle-même le signal. Plexus fournit le `SignalMessage` signé (les
paramètres WebRTC, l'identité, l'échéance), et vérifie celui qu'on lui rend. **Tout le reste est
hors de Plexus** : comment le signal voyage (URL, code à copier, QR code, messagerie), comment il
est encodé ou compressé, et qui le génère (l'application elle-même ou un outil externe).

- **Le signal est un objet JSON** : `JSON.stringify` suffit à le transporter. Plexus le reçoit en
  `unknown` et le valide par son schéma, comme ce qui vient du lobby.
- Plexus fait de l'ICE « vanilla » : il attend la fin de la collecte des candidats et produit
  **un seul SDP**, complet. Un seul objet suffit donc dans chaque sens.
- Il n'y a pas de refus à transporter : un refus fait échouer l'opération localement.

### Pour référence : ce que l'application peut en faire

Rien de ce qui suit n'est à faire dans Plexus ; ce sont des pistes pour une application ou un
outil externe.

- **Une URL** : le signal compressé (`CompressionStream("deflate-raw")`) et encodé en base64url,
  dans le fragment (`#…`), que le navigateur n'envoie pas au serveur qui sert la page. Préfixer
  d'une version permet de changer d'encodage sans casser les anciens liens. La démo fera ainsi.
- **Un QR code** : face à face, deux téléphones se relient sans aucun serveur. L'un affiche
  l'offre, l'autre la scanne et affiche sa réponse, que le premier scanne à son tour. Le signal
  complet pèse quelques kilo-octets (à mesurer), trop pour un QR code (2 953 octets au plus). Un
  encodage compact y tiendrait. Il ne garderait du SDP que `ice-ufrag`, `ice-pwd`, l'empreinte
  DTLS (32 octets) et deux ou trois candidats, le reste se reconstruisant, car Plexus ouvre
  toujours un seul DataChannel de la même façon. Il passerait aussi les clés publiques en binaire
  plutôt qu'en JWK. Au-delà, un QR code animé (plusieurs images à la suite) porte plus.

## 4. Les sources de candidats

Les présences du lobby et les annonces de route deviennent un même candidat :

```ts
interface Candidate {
  nodeId: string;
  instanceId?: string;
  publicKey: PublicKeyJwk;
  user: PlexusUser; // vérifié
  freeSlots?: number;
  /** Par où lui proposer un lien. */
  carrier: SignalCarrier;
}
```

- **Lobby** : ses présences vérifiées, avec le porteur lobby.
- **Maillage** : les nœuds de la table de routage à distance > 1. Leur `RouteAdvert` porte déjà
  la clé publique et l'utilisateur vérifiés ; il y gagne un `freeSlots` facultatif, pour ne pas
  proposer de lien à un nœud plein. Les annonces sont déjà réémises toutes les
  `routeAdvertIntervalMs` : le champ ne coûte presque rien. Le porteur est le maillage.
- **Un nœud connu des deux** est contacté par le maillage : sans serveur, et chiffré.

Un seul `discover` parcourt ces candidats, avec la même règle d'initiative (le plus petit
`nodeId` de la paire propose), `retryAfter`, `banned` et `acceptPeer`. Un maillage n'a pas besoin
d'être complet : un nœud garde des emplacements pour les arrivées. Le choix des pairs pourra
s'affiner (voir la topologie dans la [feuille de route](./roadmap.md)) ; le premier découpage
prend le premier qui convient.

## 5. L'arrivée dans le maillage

Un seul lien suffit pour retrouver tout le réseau :

1. **Tout de suite, par relais.** Dès le lien ouvert, les annonces de route arrivent par ce
   voisin : le nouveau nœud voit tous les nœuds joignables, et peut leur écrire en passant par
   lui.
2. **Ensuite, en direct.** Le porteur maillage propose des liens directs aux nœuds lointains,
   dans la limite de `maxDirect`, sans lobby.

Ce qui en limite la portée :

- **Chaque nœud reste maître de ses liens.** `acceptPeer` s'applique partout : un nœud qui
  n'accepte que certains utilisateurs refuse le lien direct et reste joignable par relais. Le
  nouveau venu reste aussi un inconnu pendant `strangerMs`, avec un débit limité.
- **Le premier voisin est un point fragile.** S'il part avant que d'autres liens directs se
  soient ouverts, le nouveau nœud est coupé. À l'arrivée par un lien, un nœud qui n'a qu'un seul
  voisin direct propose donc sans attendre des liens à deux ou trois nœuds lointains, sans
  attendre le prochain `discover`.

## 6. Après un redémarrage

WebRTC demande une offre neuve à chaque connexion : une adresse retenue d'une session à l'autre
ne sert à rien. Sans lobby, un nœud qui redémarre **seul** n'a donc aucun moyen de revenir dans le
maillage. Il lui faut un nouveau lien, ou un lobby.

- **Recharger un onglet** ne pose pas de problème si un autre onglet du navigateur tient le nœud :
  il reste dans le maillage, et l'onglet rechargé le rejoint comme satellite.
- **Fermer le navigateur**, ou recharger le seul onglet, coupe le nœud. Le
  [carnet des utilisateurs vus](./seen.md) se souvient de **qui** on connaît, pas de **comment**
  les rejoindre.
- **Le lobby garde ce rôle** : pour une application qui doit revenir seule après un redémarrage,
  il reste nécessaire, au moins comme point de retour. On pourra l'alléger plus tard : le lobby ne
  servirait qu'à revenir, et le maillage à tout le reste.

## 7. L'API

### Une offre, et un seul point d'entrée pour les signaux

```ts
// Alice
const offer = await mesh.createOffer({ ttlMs: 10 * 60_000 });
share(offer.signal); // à l'application de l'encoder et de le transmettre
const bob = await offer.peer; // Peer, une fois la réponse appliquée
offer.cancel();

// Bob, et Alice quand la réponse lui revient : le même appel
const received = await mesh.acceptSignal(signal); // `unknown`, validé par Plexus
if (received.kind === "answer") {
  received.from; // qui invite (profil signé, userId), à montrer avant de répondre
  share(received.signal); // la réponse, à renvoyer
}
const peer = await received.peer;
```

- **Un seul point d'entrée, dans les deux sens.** `acceptSignal` reçoit une offre (il rend une
  réponse) ou une réponse (il ouvre le lien). Une réponse peut arriver dans n'importe quel onglet
  du navigateur d'Alice, par exemple un nouvel onglet ouvert par une URL : il la remet au
  gateway, qui tient l'offre.
- **`acceptSignal` sur un maillage déjà relié** : c'est la même opération pour un nœud seul et
  pour un nœud déjà relié. Dans ce second cas, le lien **fusionne deux maillages**.
- **`acceptPeer` des deux côtés**, comme pour le lobby : Bob avant de répondre, Alice avant
  d'ouvrir le lien.
- **Sous `Mesh`, le nœud** : `Plexus.createOffer` rend `{ sessionId, signal, expiresAt }`,
  `Plexus.acceptSignal` rend la réponse ou `{ kind: "connected", nodeId }`, et
  `Plexus.onSessionSettled` annonce la fin de chaque session portée par l'application (lien
  ouvert, ou `reason` : `offer expired`, `cancelled`…). `Mesh` en tire `peer`.
- **Au plus 8 offres en attente** de réponse par nœud. Tant qu'elle n'a pas de réponse, une offre
  n'occupe pas d'emplacement direct ; elle en prend un quand sa réponse est acceptée.

### Le lobby facultatif

- `Plexus.connect(options)` sans lobby : le premier argument devient facultatif. Un objet qui a
  `announce` est un lobby ; sinon ce sont les options.
- `PlexusConfig.lobby` devient facultatif. Sans lobby, le porteur et la source du lobby
  n'existent pas : ni `announce`, ni `discover` du lobby, ni `pollSignals`.
- Un nœud sans lobby ni lien est seul : `peers` reste vide jusqu'à ce qu'il ouvre un lien, ou
  qu'on ouvre le sien.

## Onglets

`createOffer` et `acceptSignal` sont des opérations du nœud. Un satellite les fait passer par le
gateway (`Operation`), comme `send` ou `refreshRates`. Les sessions vivent dans le gateway : si
son onglet se ferme, les offres en attente sont perdues (leurs `RTCPeerConnection` aussi), et
`offer.peer` rejette.

## Sécurité

- **Une offre au porteur est à usage unique.** Quiconque la détient peut y répondre, et la
  première réponse valide la consomme. Une offre qui fuit laisse donc entrer **un** inconnu,
  avant `expiresAt`, si `acceptPeer` l'accepte. Cet inconnu reste un inconnu : `strangerMs` et la
  limite de débit s'appliquent.
- **Pas d'usurpation.** Un intermédiaire qui relaie l'offre peut la remplacer par la sienne, mais il
  apparaît alors sous sa propre identité, signée : il ne peut pas se faire passer pour Alice.
  `received.from` montre qui invite avant de répondre. Comparer les `userId`, ou un code court comme
  pour `inviteDevice({ confirm })`, le confirme.
- **Adresses IP.** Le lien contient les candidats ICE d'Alice, dont son adresse publique. Les
  navigateurs masquent les adresses locales (mDNS). Le lien en révèle autant qu'une présence dans
  le lobby, mais à son seul porteur. Il ne faut le partager qu'avec qui l'on veut joindre.
- **Le fragment n'est pas secret partout** : historique du navigateur, aperçus de liens des
  messageries. L'usage unique et `expiresAt` en bornent la portée.

## Décisions proposées

| Question                 | Proposition                                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Durée de vie d'une offre | `ttlMs`, 10 min par défaut, plafonné à 1 h. L'onglet de l'émetteur doit rester ouvert.                         |
| Usage unique             | Oui : une offre WebRTC ne sert qu'une fois. Pour inviter plusieurs personnes, un lien chacune.                 |
| `acceptPeer`             | Appliqué des deux côtés, quel que soit le porteur.                                                             |
| STUN                     | Celui d'aujourd'hui par défaut (`stun.l.google.com`), remplaçable par `iceServers`.                            |
| TURN                     | Aucun par défaut : un TURN ouvert est vite détourné. Documenter `iceServers` ; la démo lit un TURN facultatif. |
| Fusion de deux maillages | Permise : `acceptSignal` sur un maillage déjà relié.                                                           |
| Invitation d'appareil    | Pas dans ce découpage. Plus tard, le même échange pourra porter l'offre et l'invitation.                       |

**Sans TURN**, deux nœuds derrière des NAT symétriques ne se relient pas. Le routage multi-sauts
limite le problème : il suffit qu'un des nœuds du maillage joigne chacun des deux.

**À vérifier à l'implémentation.** Une offre attend sa réponse plusieurs minutes, et les
correspondances NAT de ses candidats « server-reflexive » peuvent avoir expiré entre-temps. ICE
s'en remet souvent grâce aux candidats « peer-reflexive » découverts pendant les vérifications,
mais il faut le mesurer entre deux réseaux réels. Si cela échoue trop, il faudra raccourcir
`ttlMs` par défaut.

## Ce que cela ne fait pas

- **Pas de découverte sans lobby ni lien** : on ne trouve pas un maillage qu'on ne connaît pas.
- **Pas de serveur de rendez-vous** : un service qui relaierait la réponse automatiquement serait
  un lobby, et le lobby existe déjà.
- **Pas de retour automatique après un redémarrage sans lobby** (voir
  [Après un redémarrage](#6-après-un-redémarrage)).
- **Pas d'encodage** : URL, compression, QR code restent à l'application ou à un outil externe
  (voir [Pour référence](#pour-référence--ce-que-lapplication-peut-en-faire)).

## Découpage proposé

1. **Sessions et porteurs, sans changement visible.**
   - `connecting` devient une table de sessions par `sessionId`.
   - Interfaces `SignalCarrier` et `Candidate`, avec le lobby comme seul porteur et seule source.
   - `remoteId` passe de `createOffer` à `complete` dans `PeerTransport`.
   - Les tests existants servent de garde-fou ; c'est la PR la plus sensible, dans `Plexus.ts`.
2. **Porteur maillage et lobby facultatif.**
   - `plexus:signal`, `freeSlots` dans `RouteAdvert`, `Plexus.connect(options)`.
   - Test en mémoire : trois nœuds en chaîne, puis un lien direct entre les deux bouts sans passer
     par le lobby.
3. **Porteur applicatif.**
   - `to` facultatif et `expiresAt`, `createOffer` et `acceptSignal`.
   - Opérations d'onglet.
   - Test : deux nœuds sans lobby, reliés par un lien, puis un troisième relié à l'un et joint par
     l'autre via le maillage.
4. **Démo.**
   - Bouton « Inviter par lien » ; l'encodage en URL est celui de la démo, pas de Plexus.
   - Ouverture du signal du fragment au chargement de la page.
   - `LOBBY_URL` facultative.
