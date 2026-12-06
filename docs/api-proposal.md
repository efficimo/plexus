# Proposition d'API : simple par défaut, configurable en profondeur

> Statut : étapes 1 à 6 du [découpage](#découpage-proposé) implémentées ; la 7 reste à faire.
> Changement d'API publique, acceptable avant 1.0. Voir [Écarts](#écarts-avec-limplémentation)
> pour ce qui diffère de la proposition initiale.

## Le principe

L'intérieur de Plexus peut rester complexe : routage, signatures, attestations de relais,
anti-rejeu, schémas. La surface doit l'être le moins possible. Trois niveaux, chacun construit
sur le suivant :

| Niveau      | Pour qui                         | Point d'entrée                                |
| ----------- | -------------------------------- | --------------------------------------------- |
| 1. Démarrer | « quelques lignes et ça marche » | `Plexus.connect(lobby, { profile })`          |
| 2. Régler   | une application réelle           | les options de `connect`                      |
| 3. Composer | tout contrôler                   | `new Plexus(config)` et les briques actuelles |

Le niveau 3 est l'API d'aujourd'hui, inchangée. Les niveaux 1 et 2 sont une façade : **aucun
changement du format réseau**.

## Niveau 1 : démarrer

```ts
import { HttpLobby, Plexus } from "@efficimo/plexus";

const lobby = HttpLobby.create("https://lobby.example");
const mesh = await Plexus.connect(lobby, { profile: { name: "Kaito" } });

mesh.peers.subscribe((peers) => render(peers)); // qui est là, mis à jour en direct

mesh.messages.subscribe(({ from, type, body }) =>
  console.log(from.user.profile.getValue().name, type, body),
);
mesh.handle("ping", () => "pong"); // la valeur retournée répond à la requête

await mesh.broadcast("chat", { text: "Salut !" });
const [peer] = mesh.peers.getValue();
await peer.send("chat", { text: "Rien que pour toi" });
console.log(await peer.request("ping")); // "pong"
```

`connect` prend les décisions courantes, aujourd'hui laissées à l'application (la démo les
code elle-même) :

| Décision                  | Défaut                                                               |
| ------------------------- | -------------------------------------------------------------------- |
| Clé utilisateur           | créée une fois par navigateur (`detectIdentityStore`, `plexus-user`) |
| Clé de nœud               | une par navigateur (`plexus-node`), portée par l'onglet élu gateway  |
| Onglets                   | un gateway élu par navigateur ; les autres onglets passent par lui   |
| Stockage                  | IndexedDB, sinon chiffré, sinon mémoire (`detectIdentityStore`)      |
| Certificat et profil      | `createPlexusUser` avec `profile`                                    |
| Transport                 | WebRTC, serveurs STUN publics                                        |
| Entrée dans le maillage   | `join()` fait par `connect`                                          |
| Délais, sauts, anti-rejeu | valeurs actuelles                                                    |

Sortie : `await mesh.close()`.

## Le lobby : toujours un objet

`connect` reçoit toujours un objet `Lobby`, créé par une fabrique : jamais une URL nue. Le lobby
est ainsi configurable au même endroit, quel que soit son type, et une application peut fournir
le sien.

```ts
// HTTP : l'URL, puis des options facultatives
const lobby = HttpLobby.create("https://lobby.example", {
  headers: { Authorization: `Bearer ${token}` },
  // announceIntervalMs, discoveryIntervalMs, signalPollIntervalMs : rythme propre à ce lobby
});

// En mémoire : tests et démos dans une seule page
const lobby = MemoryLobby.create();

// Plusieurs lobbys vus comme un seul
const lobby = MultiLobby.create([
  HttpLobby.create("https://lobby-eu.example"),
  HttpLobby.create("https://lobby-us.example"),
]);

// Un lobby maison : il suffit d'implémenter l'interface
interface Lobby {
  announce(entry: PresenceEntry): Promise<void>;
  withdraw(nodeId: string): Promise<void>;
  list(): Promise<PresenceEntry[]>;
  signal(message: SignalMessage): Promise<void>;
  drainSignals(nodeId: string): Promise<SignalMessage[]>;
}
```

- **Renommage** : `BeaconProvider`, `HttpBeacon` et `MemoryBeacon` deviennent `Lobby`,
  `HttpLobby` et `MemoryLobby`, le mot que toute la documentation emploie déjà. Les fabriques
  `create` remplacent `new` ; les constructeurs restent accessibles au niveau 3.
- **Les rythmes de lobby** (annonce, recherche de pairs, relève des signaux) passent des options
  de `Plexus` à celles du lobby : ils dépendent du lobby, pas du nœud.
- **`MultiLobby` est un `Lobby` comme les autres**, donc `connect` n'a pas à le connaître :
  - `announce` et `withdraw` partent sur tous les lobbys ; l'appel n'échoue que si tous échouent ;
  - `list` fusionne les présences, une par `nodeId`, la plus récente (`publishedAt`) ;
  - `signal` part sur tous les lobbys, `drainSignals` relève sur tous ; un même signal reçu deux
    fois est ignoré (même émetteur, même `sessionId`, même `kind`) ;
  - un lobby injoignable est signalé dans `mesh.diagnostics.errors` sans bloquer les autres.
- **Pourquoi plusieurs lobbys sont sans risque** : présences et signaux sont signés et vérifiés
  par les nœuds. Un lobby malveillant parmi d'autres ne peut rien falsifier, seulement se taire,
  et les autres prennent le relais. Plus de point unique de défaillance pour l'amorçage.

## Pairs et utilisateurs : des objets observables

Aujourd'hui `nodes` est un `Record<nodeId, NodeEntry>` réémis en entier au moindre changement,
et on adresse un pair par une chaîne. Proposition : des **poignées** stables.

Deux axes, nœud et utilisateur, chacun avec sa version distante et sa version locale : la
version locale **étend** la distante, elle ne la remplace pas.

|             | Distant | Local (cet appareil)      |
| ----------- | ------- | ------------------------- |
| Nœud        | `Peer`  | `Me`                      |
| Utilisateur | `User`  | `MyUser` (`mesh.me.user`) |

```ts
mesh.peers: ReadonlyObservableValue<Peer[]>; // tous les nœuds joignables, directs ou relayés
mesh.users: ReadonlyObservableValue<User[]>; // regroupés par utilisateur, moi compris
mesh.me: Me;                                 // ce nœud

/** Ce qu'ont en commun tous les nœuds, distants ou non. (`Node` est déjà un type du DOM.) */
interface MeshNode {
  readonly nodeId: string;
  readonly user: User;
}

/** Un nœud distant : on peut lui écrire. */
interface Peer extends MeshNode {
  readonly state: ReadonlyObservableValue<"connecting" | "connected" | "routed" | "gone">;
  readonly distance: ReadonlyObservableValue<number>;
  readonly messages: ReadonlyObservable<Message>; // tout ce que ce pair m'envoie
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>;
  request<T>(type: string, body?: unknown, options?: RequestOptions): Promise<T>;
}

/** Ce nœud. */
interface Me extends MeshNode {
  readonly user: MyUser;
  readonly role: ReadonlyObservableValue<"gateway" | "satellite">; // cet onglet, voir « Plusieurs onglets »
}

/** Un utilisateur et ses appareils. */
interface User {
  readonly userId: string;
  readonly profile: ReadonlyObservableValue<UserMetadata>;
  readonly nodes: ReadonlyObservableValue<Peer[]>;   // ses appareils joignables : un nœud par navigateur
  send(type: string, body?: unknown, options?: SendOptions): Promise<void>; // à tous ces nœuds
}

/** L'utilisateur local : ce que seul le détenteur de la clé utilisateur peut faire. */
interface MyUser extends User {
  readonly holdsKey: boolean; // faux sur un appareil invité
  setProfile(metadata: UserMetadata): Promise<void>; // signe et propage
  inviteDevice(options?: { ttlMs?: number }): Promise<DeviceInvite>; // voir « Clés et appareils »
  exportBackup(passphrase: string): Promise<IdentityBackup>;
}
```

Règles qui font la différence :

- **Identité stable** : un même nœud garde le même objet `Peer` tant qu'il est connu. La liste
  n'est réémise qu'à l'arrivée ou au départ d'un nœud ; un changement de distance ou de nom passe
  par l'observable du pair concerné. Moins de rendus, clés React naturelles.
- **Un pair parti** passe à `gone` puis sort de la liste ; un `send` sur lui échoue proprement
  (`PlexusNoRouteError`), comme aujourd'hui.
- L'application raisonne en **personnes** : `user.send` vise tous ses appareils, ce qui manque
  aujourd'hui.
- **Un seul chemin pour tous** : `x.user.profile` marche pour un pair comme pour soi, et un
  composant qui affiche un nœud accepte indifféremment un `Peer` ou `Me` (`MeshNode`).
- **Mes autres appareils** sont `mesh.me.user.nodes` (ce nœud n'y figure pas : on ne s'écrit pas
  à soi-même), et `mesh.me.user.send(…)` leur écrit à tous : la synchronisation entre appareils
  sans API dédiée.
- **Les actions vont à leur propriétaire** : profil, invitation d'appareil et sauvegarde portent
  sur la clé utilisateur, donc sur `MyUser` ; `Me` ne garde que ce qui est propre au nœud.
- `mesh.me.user` est le même objet que l'entrée de `mesh.users` qui me représente.

## Clés et appareils

### Les clés ne s'envoient pas

L'API n'a aucun appel pour échanger des clés, et c'est voulu :

- **Les clés publiques circulent seules.** Celle d'un nœud est jointe à tout ce qu'il publie
  (présence, signaux, annonces de route, enveloppes), toujours vérifiable par son empreinte, le
  `nodeId`. C'est elle qui sert à chiffrer les messages qui lui sont adressés : la clé du
  destinataire arrive avec sa route.
- **Les clés privées ne quittent pas l'appareil.** `connect` les crée ou les recharge ; elles sont
  non extractibles, sauf la clé utilisateur, gardée exportable pour la sauvegarde (voir plus bas).

Le seul moment où une clé doit voyager, c'est l'ajout d'un appareil.

### Ajouter un appareil : l'invitation (par défaut)

La clé utilisateur ne quitte pas le navigateur où elle a été créée. Sur un téléphone,
`connect` en créerait une autre : une autre personne. Pour qu'il rejoigne le même utilisateur,
un appareil déjà connecté l'invite, **sans que la clé utilisateur ne voyage** :

```ts
// Sur l'ordinateur, déjà connecté
const invite = await mesh.me.user.inviteDevice(); // { link, expiresAt } : lien ou QR code, usage unique
showQrCode(invite.link);

// Sur le téléphone
const mesh = await Plexus.connect(lobby, { invite: link });
// mesh.me.user.userId est celui de l'ordinateur, qui apparaît dans mesh.me.user.nodes
```

Sous le capot (tel qu'implémenté) :

1. Le jeton porte le `nodeId` de l'appareil qui invite, son `userId`, un secret de 256 bits à
   usage unique et son échéance. L'application en fait un lien ou un QR code.
2. Le nouvel appareil crée sa clé de nœud et une **clé d'appareil** (une par navigateur), rejoint
   le maillage sous une identité provisoire (son propre utilisateur), et envoie à l'invitant une
   requête `plexus:invite` : le secret et la clé publique d'appareil. La requête est chiffrée pour
   l'invitant et signée par le nœud : secret et `nodeId` sont liés.
3. L'invitant retire le secret (usage unique, accepté ou non), signe un certificat pour **ce**
   `nodeId` et une **délégation** pour la clé d'appareil, et les renvoie avec le profil. Le nouvel
   appareil vérifie l'un et l'autre, les garde, quitte le maillage et le rejoint aussitôt comme
   nœud de l'utilisateur, avec la même clé de nœud.
4. Option `confirm` : l'invitant reçoit un code à 6 chiffres dérivé des deux `nodeId` et du
   secret, que le nouvel appareil affiche aussi (`onInviteCode`). Refuser rejette l'appareil.
5. Un autre onglet du navigateur invité présente la délégation et une preuve signée par la clé
   d'appareil pour son propre `nodeId` (`plexus:certify`) au premier nœud de l'utilisateur qui
   détient la clé : il obtient son certificat sans nouvelle invitation. Un onglet rechargé
   réutilise le certificat gardé.

Un appareil invité n'a pas la clé utilisateur, mais son `mesh.me.user` reste un `MyUser` :
`setProfile` et `inviteDevice` y passent par un appareil qui détient la clé (requête chiffrée à
un des nœuds de l'utilisateur), ou échouent si aucun n'est joignable. `exportBackup` y échoue :
il n'y a rien à sauvegarder. `mesh.me.user.holdsKey` dit si cet appareil détient la clé.

### Secours : la sauvegarde chiffrée

Perdre tous ses appareils, ou vider les données du site, c'est perdre la clé utilisateur, donc
l'utilisateur. La sauvegarde chiffrée par phrase de passe existe déjà ; elle devient une méthode :

```ts
const backup = await mesh.me.user.exportBackup(passphrase); // JSON, à télécharger ou copier
await Plexus.connect(lobby, { restore: { backup, passphrase } });
```

Ici la clé utilisateur voyage, chiffrée. C'est le recours, pas le chemin normal.

### Persistance dans le navigateur

- Les clés sont dans IndexedDB, et `connect` demande la persistance (`navigator.storage.persist()`) :
  le navigateur ne les évincera pas pour faire de la place. Firefox affiche alors une demande à
  l'utilisateur ; Chrome et Edge décident seuls.
- Rien ne survit à un vidage explicite des données du site, quel que soit le navigateur : c'est
  le cas d'usage de la sauvegarde. L'Origin Private File System ne protège pas davantage, il est
  vidé avec le reste.
- Exporter la sauvegarde : un téléchargement classique et un champ de fichier pour la relire,
  partout. Enregistrer dans un fichier choisi par l'utilisateur (File System Access API) ne marche
  que sous Chrome et Edge ; Firefox et Safari ne l'implémentent pas. Plexus fournit l'objet
  `IdentityBackup`, l'application choisit comment le stocker.

## Plusieurs onglets : un gateway par navigateur

Un navigateur est **un seul nœud**, quel que soit le nombre d'onglets ouverts : une clé de nœud,
un `nodeId`, un jeu de connexions WebRTC. Un onglet porte le nœud (le **gateway**) ; les autres
(**satellites**) passent par lui.

- **Élection par Web Locks.** Chaque onglet demande le verrou `<namespace>-gateway`
  (`navigator.locks.request`) : celui qui l'obtient est le gateway et le garde tant qu'il vit. À
  sa fermeture, ou s'il plante, le navigateur libère le verrou et le donne à l'onglet qui
  l'attend depuis le plus longtemps. Ni battement de cœur, ni horodatage, ni délai de détection.
  Sans Web Locks ou sans `BroadcastChannel`, `connect` se replie sur `tabs: "independent"`.
- **Même API dans tous les onglets.** `connect` renvoie un `mesh` identique, que l'onglet soit
  gateway ou satellite : mêmes `peers`, `users`, `messages`, mêmes `send` et `request`. La façade
  ne voit le nœud que par un `MeshPort` (`mesh.port`) : `Plexus` sur le gateway, un proxy sur
  `BroadcastChannel` (`<namespace>-tabs`) chez un satellite. Le gateway envoie à chaque satellite
  un instantané (nœuds, utilisateurs, capacité, profil) puis les changements ; il chiffre, signe
  et envoie pour lui. `mesh.me.role` (`"gateway"` ou `"satellite"`) n'est là que pour qui veut le
  savoir.
- **Livraison entre onglets : par canal.** Chaque onglet déclare au gateway les types qu'il
  traite (`handle`) :
  - un message reçu va à tous les onglets (un seul envoi sur `BroadcastChannel`) ; chacun ne le
    remet qu'à ses abonnés, donc un canal ouvert dans un seul onglet n'est lu que là ;
  - une réponse va au **seul onglet** qui a fait la requête ;
  - une requête reçue est traitée par **un seul onglet** : le plus ancien qui a un `handle` pour
    ce type. Sans handler dans aucun onglet, elle échoue aussitôt côté appelant (`NO_HANDLER`).
- **Viser un onglet sans l'adresser.** Un pair distant ne connaît que le `nodeId` : les onglets
  ne sont pas adressables. Le nom du canal fait le travail. Un nom connu de tous (`chat`) donne un
  canal **global au nœud** ; un nom unique (`edit:${sessionId}`), ouvert par un seul onglet et
  transmis au pair dans une première requête, donne un canal **propre à cet onglet**. Fermer
  l'onglet ferme le canal : la requête suivante reçoit `NO_HANDLER`, jamais un autre onglet.
  `handle(type, handler, { exclusive: true })` refuse l'ouverture si un autre onglet traite déjà
  ce type. Le nom n'est pas un secret : le handler vérifie `from` comme d'habitude.
- **Passation.** Le nouveau gateway rouvre le nœud avec la même clé : même `nodeId`, les pairs
  voient le même nœud revenir et remplacent l'ancien lien, comme pour un onglet rechargé. Les
  satellites redéclarent leurs canaux et reçoivent un nouvel instantané ; les poignées (`Peer`,
  `User`, `Me`) restent les mêmes objets. Une requête en vol à ce moment-là échoue explicitement
  (`PlexusStateError`), elle n'est ni rejouée ni perdue en silence.
- **Une clé de nœud par navigateur** (`<namespace>-node`), au lieu d'une par onglet : le passage
  au gateway change une fois le `nodeId` des onglets, pas le `userId`. Un appareil invité se
  recertifie seul, par sa délégation.
- **Le piège des clés partagées disparaît.** Deux onglets ne font jamais tourner deux nœuds avec
  la même clé : le verrou l'empêche. Avec `tabs: "independent"` (un nœud par onglet, gateway
  désactivé), `connect` donne à chaque onglet sa propre clé de nœud. Le piège ne revient que si
  l'application fournit elle-même la même clé de nœud à plusieurs onglets dans ce mode.
- **En attendant le gateway**, `connect` garde une clé de nœud par onglet, stable au
  rechargement (`sessionStorage`).

## Communications : directes, et des canaux typés en option

> Remplacé par [l'API de messagerie par portées](./messaging-api.md) : `subscribe` à plat, canal
> ouvert avec un pair, contrats qui typent message, requête et réponse. La section ci-dessous
> décrit l'API livrée aujourd'hui.

L'usage direct suffit pour tout ; rien n'oblige à déclarer quoi que ce soit avant d'échanger.

```ts
mesh.messages: ReadonlyObservable<Message>;  // tous les messages reçus, quel que soit leur type
mesh.broadcast(type, body?, options?): Promise<number>;
mesh.handle(type, (request) => réponse | Promise<réponse>): Unsubscribe; // une exception fait échouer
peer.send(type, body?, options?);  peer.request(type, body?, options?); // voir plus haut
user.send(type, body?, options?);

interface Message {
  from: Peer;
  type: string;
  body: unknown;
  route: MessageRoute; // chemin vérifié, nœuds à éviter traversés
}
```

- `handle` remplace `onRequest` + `reply` / `fail` : un handler par type, pas de `if` sur le
  type, pas de requête oubliée sans réponse. Une requête sans handler échoue côté appelant avec
  une erreur explicite, au lieu d'attendre son délai.

### Les canaux : une vue typée sur un seul type

Un canal ne fait rien que l'usage direct ne permette : c'est une commodité quand un type de
message revient partout dans l'application. Il apporte la validation du corps reçu par un
schéma, le type de `body` dans l'éditeur, et le nom écrit une seule fois. Sur le réseau, rien
ne change : `stamps.type` vaut le nom du canal.

```ts
const Chat = z.object({ text: z.string().check(z.maxLength(2_000)) });
const chat = mesh.channel("chat", Chat); // schéma facultatif : le corps reçu est validé et typé

chat.messages.subscribe(({ from, body, route }) => …); // from: Peer ; route: chemin vérifié
await chat.send(peer, { text: "Salut" });               // Peer, User ou nodeId
await chat.broadcast({ text: "À tous" });

// Requête / réponse : la valeur retournée répond, une exception fait échouer
const lookup = mesh.channel("lookup", LookupQuery);
lookup.handle(async ({ body, from }) => findItem(body.id));
const item = await lookup.request(peer, { id: 42 });
```

- Un corps qui ne passe pas le schéma est écarté et signalé dans les diagnostics : l'application
  ne lit jamais de donnée mal formée d'un pair.
- `chat.messages` est `mesh.messages` filtré sur `"chat"`, avec `body` validé et typé.
- Les options d'envoi (`avoid`, `timeout`, `maxHops`) s'appliquent par envoi, ou par canal comme
  valeurs par défaut.

## Diagnostics : hors du chemin principal

Les flux qui servent au diagnostic quittent le premier niveau :

```ts
mesh.diagnostics.errors; // ex-onError
mesh.diagnostics.dropped; // ex-onMessageDropped
mesh.diagnostics.routeViolations; // ex-onRouteViolation
mesh.diagnostics.capacity; // ex-capacity
```

`mesh` n'expose plus que ce dont une application a besoin : `peers`, `users`, `me`, `messages`,
`broadcast`, `handle`, `channel` (facultatif), `close`.

## Niveau 2 : régler

Toutes les options sont facultatives ; chacune remplace une décision du niveau 1.

```ts
await Plexus.connect(lobby, {
  profile: { name: "Kaito" },
  identity: { user: userIdentity, node: nodeIdentity }, // ou { store: "memory" }, ou une phrase de passe
  accept: (candidate) => team.has(candidate.userId),     // ex-acceptPeer
  avoid: ["…"],                                          // nœuds à éviter par défaut
  transport: { iceServers: […] },                        // ou un PeerTransport
  limits: { maxDirect: 8, maxHops: 16, rate: "strict" },  // preset de débit, voir rate-limit.md
  tabs: "gateway",                                       // ou "independent" : un nœud par onglet
  timing: { requestTimeoutMs: 10_000, pendingTtlMs: 30_000 /* … */ }, // rythmes de lobby : voir HttpLobby
});
```

Les délais d'aujourd'hui restent tous réglables : les trois qui concernent le lobby passent dans
ses options, les six autres sont regroupés sous `timing`, hors de la complétion de l'éditeur.

## Dépendances

`@efficimo/observable` passe de dépendance « peer » à dépendance normale : l'API publique n'en
montre que nos interfaces (`subscribe`, `getValue`), l'application n'a pas à l'installer.

## Ce qui change pour les consommateurs

- Constellation : `useNodes` / `useUsers` deviennent `usePeers` / `useUsers` sur les poignées ;
  `NodeCard` reçoit un `Peer` et s'abonne à ses propres observables.
- Démo : `config.ts` (clé d'onglet, stores) disparaît au profit de `connect`.
- Lobbys : `new HttpBeacon({ url })` devient `HttpLobby.create(url)`, `new MemoryBeacon()`
  devient `MemoryLobby.create()` ; un lobby maison implémente `Lobby` au lieu de `BeaconProvider`.
- README : l'exemple de base passe de ~40 lignes à ~6 ; la section actuelle devient « Advanced ».
- `nodes`, `onMessageReceived`, `onRequest` : retirés, ou gardés un temps comme dépréciés.

## Découpage proposé

1. Lobbys : renommage en `Lobby` / `HttpLobby` / `MemoryLobby`, fabriques `create`, rythmes de
   lobby dans ses options, `MultiLobby`.
2. `Plexus.connect` et les décisions par défaut (identités, `join`), `close`. Démo simplifiée.
3. Poignées `Peer` / `Me` / `User` / `MyUser` stables, `setProfile`. Constellation adaptée.
4. Communications directes (`messages`, `broadcast`, `handle`), puis canaux typés avec
   validation par schéma.
5. `diagnostics`, options regroupées, `@efficimo/observable` en dépendance, README réécrit.
6. Appareils : `inviteDevice` / `connect({ invite })`, `exportBackup` / `connect({ restore })`,
   `setProfile` relayé par un appareil qui détient la clé utilisateur.
7. Gateway par navigateur, en trois PR :
   1. `MeshPort` : la façade et Constellation ne voient plus le nœud que par lui (`mesh.port`) —
      livré ;
   2. élection, gateway et satellites, registre des canaux par onglet, clé de nœud par
      navigateur, `me.role`, `tabs: "independent"` — livré ;
   3. passation, requêtes en vol qui échouent explicitement, démo — livré.

Les étapes 1 à 5 ont été livrées ensemble, la 6 à part ; la 7 est testée avec plusieurs onglets
simulés dans un même processus.

## Écarts avec l'implémentation

- **Erreurs de message par flux** (ajout) : `mesh.messages`, `channel.messages`, `peer.messages` et
  `handle` renvoient un abonnement chaînable, `subscribe(…).catch(…).finally(…)`. `.catch` reçoit
  un `MessageError` discriminé par `kind` (`invalid`, `handler`, `crossed`, `dropped`) sans
  arrêter le flux ; `.finally` est appelé une fois à l'arrêt. `dropped` ne porte qu'un
  `claimedFrom`, jamais un `Peer` : rien n'en est vérifié. Pas de `.then`, pour qu'`await` ne
  prenne pas l'abonnement pour une promesse.
- **`Mesh` est une classe distincte** de `Plexus` (question « Nom » tranchée) : `Plexus.connect`
  retourne un `Mesh`, qui ne voit son nœud que par un `MeshPort` (`mesh.port`) : les membres de
  `Plexus` dont la façade a besoin. `mesh.plexus` donne le `Plexus` lui-même quand il y en a un.
  `new Mesh(plexus, { userIdentity })` donne les poignées à qui construit son nœud à la main. Les
  flux bas niveau (`nodes`, `onMessageReceived`, `onRequest`…) restent sur `Plexus`, non dépréciés.
- **Pas de `Symbol.asyncDispose`** : la cible `ES2022` ne le déclare pas. `close()` seulement.
- **`mesh.me.role`** vaut toujours `"gateway"` hors gateway (`tabs: "independent"`, Node) : l'onglet
  porte alors son propre nœud.
- **Gateway par défaut seulement si `connect` garde la clé de nœud** : avec `identity.node` ou
  `store: "memory"`, chaque appel reste un nœud (tests, applications qui gèrent leurs clés).
  `tabs: MemoryTabs` simule un navigateur dans un processus.
- **Un satellite ne crée jamais de clé utilisateur** : il relit celle que le gateway a rangée.
  Sans elle (`store: "memory"`, clé fournie au seul gateway), il signe son profil par un autre
  appareil de l'utilisateur, pas par le gateway. Une invitation ou une restauration dans un
  satellite est refusée : le navigateur a déjà son nœud et son utilisateur.
- **Invitation créée dans un satellite** : le gateway retient son secret et lui remet sa
  présentation ; les autres requêtes `plexus:*` vont au gateway.
- **Passation** : chaque onglet garde son propre verrou (`<namespace>-tab-<id>`) ; un satellite
  attend celui de l'onglet gateway, et l'obtenir lui dit que cet onglet a disparu, fermé ou
  planté. Il tente alors le verrou du gateway : le premier à l'obtenir rouvre le nœud, les
  autres repassent par lui. Une opération lancée pendant la reprise l'attend au lieu d'échouer.
  Un onglet sans la clé utilisateur refuse de reprendre (il en créerait une autre) et le signale
  dans `diagnostics.errors`.
- **Pas de passation préventive sur `visibilitychange`** : un onglet caché garde son nœud, ses
  liens WebRTC et ses verrous ; le navigateur ne libère le verrou qu'à la fermeture ou au gel de
  l'onglet, et la passation suit alors d'elle-même.
- **`exportBackup` et `connect({ restore })`** sont arrivés à l'étape 2, avant le reste de
  l'étape 6 : la démo en avait besoin pour garder sa sauvegarde.
- **Invitation : un jeton, pas un lien.** `inviteDevice` retourne `{ token, expiresAt }` ;
  l'application construit le lien ou le QR code (Plexus ne connaît pas son URL). `connect`
  prend `invite: token` et `onInviteCode` pour afficher le code de confirmation.
- **Délégation d'appareil**, absente de la proposition : sans elle, chaque onglet d'un appareil
  invité aurait demandé sa propre invitation. La clé utilisateur délègue à une clé du navigateur
  invité le droit de demander des certificats de nœud ; elle est gardée comme les autres clés,
  la délégation et les certificats (publics) dans `localStorage` (`identity.storage`).
- **Requêtes réservées** `plexus:*` (`invite`, `certify`, `profile`, `create-invite`), traitées
  par `Mesh` et refusées à `handle`. Une invitation relayée (créée depuis un appareil sans la clé)
  n'accepte pas `confirm` : la confirmation se ferait sur un autre écran que celui qui invite.
- **Un navigateur qui détient déjà une clé utilisateur refuse une invitation**
  (`PlexusStateError`) : il faudrait choisir entre deux utilisateurs. `mesh.storage.user` vaut
  `invited` sur un appareil invité.
- **`user.request` interroge tous ses nœuds joignables, la première réponse gagne** ;
  `user.send` écrit à tous ses nœuds joignables. Les copies d'un même envoi logique se
  dédoublonnent par `dedupId` (option d'envoi signée) : une seule livraison par destinataire, une
  requête copiée reçoit la réponse de la première. `peers` inclut mes autres nœuds, reconnaissables par `peer.user === mesh.me.user`.
- **Requête sans handler** : rejet immédiat chez l'appelant, `PlexusRemoteError` de charge
  `{ error: "NO_HANDLER", type }`. Un seul handler par type (`handle` lève sinon).
- **`mesh.storage`** indique où sont les clés (`indexeddb`, `encrypted`, `memory`, ou `provided`
  quand l'application les fournit) : la démo l'affiche.
- **Constellation** prend un `Mesh` : `usePeers`, `useUsers`, `useCapacity` ; `useNodes` disparaît.
  Le relais (`via`) d'un nœud joint indirectement est lu sur `mesh.port.nodes`.

## Limite de débit par pair

Conception dans [rate-limit.md](./rate-limit.md) : seaux à jetons par voisin direct (avant toute
vérification de signature) et par utilisateur émetteur (`userId`, après), appliqués aux relais
comme à l'arrivée ; seau commun aux utilisateurs étrangers contre l'attaque Sybil ; limites
annoncées dans l'annonce de route signée, pour que l'émetteur honnête règle son débit avant tout
refus. Active par défaut avec le preset `balanced` (`strict`, `trusted`, `realtime` au choix ;
`rate: false` pour la couper). Surcharges, de la plus précise à la plus large : par type, par pair
(`rate.for`, un utilisateur ou un voisin direct), puis la base globale. Une surcharge par pair
n'est jamais annoncée publiquement : le pair l'apprend par son lien ou par `plexus:limits`.

## Questions ouvertes

- **Appareil perdu** : sans révocation (limite déjà notée dans le modèle de menaces), un appareil
  volé reste certifié. Faut-il des certificats à durée limitée, renouvelés automatiquement par un
  appareil qui détient la clé utilisateur ?
- **Clé utilisateur exportable par défaut** : nécessaire à la sauvegarde, mais un script de
  l'origine peut alors en lire une copie. Alternative : non exportable, et l'invitation comme seul
  moyen d'ajouter un appareil (perdre tous ses appareils = perdre l'utilisateur).
- **Historique** : un canal garde-t-il les N derniers messages (utile à une UI de chat), ou est-ce
  à l'application ?
