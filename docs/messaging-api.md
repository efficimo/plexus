# API de messagerie : des portées et des contrats

> Livrée (contrats, portée du type, validation, `subscribe` à plat, portées d'un pair et d'un
> utilisateur, handlers par pair). Elle remplace la section
> « Communications » de la
> [proposition d'API](./api-proposal.md#communications--directes-et-des-canaux-typés-en-option).
> Voir aussi la [limite de débit](./rate-limit.md) (option `rate` de `handle`).

## Le problème

Envoyer, diffuser, demander et s'abonner marchent bien, et `subscribe(…).catch(…).finally(…)`
convient. Mais les mêmes opérations prennent des formes différentes selon l'objet :

- `mesh.send(to, type, body)` et `peer.send(type, body)` : le pair est fixé sur la poignée, mais
  le message reçu porte quand même `from`, alors qu'il vient forcément de ce pair ;
- `mesh.channel(name, schema)` fixe le type, mais il faut encore donner le pair à chaque envoi
  (`chat.send(peer, body)`) ; on ne peut pas ouvrir un canal **avec un pair** ;
- le schéma d'un canal valide le corps reçu, mais une requête et sa réponse ne sont pas typées :
  `request<R>` fait confiance à l'appelant, et rien ne vérifie la réponse qui arrive ;
- `user` sait envoyer et demander, mais pas s'abonner ;
- on s'abonne par `x.messages.subscribe(…)` ici, et il n'y a pas d'équivalent là.

## Le principe : deux axes, quatre portées

Un échange a deux paramètres : **à qui** (un nœud, un utilisateur, ou tout le maillage) et **de
quoi** (le type). Chaque portée en fixe zéro, un ou deux. Un paramètre fixé disparaît **des
appels et des messages reçus**.

| Portée            | Fixe                | `send` / `request` | `broadcast`    | `subscribe` reçoit     | `handle` reçoit        |
| ----------------- | ------------------- | ------------------ | -------------- | ---------------------- | ---------------------- |
| `mesh`            | rien                | `(to, type, body)` | `(type, body)` | `{ from, type, body }` | `{ from, type, body }` |
| `peer`            | le nœud             | `(type, body)`     | —              | `{ type, body }`       | `{ type, body }`       |
| `user`            | l'utilisateur       | `(type, body)`     | —              | `{ from, type, body }` | `{ from, type, body }` |
| `mesh.channel(C)` | le type             | `(to, body)`       | `(body)`       | `{ from, body }`       | `{ from, body }`       |
| `peer.channel(C)` | nœud et type        | `(body)`           | —              | `{ body }`             | `{ body }`             |
| `user.channel(C)` | utilisateur et type | `(body)`           | —              | `{ from, body }`       | `{ from, body }`       |

Tous les messages reçus gardent `route` (le chemin vérifié). Pour `user`, `from` reste présent :
l'utilisateur est fixé, mais pas lequel de ses nœuds parle (voir plus bas).

Sur le réseau, rien ne change : une portée n'est qu'un filtre et des valeurs pré-remplies. Un
canal envoie toujours `stamps.type = C.name`, et le pair d'en face peut lui répondre avec n'importe
quelle portée.

## Le contrat d'un canal

Un canal se déclare une fois, à part, et se partage entre les deux côtés de l'échange : c'est un
contrat, pas une connexion.

```ts
import { defineChannel } from "@efficimo/plexus";
import * as z from "zod/mini";

export const Search = defineChannel("search", {
  message: z.object({ text: z.string().check(z.maxLength(2_000)) }), // send, broadcast, subscribe
  request: z.object({ q: z.string() }), // corps d'une requête
  response: z.array(z.string()), // sa réponse
});

// Sans validation à l'exécution, le typage seul :
export const Cursor = defineChannel<{ x: number; y: number }>("cursor");
export const Lookup = defineChannel<never, { id: number }, Item>("lookup");
```

- Les trois schémas sont facultatifs et suivent [Standard Schema](https://standardschema.dev)
  (zod, valibot, arktype…). Un schéma absent laisse passer le corps tel quel, typé par le
  générique.
- `defineChannel<Message, Request, Response>(name)` : `never` ferme une forme. Un canal sans
  `message` n'a ni `send`, ni `broadcast`, ni `subscribe` ; sans `request`, ni `request`, ni
  `handle`. Le compilateur le refuse, au lieu d'un échec à l'exécution.
- Le nom est un type comme les autres : les règles de `"plexus:"` (réservé) et de `rate.types`
  s'appliquent.

### Ce qui est validé, et où

| Forme      | Chez l'émetteur                                                              | Chez le destinataire                                                                   |
| ---------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `message`  | typage seul                                                                  | validé avant `subscribe` ; refusé → `.catch` (`invalid`)                               |
| `request`  | typage seul                                                                  | validé avant `handle` ; refusé → la requête échoue (`INVALID`) et `.catch` (`invalid`) |
| `response` | validée à l'arrivée ; refusée → `request` rejette en `PlexusValidationError` | validée en sortie du handler ; refusée → la requête échoue et `.catch` (`handler`)     |

- **Le destinataire valide toujours ce qui arrive** : c'est la défense contre un pair malveillant
  ou d'une autre version. Valider à l'envoi coûterait à chaque message sans rien protéger ; le
  typage suffit pour son propre code.
- **La réponse est validée des deux côtés** : chez celui qui répond, pour attraper son propre bug
  avant qu'il parte ; chez l'appelant, parce que la réponse vient d'un pair à qui il ne doit pas
  faire confiance.

## Les portées en détail

```ts
// Rien de fixé
await mesh.send(bob, "chat", { text: "salut" });           // bob : Peer, User ou nodeId
await mesh.broadcast("presence", { at: Date.now() });
const pong = await mesh.request(bob, "ping", null);
mesh.subscribe(({ from, type, body, route }) => …).catch(…).finally(…);
mesh.handle("ping", ({ from, body }) => "pong");

// Le pair fixé
await bob.send("chat", { text: "salut" });
bob.subscribe(({ type, body }) => …);                       // seulement ce que bob m'envoie
bob.handle("ping", ({ body }) => "pong pour bob");          // seulement les requêtes de bob

// Le type fixé
const search = mesh.channel(Search);
await search.send(bob, { text: "salut" });
await search.broadcast({ text: "à tous" });
const hits = await search.request(bob, { q: "plexus" });   // string[], validée
search.subscribe(({ from, body }) => …);                    // body : { text: string }
search.handle(({ from, body }) => index.find(body.q));     // doit rendre string[]

// Les deux fixés
const withBob = bob.channel(Search);
await withBob.send({ text: "salut" });
const mine = await withBob.request({ q: "plexus" });
withBob.subscribe(({ body }) => …);
withBob.handle(({ body }) => index.find(body.q, { for: bob }));
```

### `subscribe` à plat

Chaque portée a son `subscribe`, à la place de `x.messages.subscribe`. Il ne reçoit que les
**messages** (`send`, `broadcast`) ; les requêtes vont à `handle`. Les formes restent celles
d'aujourd'hui : une fonction ou un observateur `{ next, error, complete }`, et
`.catch(…).finally(…)`.

`.finally` est appelé quand l'abonnement s'arrête : `unsubscribe`, `mesh.close`, et pour une
portée liée à un pair, son départ du maillage (comme `peer.messages` aujourd'hui).

### `broadcast` : seulement si le pair n'est pas fixé

Un `broadcast` va à tout le maillage ; il n'a pas de sens sur une portée qui vise un pair. Il
n'existe donc que sur `mesh` et `mesh.channel(C)`. À l'inverse, un `subscribe` lié à un pair
reçoit aussi les `broadcast` de ce pair : ils viennent de lui.

### Un utilisateur : tous ses nœuds

`user.send` écrit à chacun de ses nœuds joignables ; `user.request` prend la première réponse
(comme aujourd'hui). `user.subscribe` reçoit ce qu'envoie n'importe lequel de ses nœuds ; `from`
dit lequel. `user.channel(C)` suit les mêmes règles. Les nœuds qui le rejoignent ensuite sont
couverts sans se réabonner.

### `handle` : un handler par pair, prioritaire

Aujourd'hui, un type a un seul handler. Les portées liées à un pair en ajoutent : pour une
requête de type `t` venue du nœud `n` de l'utilisateur `u`, le premier qui existe répond :

1. le handler de `t` pour le nœud `n` (`peer.handle`, `peer.channel(C).handle`) ;
2. le handler de `t` pour l'utilisateur `u` (`user.handle`, `user.channel(C).handle`) ;
3. le handler de `t` pour tous (`mesh.handle`, `mesh.channel(C).handle`) ;
4. sinon, la requête échoue (`NO_HANDLER`), comme aujourd'hui.

- Un seul handler par type **et par portée** : un second `bob.handle("ping", …)` lève, comme un
  second `mesh.handle("ping", …)` aujourd'hui.
- `exclusive` et `rate` restent des options du type, donc de `mesh.handle` et
  `mesh.channel(C).handle`. Un handler par pair ne change pas la limite : c'est le rôle de
  `rate.for`.
- **Entre onglets**, le registre des handlers porte la portée : une requête va au plus ancien
  onglet qui a le handler le plus précis. Un onglet peut répondre à Bob pendant qu'un autre
  répond à tous.

### Options par défaut d'une portée

Les options d'envoi (`avoid`, `dedupId`, `timeout`) restent par appel. Une portée peut en fixer
les valeurs par défaut : `mesh.channel(Search, { timeout: 2_000 })`, `bob.channel(Cursor, { avoid })`.

## Types

```ts
interface Received<T> {
  body: T;
  route: MessageRoute;
}

type MeshMessage = Received<unknown> & { from: Peer; type: string };
type PeerMessage = Received<unknown> & { type: string };
type UserMessage = Received<unknown> & { from: Peer; type: string };
type ChannelMessage<T> = Received<T> & { from: Peer };
type PeerChannelMessage<T> = Received<T>;
type UserChannelMessage<T> = Received<T> & { from: Peer };

interface ChannelContract<M, Q, R> {
  readonly name: string;
  readonly schemas: {
    message?: StandardSchema<M>;
    request?: StandardSchema<Q>;
    response?: StandardSchema<R>;
  };
}
```

Les types d'erreur de `.catch` (`invalid`, `handler`, `crossed`, `dropped`) ne changent pas ; ils
portent le message de leur portée.

## Ce qui change pour les consommateurs

Avant la 1.0, sans couche de compatibilité :

| Avant                              | Après                                                         |
| ---------------------------------- | ------------------------------------------------------------- |
| `mesh.messages.subscribe(f)`       | `mesh.subscribe(f)`                                           |
| `peer.messages.subscribe(f)`       | `peer.subscribe(f)`, sans `from`                              |
| `mesh.channel("chat", Schema)`     | `mesh.channel(defineChannel("chat", { message: Schema }))`    |
| `chat.messages.subscribe(f)`       | `chat.subscribe(f)`                                           |
| `lookup.request<Item>(peer, body)` | `lookup.request(peer, body)`, typée et validée par le contrat |

Dans ce dépôt : la démo (`mesh.broadcast`, inchangé) et Constellation (`MessageLog` :
`mesh.messages` → `mesh.subscribe`), le README et la proposition d'API.

## Ce que cela ne fait pas

- **Pas de canal « ouvert »** : un canal n'a ni poignée de connexion, ni état, ni fermeture
  négociée. Deux nœuds qui partagent un contrat s'échangent des messages de ce type, rien de plus.
- **Pas de versionnement des contrats** : un pair d'une autre version voit ses messages refusés
  par le schéma (`invalid`). Mettre la version dans le nom (`"search/2"`) suffit pour l'instant.
- **Pas de flux de réponses** : une requête a une réponse. Un échange suivi passe par des
  messages.

## Découpage proposé

1. **Contrats et portée du type** : `defineChannel`, `mesh.channel(C)`, validation de la requête
   et de la réponse, `subscribe` à plat partout (`messages` retiré), migration de Constellation,
   du README et des tests.
2. **Portées d'un pair** : `peer.channel(C)`, `user.subscribe`, `user.channel(C)`, messages reçus
   sans `from` là où le pair est fixé.
3. **Handlers par pair** : `peer.handle`, `user.handle` et leurs canaux, ordre de priorité,
   portée dans le registre des handlers entre onglets.

## Questions ouvertes

- **Accepter un contrat à la place d'un nom aux portées non typées** (`mesh.send(bob, Search,
  body)`) : peu coûteux, mais deux façons d'écrire la même chose. Écarté pour l'instant.
- **`peer.handle` pour un nœud qui change de `nodeId`** (nouvel appareil, clé régénérée) : le
  handler par utilisateur couvre ce cas ; le handler par nœud reste lié à ce nœud, même s'il
  quitte le maillage et revient (`.finally` : `unsubscribe` ou `mesh.close`).
