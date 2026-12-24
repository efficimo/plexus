# Accusés de réception

> Conception, rien n'est implémenté. Voir aussi le [modèle de menace](./threat-model.md) (trou
> noir, réputation), la [messagerie](./messaging-api.md) et la [limite de débit](./rate-limit.md).

## Le problème

`send` se résout quand le message a **quitté ce nœud** : écrit sur le lien vers le destinataire,
ou remis au premier relais. Ensuite, l'émetteur ne sait rien :

- un relais peut jeter le message (trou noir), ou en jeter une partie (trou gris) ;
- un lien peut tomber pendant le trajet, un onglet relais se mettre en veille ;
- le destinataire peut l'avoir refusé (limite de débit, signature, doublon).

Les attestations de passage et les listes `avoid` disent **par où** un message est passé quand il
arrive. Rien ne dit qu'il n'est pas arrivé. Seule `request` le sait, parce qu'une réponse prouve la
livraison ; mais une requête suppose un handler et un aller-retour applicatif.

L'application a besoin d'une preuve légère (« distribué » sous un message de chat), et le maillage
en a besoin pour juger ses relais : c'est la première défense prévue contre le trou noir.

## Le principe

Un message peut demander un **accusé de réception** (ACK). Le nœud destinataire le renvoie dès
qu'il a vérifié et accepté le message. L'ACK est un message Plexus ordinaire, **signé par la clé du
destinataire** et lié au `msgId` : aucun relais ne peut le forger, ni le rattacher à un autre
message.

Côté API, deux moments, deux promesses :

1. `send` se résout comme aujourd'hui, quand le message a quitté le nœud ;
2. ce qu'elle rend porte une seconde promesse, `delivered`, qui se résout à l'arrivée de l'ACK, ou
   à l'expiration du délai.

## 1. L'API

```ts
const sent = await chat.send(bob, { text }, { ack: true });
sent.msgId; // l'identifiant signé du message
sent.via; // "direct" | "relayed"

const receipt = await sent.delivered;
switch (receipt.status) {
  case "acked": // receipt.by : le nœud qui a accusé réception ; receipt.at
  case "refused": // le destinataire l'a refusé : receipt.reason ("rateLimited"), receipt.retryAfter
  case "timeout": // pas d'ACK dans le délai : perdu en route, ou destinataire injoignable
  case "closed": // ce nœud est parti avant la fin de l'attente
}
```

### Une promesse ne se résout pas en promesse

Résoudre une promesse avec une autre l'aplatit : `await` attendrait l'ACK, et le moment du départ
serait perdu. `send` rend donc un **objet**, `Sent`, qui contient `delivered`.

```ts
interface Sent {
  readonly msgId: string;
  /** Le message est parti sur le lien du destinataire, ou vers un relais. */
  readonly via: "direct" | "relayed";
}

interface Acknowledged extends Sent {
  readonly delivered: Promise<Receipt>;
}

type Receipt =
  | { status: "acked"; by: string; at: number; latency: number }
  | { status: "refused"; by: string; reason: "rateLimited"; retryAfter: number }
  | { status: "timeout" }
  | { status: "closed" };
```

### Ce qui ne change pas

- **Les échecs au départ rejettent `send`**, comme aujourd'hui : validation du corps
  (`PlexusValidationError`), aucune route au bout de `pendingTtlMs` (`PlexusNoRouteError`), nœud
  arrêté. `delivered` n'existe que pour un message parti.
- **`send` rend aujourd'hui `Promise<void>`** : rendre un objet ne casse pas le code qui ignore la
  valeur.

### `delivered` ne rejette jamais

Elle se résout toujours, avec un statut. Une application qui ne lit pas `delivered` ne doit pas
recevoir une « unhandled rejection » à chaque message perdu ; et un statut se lit directement dans
une interface (« Distribué », « Non distribué, réessayer »).

### L'ACK se demande à l'envoi

`{ ack: true }` est une option d'envoi. Les surcharges de `send` ne font apparaître `delivered`
dans le type rendu qu'avec elle :

```ts
send(to: Recipient, body: M, options?: SendOptions): Promise<Sent>;
send(to: Recipient, body: M, options: SendOptions & { ack: true }): Promise<Acknowledged>;
```

On ne peut pas la demander après coup : la demande voyage dans l'en-tête signé du message. Un ACK
systématique doublerait le nombre de messages adressés, pour des applications qui n'en ont pas
toujours l'usage.

Un canal peut la mettre dans ses options par défaut : `mesh.channel(Chat, { ack: true })`.

### Le délai

`ackTimeout` dans les options d'envoi, `timing.ackTimeoutMs` (10 s) dans `connect`. Il court à
partir du départ du message : l'attente d'une route (`pendingTtlMs`) n'en fait pas partie, elle se
termine déjà par un rejet de `send`.

