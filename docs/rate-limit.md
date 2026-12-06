# Limite de débit par pair

> Conception, entièrement implémentée (les quatre étapes du [découpage](#découpage-proposé)) ;
> voir
> [État de l'implémentation](#état-de-limplémentation). Voir aussi le
> [modèle de menace](./threat-model.md) (Sybil, DoS) et la
> [proposition d'API](./api-proposal.md) (« Niveau 2 : régler »).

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
- **Actif par défaut**, avec le preset `balanced`, large pour un usage normal. Un autre preset,
  des champs précis, ou une surcharge par pair et par type le règlent ; `rate: false` le coupe.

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

- une surcharge par pair (`rate.for`, voir plus bas) le désigne : l'application le connaît ;
- ou l'un de ses nœuds est un pair direct de ce nœud depuis au moins `strangerMs` (5 min). Les
  pairs directs sont peu nombreux (`maxDirect`) et chacun reste borné par sa limite par lien :
  l'attaquant n'y gagne presque rien ;
- ou il l'a été lors d'une session précédente : cette **confiance acquise** (`trusted` dans
  `plexus.users`) est rangée par le carnet des utilisateurs vus et rendue au nœud au démarrage
  (`Plexus.setKnownUsers`). Un lien plus court que `strangerMs` ne l'accorde pas. Le carnet est
  une donnée locale : qui peut l'écrire peut l'accorder, comme tout le stockage du navigateur.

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
option de `handle` > `rate.types` > `perOrigin`.

Le seau d'un type surchargé **remplace** le seau `perOrigin` pour ce type : un type coûteux
(`search`) peut être plus strict, un type de flux (`cursor`) plus large. La limite par lien et le
seau des étrangers s'appliquent toujours : surcharger des types n'ouvre pas un budget illimité.

## Presets

Un preset est un jeu complet de valeurs, à prendre tel quel ou comme base :

| Preset                  | Pour                                               | Par lien           | Par utilisateur     | `broadcast` | Étrangers                           |
| ----------------------- | -------------------------------------------------- | ------------------ | ------------------- | ----------- | ----------------------------------- |
| **`balanced`** (défaut) | une application ordinaire, réseau mi-ouvert        | 200 / s, 2 Mo/s    | 50 / s              | 5 / s       | 200 / s en tout                     |
| **`strict`**            | un réseau public, où n'importe qui peut entrer     | 100 / s, 1 Mo/s    | 20 / s              | 1 / s       | 50 / s en tout, `strangerMs` 15 min |
| **`trusted`**           | une équipe fermée, `accept` filtre déjà à l'entrée | 1 000 / s, 10 Mo/s | 300 / s             | 20 / s      | 50 / s en tout                      |
| **`realtime`**          | curseurs, jeu, télémétrie à haute fréquence        | 1 000 / s, 5 Mo/s  | 200 / s, rafale 400 | 10 / s      | 200 / s en tout                     |

- **Pas de preset `"off"`** : seul `rate: false` coupe toute limite, pour qu'un nom ne le fasse
  pas par erreur.
- **`trusted` ne desserre pas les étrangers** : il suppose qu'`accept` filtre l'entrée ; un
  étranger qui passe quand même par relais reste bridé.
- **Les presets sont exportés** (`RATE_PRESETS.strict`…) : à lire, à utiliser en test, ou à
  dériver.
- **Fusion** : un champ précisé remplace celui du preset, sous-champ par sous-champ ; préciser
  `perOrigin.broadcasts` ne touche pas aux autres champs de `perOrigin`.

## Surcharge par pair

La base globale (un preset, des champs) vaut pour tous. `rate.for` la remplace pour un pair : il
reçoit `{ userId, nodeId, direct }` et retourne un preset, une configuration (preset et champs,
`types` compris), ou rien pour garder la base. Il est appelé une fois par utilisateur ou voisin
rencontré, puis mis en cache.

- **Ce qu'on vise** : un **utilisateur** pour les limites par origine (elles se comptent par
  `userId`), un **voisin direct** pour la limite par lien (`direct: true`, et son `nodeId`). Un
  nœud lointain n'a pas de compteur à lui : tous les nœuds d'un utilisateur partagent le sien.
- **Un utilisateur surchargé n'est jamais étranger.**
- **Le compteur reste par pair** : surcharger un utilisateur avec `trusted` lui donne un seau
  `trusted`, pas l'accès à un budget commun.

### Ordre de résolution

Pour un pair et un type :

1. si une limite existe pour ce type : `types` de la surcharge du pair > option de `handle` >
   `rate.types` ;
2. sinon : surcharge du pair, puis la base globale. Une surcharge qui nomme un preset part de ce
   preset, pas de la base globale ; des champs seuls remplacent ceux de la base globale.

Le coût d'un type vaut ainsi pour tout le monde, sauf exception explicite pour un pair ; la limite
par lien et le seau des étrangers s'appliquent toujours.

## Annonce

- **Limites par origine et par type** : dans l'annonce de route que chaque nœud signe déjà pour
  lui-même (`RouteAdvert`), donc infalsifiable par un relais et connue de tout le maillage. Au plus
  32 types annoncés. Ce que cela révèle : les types qu'un nœud traite avec une limite propre. Un
  type peut ne pas être annoncé (`announce: false`) ; l'émetteur l'apprend alors au premier
  `RATE_LIMITED`.
- **Limite par lien et limite des `broadcast`** : dans une trame de contrôle `limits` échangée à
  l'ouverture du lien direct.
- **Ce que l'annonce publique ne dit pas : les surcharges par pair.** L'annonce de route est la
  même pour tous ; y mettre les limites d'un pair favorisé dirait à tout le maillage qui l'est.
  Elle ne porte que la base globale. Le pair favorisé les apprend autrement :
  - **voisin direct** : la trame `limits` est propre au lien, elle porte ses limites effectives ;
  - **pair lointain** : il commence aligné sur l'annonce publique ; dès que sa file d'envoi attend,
    il demande `plexus:limits`. La destination répond avec les limites effectives pour
    l'utilisateur vérifié de l'émetteur, chiffrées de bout en bout comme tout message adressé ;
    réponse gardée 5 min. Il démarre prudemment et accélère après un aller-retour, sans que
    personne d'autre n'apprenne la surcharge.

## Côté émetteur : une file, pas un refus

`send`, `broadcast` et `request` attendent leur jeton au lieu de partir aussitôt. L'émetteur règle
son débit sur :

- la limite par lien de son prochain saut ;
- la limite par origine de la destination : celle qu'elle lui a donnée en réponse à
  `plexus:limits`, sinon celle de son annonce publique (par type si elle en annonce une) ;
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
      preset: "strict", // base globale ; défaut : "balanced"
      perOrigin: { broadcasts: 2 }, // remplace ce seul champ du preset
      types: { search: { messages: 2, burst: 5 } }, // surcharge par type
      // Surcharge par pair : un preset, une configuration, ou rien pour garder la base.
      for: ({ userId, nodeId, direct }) => {
        if (team.has(userId)) return "trusted";
        if (userId === STREAM_SERVER) return { preset: "realtime", perOrigin: { messages: 500 } };
        if (direct && relays.has(nodeId)) return { perLink: { messages: 2_000 } };
        return undefined;
      },
      queue: { maxPending: 1_000, maxWaitMs: 5_000 }, // file de l'émetteur
    },
    // rate: "trusted" : un preset tel quel
    // rate: false : aucune limite (tests de charge)
  },
});

