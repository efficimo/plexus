# Limite de débit par pair

> Conception, pas encore implémentée. Voir le [modèle de menace](./threat-model.md) (Sybil, DoS)
> et la [proposition d'API](./api-proposal.md) (« Niveau 2 : régler »).

## Le problème

Aujourd'hui, rien ne borne ce qu'un nœud envoie. Un nœud qui rejoint le maillage peut envoyer en
boucle, directement ou par relais : il sature les liens de ses voisins, le CPU de qui vérifie ses
signatures, et, par `broadcast`, tout le maillage. `maxHops` et la déduplication bornent la
propagation d'**un** message, pas leur nombre.

## Le principe

- **Par pair, pas global.** Un compteur global laisserait un seul spammeur épuiser le budget de
  tous. Chaque compteur porte sur un voisin direct, ou sur un utilisateur émetteur.
- **Annoncé avant d'être imposé.** Chaque nœud publie le débit qu'il accepte ; un émetteur honnête
  règle son propre débit dessus et n'atteint jamais le refus. Le refus est pour qui l'ignore.
- **Coupé au plus près de la source.** Chaque relais applique les limites, pas seulement la
  destination : un flood s'arrête au premier saut.
- **Actif par défaut**, avec des valeurs larges pour un usage normal ; réglable, et désactivable
  (`rate: false`).

## Deux niveaux, deux moments de contrôle

| Niveau          | Compteur                                                                        | Contrôlé                                                                        | Protège contre                                                                |
| --------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **Par lien**    | le voisin direct, tout trafic confondu (relayé compris), en trames et en octets | à la réception de la trame, **avant** de la décoder et de vérifier sa signature | un voisin qui noie le nœud ; le coût CPU des vérifications de signature       |
| **Par origine** | l'**utilisateur** émetteur (`userId` du certificat de son nœud)                 | après la vérification de la signature et des attestations des relais            | un émetteur qui passe par plusieurs relais pour contourner la limite par lien |

Le contrôle par lien a lieu dans `receive`, avant `JSON.parse` : un message faux coûte alors
presque rien à écarter. Le contrôle par origine ne peut venir qu'après `verifyEnvelope` /
`verifyHops`, puisqu'avant, `stamps.from` n'est qu'une prétention.

**Par `userId`, pas par `nodeId`** : un utilisateur ne multiplie pas son budget en ouvrant des
onglets ou des appareils. Tous ses nœuds partagent son compteur.

### Seau à jetons

Chaque compteur est un seau à jetons : `messages` jetons par seconde, `burst` au plus. Un message
consomme un jeton (et ses octets dans le seau d'octets du lien). Les seaux inactifs sont oubliés
après une minute, et leur nombre est plafonné : multiplier les identités ne fait pas grossir la
mémoire sans limite.

### Les étrangers : la parade Sybil

Créer une identité ne coûte rien : un compteur par utilisateur, seul, se contourne en en créant
mille. Un utilisateur est **étranger** sauf si :

- l'application le déclare connu (`rate.trusted(userId)`, par exemple les membres d'une équipe) ;
- ou l'un de ses nœuds est un pair direct de ce nœud depuis au moins `strangerMs` (5 min). Les
  pairs directs sont peu nombreux (`maxDirect`) et chacun reste borné par sa limite par lien :
  l'attaquant n'y gagne presque rien.

Un étranger a son propre seau **et** puise dans un seau `strangers` commun à tous les étrangers :
mille fausses identités se partagent un seul petit budget, sans toucher à celui des utilisateurs
connus.

### Relais

- Un relais compte le trafic qu'il fait passer pour chaque origine, plafonné à
  `relayFactor × perOrigin` (4 par défaut) : une origine ne monopolise pas un relais, sans que le
  relais ait à connaître les limites de chaque destination.
- Les `broadcast` sont comptés à `perOrigin.broadcasts` **à chaque saut** : c'est là que
  l'amplification est la plus forte, et la limite est la même partout.
- Un relais n'est pas puni pour le trafic d'une origine qu'il transmet : ce trafic compte déjà
  dans sa limite par lien chez le voisin suivant.

## Limite par type, en surcharge

La configuration globale vaut pour tous les types. Un type peut la surcharger, dans la
configuration (`rate.types`) ou là où il est traité ; la valeur la plus précise l'emporte :
option de `handle` / `channel` > `rate.types` > `perOrigin`.

Le seau d'un type surchargé **remplace** le seau `perOrigin` pour ce type : un type coûteux
(`search`) peut être plus strict, un type de flux (`cursor`) plus large. La limite par lien et le
seau des étrangers s'appliquent toujours : surcharger des types n'ouvre pas un budget illimité.

## Annonce

- **Limites par origine et par type** : dans l'annonce de route que chaque nœud signe déjà pour
  lui-même (`RouteAdvert`), donc infalsifiable par un relais et connue de tout le maillage. Au plus
  32 types annoncés. Ce que cela révèle : les types qu'un nœud traite avec une limite propre. Un
  type peut ne pas être annoncé (`announce: false`) ; l'émetteur l'apprend alors au premier
  `RATE_LIMITED`.
- **Limite par lien et limite des `broadcast`** : dans une trame de contrôle `limits` échangée à
  l'ouverture du lien direct.

## Côté émetteur : une file, pas un refus

`send`, `broadcast` et `request` attendent leur jeton au lieu de partir aussitôt. L'émetteur règle
son débit sur :

- la limite par lien de son prochain saut ;
- la limite par origine annoncée par la destination (par type si elle en annonce une) ;
- la limite des `broadcast` de ses voisins.

La file est bornée (`queue.maxPending`, `queue.maxWaitMs`). Au-delà, l'envoi échoue **localement**
avec `PlexusRateLimitError` : l'application honnête voit la limite avant le réseau.

## Dépassement

- **Requête** : elle échoue aussitôt chez l'appelant, `{ error: "RATE_LIMITED", retryAfter }`.
  Au-delà de deux fois la limite, plus de réponse du tout : répondre à un flood l'amplifierait.
- **Message** : abandonné avec la raison `rateLimited` (`DropReason`). Destiné à ce nœud, il
  apparaît dans `.catch` (`kind: "dropped"`, `reason: "rateLimited"`) et dans
  `diagnostics.dropped`.
- **Un avis par fenêtre, pas par message** : le voisin direct reçoit au plus une trame de contrôle
  `slowDown` par seconde. Aucun avis vers une origine lointaine.
- **Récidive sur un lien** : un voisin qui dépasse sa limite par lien trois fenêtres en une minute
  voit le lien fermé, et son `nodeId` refusé en lien direct pendant `banMs` (10 min). C'est une
  première brique de la réputation locale des voisins.

## API

```ts
await Plexus.connect(lobby, {
  limits: {
    maxDirect: 8,
    maxHops: 16,
    rate: {
      perLink: { messages: 200, burst: 400, bytes: 2_000_000 }, // par voisin direct, par seconde
      perOrigin: { messages: 50, burst: 100, broadcasts: 5, requests: 32 }, // par userId
      strangers: { messages: 200, burst: 400 }, // commun à tous les utilisateurs étrangers
      strangerMs: 300_000,
      trusted: (userId) => team.has(userId), // jamais étrangers
      relayFactor: 4,
      types: { search: { messages: 2, burst: 5 } }, // surcharge par type
      queue: { maxPending: 1_000, maxWaitMs: 5_000 }, // file de l'émetteur
      banMs: 600_000,
    },
    // rate: false : aucune limite (réseau fermé, tests de charge)
  },
});

// Surcharge là où le type est traité : prioritaire sur `rate.types`
mesh.handle("search", search, { rate: { messages: 2, burst: 5 } });
mesh.channel("cursor", Cursor, { rate: { messages: 60, burst: 120 } });
mesh.handle("audit", audit, { rate: { messages: 1, announce: false } });

try {
  await mesh.send(peer, "chat", body);
} catch (error) {
  if (error instanceof PlexusRateLimitError) showSlowDown(error.retryAfter);
}
```

`requests` borne les requêtes **en cours** par utilisateur, pas leur débit : une requête lente
garde sa place jusqu'à sa réponse.

### Valeurs par défaut

| Réglage                | Défaut                        | Pourquoi                                                      |
| ---------------------- | ----------------------------- | ------------------------------------------------------------- |
| `perLink`              | 200 / s, rafale 400, 2 Mo / s | un relais agrège le trafic de plusieurs origines              |
| `perOrigin.messages`   | 50 / s, rafale 100            | large pour une application interactive                        |
| `perOrigin.broadcasts` | 5 / s, rafale 10              | chaque `broadcast` coûte un message à chaque nœud du maillage |
| `perOrigin.requests`   | 32 en cours                   |                                                               |
| `strangers`            | 200 / s, rafale 400, en tout  | borne l'attaque Sybil sans couper les inconnus légitimes      |
| `strangerMs`           | 5 min                         | un pair direct de passage reste un étranger                   |
| `trusted`              | aucun                         | à fournir par l'application qui connaît ses utilisateurs      |
| `relayFactor`          | 4                             |                                                               |
| `queue`                | 1 000 envois ou 5 s d'attente |                                                               |
| `banMs`                | 10 min                        |                                                               |

## Ce que cela ne fait pas

- **Pas de limite au lobby** : la limite de débit par IP à l'inscription relève du serveur de
  lobby, à traiter à part.
- **Pas de partage** : chaque nœud compte seul ; une réputation partagée viendra plus tard, avec la
  prudence décrite dans le modèle de menace.
- **Un relais ne connaît pas les limites de chaque destination** : un émetteur réglé sur la limite
  de sa destination peut encore être freiné par la limite de relais (`relayFactor`). Les valeurs
  par défaut sont choisies pour que cela n'arrive pas en usage normal.

## Découpage proposé

1. Seaux à jetons, limites par lien et par origine (`userId`) à l'arrivée et aux relais, seau des
   étrangers, `rateLimited`, `RATE_LIMITED`, valeurs par défaut actives, `rate: false`.
2. Annonce (`RouteAdvert`, trame `limits`) et file de l'émetteur, `PlexusRateLimitError`.
3. Surcharge par type (`rate.types`, options de `handle` et `channel`), annonce des types.
4. Trame `slowDown`, fermeture du lien et refus temporaire du voisin récidiviste.