### Où l'option existe

| Méthode                  | ACK                                                                 |
| ------------------------ | ------------------------------------------------------------------- |
| `peer.send`, `mesh.send` | oui                                                                 |
| `user.send`              | oui : un message par nœud de l'utilisateur, voir plus bas           |
| `channel.send`           | oui, typé comme `send`                                              |
| `broadcast`              | non : des ACK de tout le maillage reviendraient vers un seul nœud   |
| `request`                | non : la réponse, ou son absence dans `timeout`, en tient déjà lieu |
| réponse d'un handler     | non : celui qui a posé la question attend la réponse, pas un accusé |

### Un utilisateur, plusieurs nœuds

`user.send` envoie aujourd'hui une copie à chacun des nœuds connus de l'utilisateur. Avec `ack`, il
rend :

```ts
interface AcknowledgedToUser {
  /** Une entrée par nœud de l'utilisateur. */
  readonly sent: Sent[];
  /** Le premier ACK reçu ; sinon le statut le plus parlant (refused, puis timeout, puis closed). */
  readonly delivered: Promise<Receipt>;
}
```

« Distribué » veut dire « au moins un de ses appareils l'a ». Une variante « tous ses nœuds »
pourra venir si une application en a besoin ; chaque nœud a déjà son propre `msgId`.

## 2. Le format

### La demande

Un champ de plus dans les `stamps` : `ack: true`. Il fait partie de l'en-tête signé
(`headerFields`), ajouté **seulement s'il est présent**, comme `dedupId` : un message sans ACK
garde sa forme d'avant.

Les relais voient la demande. Ils n'en font rien aujourd'hui ; ils pourront s'en servir pour leur
propre réputation (voir la section 5).

### L'ACK

Un message interne, comme `plexus:signal` et `plexus:limits` :

```ts
stamps = { from: destinataire, to: émetteur, type: "plexus:ack", replyTo: msgId };
body = null; // ou { refused: "rateLimited", retryAfter } pour un refus
```

- **Signé par le destinataire**, comme tout message : `stamps.from` doit être l'empreinte de la clé
  qui signe, et `replyTo` (le `msgId`) est couvert par la signature. Un relais ne peut ni fabriquer
  un ACK, ni déplacer un vrai ACK sur un autre message.
- **Chiffré** pour l'émetteur, comme tout message adressé : un refus et sa raison ne regardent que
  lui. Un ACK positif n'a pas de corps.
- **Adressé au nœud qui a signé le message**, jamais ailleurs : un tiers ne peut pas se servir d'un
  nœud pour inonder quelqu'un d'ACK (pas de réflexion). Le volume d'ACK émis est borné par le volume
  de messages admis.
- **Accepté une seule fois**, et seulement pour un `msgId` qu'on attend vraiment, envoyé à ce
  `stamps.from`. Le reste est ignoré, comme une réponse inattendue aujourd'hui.

### Quand le destinataire l'envoie

Le message a passé toutes les vérifications : signature, attestations de passage, déchiffrement,
limite de débit. Puis :

| Cas                                     | ACK                                                        |
| --------------------------------------- | ---------------------------------------------------------- |
| livré à l'application                   | positif                                                    |
| doublon (`dedupId` déjà livré)          | positif : le contenu est bien arrivé                       |
| refusé par la limite de débit           | `refused`, avec `retryAfter`, sous `mayRefuse`, sinon rien |
| signature, déchiffrement, chaîne fausse | rien : on ne sait pas qui l'a vraiment envoyé              |

L'ACK atteste qu'un **nœud** a reçu le message, pas que l'application l'a traité. Entre onglets,
c'est le nœud du navigateur (le gateway) qui accuse réception, avant de remettre le message à
l'onglet abonné. Une application qui veut la preuve d'un traitement utilise `request`.

### La route de retour

L'ACK part comme une réponse de `request` : vers `stamps.from` par la **meilleure route connue au
moment de répondre**, avec la liste `avoid` du message. On n'impose pas le chemin inverse :

- les routes sont choisies saut par saut, le chemin inverse n'est pas forcément praticable ;
- l'émetteur n'en a pas besoin pour juger ses relais : il attribue le succès ou l'échec au premier
  saut qu'il a lui-même choisi (voir la section 5).

## 3. La limite de débit

- **À l'arrivée chez l'émetteur**, un ACK attendu passe hors limite par origine, comme la réponse
  à une de ses requêtes : son débit est celui des messages qu'il a lui-même envoyés.
- **Chez les relais**, un ACK est un message relayé comme un autre, compté dans la limite par lien
  et par origine.
- **Chez le destinataire**, les ACK ne passent pas par la file d'envoi par type (`SendPacer`) : ce
  sont des messages internes, en nombre borné par ce qu'il a lui-même admis.