// Tous les champs, ici aux valeurs de `balanced` :
// { perLink: { messages: 200, burst: 400, bytes: 2_000_000 },
//   perOrigin: { messages: 50, burst: 100, broadcasts: 5, requests: 32 },
//   strangers: { messages: 200, burst: 400 }, strangerMs: 300_000,
//   relayFactor: 4, banMs: 600_000 }

// Surcharge là où le type est traité : prioritaire sur `rate.types`
mesh.handle("search", search, { rate: { messages: 2, burst: 5 } });
mesh.channel("cursor", Cursor).handle(onCursor, { rate: { messages: 60, burst: 120 } });
mesh.handle("audit", audit, { rate: { messages: 1, announce: false } });

try {
  await mesh.send(peer, "chat", body);
} catch (error) {
  if (error instanceof PlexusRateLimitError) showSlowDown(error.retryAfter);
}
```

`requests` borne les requêtes **en cours** par utilisateur, pas leur débit : une requête lente
garde sa place jusqu'à sa réponse.

### Valeurs communes aux presets

| Réglage       | Valeur                        | Pourquoi                                    |
| ------------- | ----------------------------- | ------------------------------------------- |
| `burst`       | deux fois le débit            | absorbe un pic sans lisser l'usage normal   |
| `requests`    | 32 en cours (128 `trusted`)   |                                             |
| `strangerMs`  | 5 min (15 min `strict`)       | un pair direct de passage reste un étranger |
| `relayFactor` | 4                             |                                             |
| `queue`       | 1 000 envois ou 5 s d'attente |                                             |
| `banMs`       | 10 min (1 h `strict`)         |                                             |

## Ce que cela ne fait pas

- **Pas de limite au lobby** : la limite de débit par IP à l'inscription relève du serveur de
  lobby, à traiter à part.
- **Pas de partage** : chaque nœud compte seul ; une réputation partagée viendra plus tard, avec la
  prudence décrite dans le modèle de menace.
- **Un relais ne connaît pas les limites de chaque destination** : un émetteur réglé sur la limite
  de sa destination peut encore être freiné par la limite de relais (`relayFactor`). Les valeurs
  par défaut sont choisies pour que cela n'arrive pas en usage normal.

## État de l'implémentation

Livré (étape 1) : seaux par lien et par origine, à l'arrivée et aux relais, seau des étrangers,
requêtes en cours, `rateLimited`, `RATE_LIMITED`, presets (`RATE_PRESETS`) et `rate: false`.
Écarts et précisions :

- **La rafale vaut deux fois le débit**, `broadcast` compris (`perOrigin.burst` ne vaut que pour
  les messages adressés).
- **Une trame refusée par la limite par lien n'apparaît pas dans `dropped`** : elle est écartée
  avant d'être décodée, on n'en connaît ni l'émetteur ni le type. Elle est signalée dans
  `diagnostics.errors` (`rate limit <nodeId>`), une fois par seconde et par voisin au plus.
- **Une réponse à l'une de mes requêtes n'est pas comptée à l'arrivée** : son débit est celui de
  mes propres requêtes. Elle l'est aux relais, comme tout trafic.
- **Une requête dont le handler ne répond jamais** rend sa place après une minute.
- **La confiance acquise survit au redémarrage** si le carnet est rangé (`seenStorage`, choisi
  avec le stockage `auto`). Sans carnet rangé, elle dure le temps de la session. Oublier un
  utilisateur (`mesh.forget`) la lui retire.

Livré (étape 2) : limites par origine signées dans le `RouteAdvert` (messages, rafale, broadcasts),
trame de contrôle `limits` à l'ouverture du lien (limite par lien et broadcasts), file de
l'émetteur et `PlexusRateLimitError`. Écarts et précisions :

- **Une file par destination** : une destination lente ne retarde pas les autres ; les `broadcast`
  ont leur propre file, réglée sur les limites de chaque voisin.
- **L'émetteur vise sous la limite annoncée** : 90 % du débit et la moitié de la rafale, car le
  réseau et la boucle d'événements regroupent parfois des envois espacés.
- **Seul le trafic de l'application passe par la file** : `send`, `broadcast` et `request`. Les
  relais, les réponses et les trames de contrôle n'y passent pas ; la marge ci-dessus les absorbe
  en usage normal.
- **Les octets ne sont pas régulés à l'émission** : la taille n'est connue qu'après signature et
  chiffrement. La limite en octets reste appliquée à l'arrivée.
- **Une limite inconnue ne retarde rien** : tant que l'annonce ou la trame `limits` n'est pas
  arrivée, l'envoi part sans attendre.

Livré (étape 3, première partie) : surcharges par type dans la configuration (`rate.types`) et
dans les options de `handle` (`rate`), annonce signée des types dans le `RouteAdvert`, file de
l'émetteur réglée sur la limite du type. Écarts et précisions :

- **Une surcharge par type ne vaut que pour les messages et requêtes adressés** à ce nœud. Un
  `broadcast` garde la limite `perOrigin.broadcasts`, recomptée à chaque saut, et le trafic relayé
  la limite de relais : un relais n'a pas à connaître les types que traitent les autres.
- **Pas d'option `rate` sur `channel`** : un canal n'est qu'une vue sur un type, sans cycle de vie
  propre. Sa limite se règle par `rate.types`, ou par l'option `rate` de `channel.handle`, qui
  passe par `handle`.
- **Entre onglets d'un navigateur**, la limite d'un type est celle de l'onglet qui en reçoit les
  requêtes, le plus ancien qui le traite ; elle passe par le registre des handlers et suit la
  reprise du nœud par un autre onglet.
- **Un débit invalide** (`messages` non positif, `burst` inférieur à 1) lève une `TypeError` dès
  `Plexus.connect` ou `handle`.
- **Un type non annoncé** (`announce: false`) est appliqué à l'arrivée ; l'émetteur, qui ne le
  connaît pas, se règle sur `perOrigin` et apprend la limite au premier refus.

Livré (étape 3, seconde partie) : surcharge par pair (`rate.for`), trame `limits` propre au lien
avec les limites effectives du voisin, question `plexus:limits` d'un émetteur lointain. Écarts et
précisions :

- **Ce qu'une surcharge change** : `perLink`, `perOrigin` et `types`. Les étrangers, `strangerMs`,
  `relayFactor` et la file de l'émetteur restent globaux. Un preset seul vaut tel quel ; un preset
  et des champs, ce preset modifié ; des champs seuls, la base globale modifiée.
- **`rate.for` est synchrone**, appelé à la première rencontre : au premier message d'un
  utilisateur (le `nodeId` est alors celui de son nœud émetteur), et à l'ouverture de chaque lien
  direct (`direct: true`). Le résultat est gardé : par utilisateur (10 000 au plus) et par lien,
  jusqu'à sa fermeture. Quand la liste de l'application change, `mesh.refreshRates(userId?)`
  (`Plexus.refreshRates`, par le gateway entre onglets) oublie ce résultat pour cet utilisateur,
  ou pour tous : `rate.for` est rappelé à la prochaine rencontre, la limite par lien de ses
  voisins directs est réglée sur-le-champ (seau neuf, plein) et ils reçoivent une nouvelle trame
  `limits`. Un nœud lointain garde la réponse à `plexus:limits` jusqu'à son expiration (5 min) :
  s'il envoie trop vite entre-temps, il se fait refuser comme tout émetteur.
- **Un `rate.for` qui lève** ou rend un débit invalide laisse la base globale s'appliquer ; l'erreur
  est signalée dans `diagnostics.errors` (`rate.for <userId>`).
- **Le trafic relayé d'un utilisateur surchargé** a droit à `relayFactor` × sa limite surchargée.
- **La trame `limits` ne porte les limites par origine (`origin`) que si l'utilisateur du voisin
  est surchargé** : sinon, l'annonce publique dit déjà tout.
- **`plexus:limits` est posé quand la file vers une destination lointaine attend**, une fois par
  destination et par 5 min, et seulement si la destination annonce des limites. Sans réponse,
  l'annonce publique s'applique, et la question est reposée après 30 s. La réponse tait les types non annoncés. L'émetteur repart
  d'un seau plein à la nouvelle limite : la marge sous la limite (moitié de la rafale) absorbe
  l'écart.
- **Une limite qui change donne un seau neuf** à l'arrivée aussi : le débit fait partie de la clé
  du seau.

Livré (étape 4) : trame `slowDown`, file de l'émetteur suspendue, fermeture du lien et refus
temporaire du voisin récidiviste (`banMs`). Écarts et précisions :

- **Qui reçoit `slowDown`** : le voisin qui dépasse sa limite par lien, ou qui est lui-même
  l'origine d'un message refusé par la limite par origine. Un message relayé d'une origine
  lointaine est refusé sans avis : son relais n'y peut rien, et le prévenir le pénaliserait pour un
  autre.
- **`slowDown` porte `retryAfter`** (60 s au plus) ; l'émetteur suspend tout ce qui passe par ce
  voisin pendant ce délai, sans dépasser `queue.maxWaitMs` : au-delà, l'envoi échoue localement
  (`PlexusRateLimitError`).
- **Une fenêtre de dépassement est une seconde** où au moins une trame a été écartée par la limite
  par lien. Trois en une minute : le lien est fermé, le `nodeId` refusé pendant `banMs`, pour les
  offres reçues comme pour celles qu'on émettrait ; une trace dans `diagnostics.errors`. La limite
  par origine ne ferme jamais un lien : elle vise un utilisateur, pas le voisin qui relaie.
- **Le refus est local et oublié au redémarrage** : il ne survit pas à la page, et n'est partagé
  avec personne (voir « Ce que cela ne fait pas »).

## Découpage proposé

1. Seaux à jetons, limites par lien et par origine (`userId`) à l'arrivée et aux relais, seau des
   étrangers, `rateLimited`, `RATE_LIMITED`, presets et `balanced` actif par défaut,
   `rate: false` — livré.
2. Annonce (`RouteAdvert`, trame `limits`) et file de l'émetteur, `PlexusRateLimitError` —
   livré.
3. Surcharges par type (`rate.types`, option de `handle`) et par pair (`rate.for`), annonce des
   types, trame `limits` propre au lien, `plexus:limits` — livré.
4. Trame `slowDown`, fermeture du lien et refus temporaire du voisin récidiviste — livré.