## 4. Entre onglets

Le nœud vit dans le gateway ; l'onglet qui envoie n'a qu'un port.

- `send` passe par le port comme aujourd'hui ; sa réponse porte `msgId` et `via`.
- Les attentes d'ACK, et leurs minuteries, vivent dans le **gateway**.
- Le gateway prévient l'onglet émetteur par un événement `receipt` indexé par `msgId`. L'onglet
  résout `delivered`.
- L'onglet émetteur se ferme : le gateway oublie ses attentes. Le gateway lui-même se ferme : les
  onglets résolvent leurs `delivered` en `closed`, comme les requêtes en cours.

## 5. La réputation, plus tard

Les ACK sont la matière première de la réputation des voisins, prévue au modèle de menace. Elle
fera l'objet de sa propre conception ; ce qu'il faut garder en tête dès maintenant :

- **Chaque nœud ne note que ce qu'il observe.** L'émetteur sait par quel voisin direct il a fait
  partir chaque message adressé ; il compte, par voisin, les ACK reçus et les délais dépassés.
- **Seuls les messages relayés comptent.** Un ACK d'un voisin direct qui est aussi le destinataire
  ne dit rien de ses qualités de relais.
- **Les refus ne comptent pas contre le relais** : le message est arrivé.
- **Les relais pourront noter leurs propres voisins** de la même façon, pour les messages qu'ils
  relaient avec `ack: true`, puisque la demande est lisible dans l'en-tête et l'ACK repasse souvent
  par eux.
- **Une application peut ne jamais demander d'ACK** : la réputation devra alors se contenter des
  requêtes, ou d'ACK que le nœud demande lui-même pour une fraction de ses messages.

Questions ouvertes pour cette étape : fenêtre d'observation, seuil, passage de « ne plus utiliser
comme relais » à « déconnecter », et partage pondéré des notes.

## Sécurité

| Attaque                                    | Parade                                                                     |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| Un relais fabrique un ACK                  | signé par la clé dont le destinataire est l'empreinte                      |
| Un relais rejoue un ACK sur un autre envoi | le `msgId` est couvert par la signature ; un ACK n'est accepté qu'une fois |
| Un relais jette les ACK                    | l'émetteur voit un `timeout` : même effet qu'un message perdu, même note   |
| Faire envoyer des ACK vers une victime     | l'ACK ne part que vers le signataire du message                            |
| Inonder un nœud de demandes d'ACK          | un ACK par message admis, après la limite de débit                         |
| Déduire l'activité du destinataire         | les relais voient passer l'ACK et son délai : comme pour une réponse       |

Le dernier point est une fuite connue, la même que pour `request` : un relais apprend qu'un message
a été reçu, et quand. Le contenu, lui, reste chiffré.

## Compatibilité

Pré-1.0, comme `dedupId` : un nœud qui ne connaît pas `ack` calcule la signature sans ce champ et
rejette le message. Les nœuds d'un même maillage doivent avoir la même version. Un message sans
`ack` garde exactement sa forme actuelle.

## Décisions proposées

1. **Deux promesses** : `send` au départ, `delivered` dans l'objet rendu.
2. **`delivered` ne rejette jamais** et rend un statut : `acked`, `refused`, `timeout`, `closed`.
3. **ACK à la demande** (`{ ack: true }`), jamais pour `broadcast` ni `request`.
4. **Utilisateur à plusieurs nœuds** : le premier ACK suffit.
5. **L'ACK atteste la réception par le nœud**, pas le traitement par l'application.
6. **Route de retour libre**, comme une réponse ; la réputation note le premier saut.
7. **Refus explicite** sous `mayRefuse` pour la limite de débit ; rien pour un message invalide.

## Ce que cela ne fait pas

- **Pas de renvoi automatique.** Sur `timeout`, l'application décide : réessayer (avec le même
  `dedupId` pour éviter un doublon), prévenir l'utilisateur, abandonner.
- **Pas de garantie d'ordre** entre messages.
- **Pas de preuve de lecture** : l'ACK dit qu'un appareil a reçu, pas qu'une personne a lu.
- **Pas de réputation** dans cette étape.

## Découpage proposé

1. **Le format et `Plexus`** : `ack` dans les `stamps`, le message `plexus:ack`, l'émission chez le
   destinataire, les attentes et leurs statuts chez l'émetteur, la limite de débit. Tests : ACK
   reçu en direct et par relais, relais qui jette (timeout), ACK forgé ou rejoué rejeté, refus pour
   limite de débit, doublon accusé.
2. **L'API** : `Sent` et `delivered` sur `mesh`, `peer`, `user` et les canaux, surcharges de type,
   port et gateway. Le chat de la démo affiche « Distribué » et propose de réessayer.
3. **La réputation des voisins** : sa propre conception, puis son implémentation.
