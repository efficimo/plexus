# Carnet des utilisateurs vus

> Conception. Les étapes 1 et 2 du [découpage](#découpage-proposé) (carnet en mémoire, puis rangé
> dans IndexedDB) sont implémentées.
> Voir aussi la [feuille de route](./roadmap.md) (reprise du
> gateway) et le [modèle de menace](./threat-model.md) (Sybil).

## Le problème

`users` ne contient que les utilisateurs dont un nœud est joignable **maintenant**. Dès que leur
dernier nœud disparaît, ils sortent de `users` et `Directory` jette leur poignée : leur nom n'est
gardé nulle part. Trois conséquences :

- une application ne peut pas afficher « Ada, vue il y a 2 h » : elle ne connaît plus Ada ;
- après un rechargement de la page, ou la reprise du gateway par un autre onglet, la liste repart
  vide et se remplit à mesure que les liens se rouvrent (une annonce de route, 10 s par défaut) ;
- Constellation n'a aucune notion d'utilisateur hors ligne.

## Ce qui a été écarté : pré-remplir la table de routage

La [feuille de route](./roadmap.md) proposait de garder un instantané de la table de routage pour
pré-alimenter celle du nouveau gateway. Une route chargée sans voisin réel fait plus de mal que de
bien :

- `Router.exportFor` la ré-annoncerait aux vrais voisins, comme si on pouvait atteindre le nœud ;
- `removeVia` et `withdraw` ne la retireraient jamais : aucun lien de ce nom n'existe. Seule
  l'expiration (3 × `routeAdvertIntervalMs`) l'enlèverait ;
- un message vers ce nœud attendrait 30 s en file, puis partirait en `noRoute` ;
- à `seq` égal, une annonce arrivée par un vrai voisin ne remplacerait la route chargée que si
  elle est plus courte.

Le maillage reconstruit ses routes en une annonce. Ce qui manque à l'utilisateur, c'est de
**savoir qui existe**, pas de croire qu'il peut le joindre. Le carnet répond à ce besoin, hors du
routage.

## Le principe

- **Des utilisateurs, pas des routes.** Le carnet garde, par `userId`, le dernier profil signé
  vu et l'instant où on l'a vu en ligne. Il n'entre jamais dans le `Router` : ni `nextHop`, ni
  `seq`, ni règle `lost` à respecter.
- **Rien n'est cru sur parole au chargement.** Un profil se vérifie seul, sans certificat de
  nœud : `verifyProfile` contrôle que `userId` est l'empreinte de `userPublicKey` et que le
  profil est signé par cette clé. `UserEntry.profile` le fournit. Une entrée qui échoue (base modifiée à la main, format ancien) est ignorée et
  effacée.
- **Séparé de `users`.** `users` et `peers` gardent leur sens, « joignable maintenant » : une
  application qui écrit à un `Peer` ne doit pas tomber sur un nœud hors ligne. Le carnet est une
  vue de plus.
- **Borné par construction.** Créer une identité ne coûte rien : le carnet a une taille maximale
  et une règle d'éviction qui protège les utilisateurs déjà connus.

## Ce qui est gardé

Une seule entrée `@efficimo/cache`, base `<namespace>-seen`, clé `users` :

```ts
interface SeenRecord {
  profile: UserProfile; // profil le plus récent vu, signé par la clé de l'utilisateur
  lastSeen: number; // dernier instant où l'un de ses nœuds était dans `nodes`
  direct: boolean; // l'un de ses nœuds a été un pair direct de ce navigateur
  trusted?: true; // et ce lien a duré `rate.strangerMs` : il n'est plus étranger (rate-limit.md)
}
type SeenSnapshot = SeenRecord[]; // au plus `maxUsers`, triés par `lastSeen` décroissant
```

- **Une entrée unique**, et non une clé par utilisateur : la borne et l'éviction se font en une
  écriture, sans parcourir la base. 500 utilisateurs, à 2 Ko de métadonnées au plus chacun, font
  environ 1,5 Mo.
- **TTL de l'entrée : `ttlMs`** (30 jours), repoussé à chaque écriture. Un navigateur qui ne
  revient pas ne garde pas le carnet indéfiniment.
- **Par utilisateur, `lastSeen` plus vieux que `ttlMs`** : l'utilisateur est retiré au chargement
  et à l'écriture suivante.
- **Éviction**, au-delà de `maxUsers` : d'abord les utilisateurs jamais vus en pair direct
  (`direct: false`), du plus ancien au plus récent, puis les autres. Un flot de fausses
  identités relayées ne chasse donc pas les utilisateurs avec qui ce navigateur a eu un lien.

## Qui lit, qui écrit

- **Écriture : le gateway seulement.** En mode `gateway`, c'est lui qui tient le nœud ; il écrit
  à chaque changement de `users`, au plus une fois toutes les 5 s (et une dernière fois à
  `close`). Un profil plus récent (`issuedAt`), un nouvel utilisateur ou un `lastSeen` vieux de
  plus d'une minute déclenchent l'écriture ; le reste attend. En mode `independent`, chaque
  onglet a son propre nœud et écrit lui-même.
- **Lecture : chaque onglet, au démarrage.** `connect` charge le carnet en parallèle de
  l'ouverture du nœud et le revérifie. Un satellite ne lit qu'au démarrage ; ensuite, il fusionne
  `users` reçus du gateway. Il n'a pas besoin d'être tenu au courant des écritures des autres :
  ce qui est en ligne lui arrive par le port.
- **Reprise du gateway.** Le nouveau gateway a déjà son carnet en mémoire (il l'a lu au
  démarrage et enrichi depuis) : rien à recharger, et la liste ne se vide pas.

## API

```ts
interface SeenUser {
  readonly userId: string;
  readonly profile: UserMetadata;
  /** En ligne : l'un de ses nœuds est joignable. Sa poignée est alors dans `mesh.users`. */
  readonly online: boolean;
  /** Dernier instant où on l'a vu en ligne (maintenant s'il l'est). */
  readonly lastSeen: number;
}

interface Mesh {
  // …
  /** Utilisateurs connus, en ligne ou non, du plus récemment vu au plus ancien. */
  readonly seen: ReadonlyObservableValue<SeenUser[]>;
  /** Oublie un utilisateur, ou tout le carnet sans argument. */
  forget(userId?: string): Promise<void>;
}
```

Option de `connect` :

```ts
interface ConnectOptions {
  /**
   * Carnet des utilisateurs vus. Défaut : actif, `{ maxUsers: 500, ttlMs: 30 jours }`, en
   * mémoire seulement avec `identity.store: "memory"`. `false` le coupe (et `seen` ne contient
   * que les utilisateurs en ligne).
   */
  seen?: false | { maxUsers?: number; ttlMs?: number };
}
```

- **Son propre utilisateur** n'apparaît pas dans `seen`, même quand un autre de ses nœuds est
  en ligne : `mesh.me` le décrit déjà.
- **`online`** est recalculé à chaque émission de `users` ; un utilisateur qui revient garde sa
  place dans la liste, avec son profil le plus récent.
- **Pas de `send` ni de `request`** sur `SeenUser` : pour écrire, on passe par `mesh.users`.

## Constellation

- Un hook `useSeen(mesh)`.
- `ConstellationGraph` ne change pas : il montre le maillage tel qu'il est.
- Un composant `UserList` affiche le carnet : nom, en ligne ou « vu il y a… ».

## Vie privée

Le carnet garde sur le poste la liste des personnes croisées et leurs profils publics. Ces
données sont publiques dans le maillage, mais leur historique ne l'est pas. Il est actif par
défaut parce que c'est ce qu'attend une application de discussion ou de collaboration ;
`seen: false` le coupe, et `forget()` le vide (à brancher sur une déconnexion explicite).

## Risques

| Risque                                                | Parade                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| Base modifiée localement (faux nom pour un `userId`)  | revérification complète au chargement ; une entrée invalide est effacée          |
| Flot de fausses identités qui remplit le carnet       | `maxUsers` ; éviction des utilisateurs jamais vus en pair direct d'abord         |
| Profil ancien qui écrase un profil récent             | on ne remplace un profil que par un `issuedAt` strictement supérieur             |
| Écritures IndexedDB trop fréquentes                   | au plus une toutes les 5 s, et seulement sur un changement qui compte            |
| IndexedDB indisponible (navigation privée, quota)     | le carnet reste en mémoire pour la session ; l'échec passe par `mesh.errors`     |
| Deux onglets `independent` qui écrivent en même temps | la dernière écriture gagne ; chacun repart de ce qu'il a lu, la perte est bornée |

## Découpage proposé

1. **Carnet en mémoire.** `seen`, `forget`, l'option `seen`, l'éviction et l'expiration, sans
   persistance ; tests avec le maillage en mémoire.
2. **Persistance.** `@efficimo/cache` (`<namespace>-seen`), chargement revérifié, écriture par le
   gateway, `identity.store: "memory"` respecté ; tests avec `fake-indexeddb`.
3. **Constellation.** `useSeen`, `UserList`, et la démo.

## Hors de ce carnet : le profil figé des appareils invités

Un appareil invité range son certificat, profil compris, dans `identity.storage`
(`<namespace>-certificate-<nodeId>`), et ne le réécrit jamais. À chaque démarrage il repart du
profil de l'invitation ; il ne se corrige qu'en mémoire, en croisant un autre nœud du même
utilisateur (`adoptProfile`). Le correctif ne demande ni cache ni TTL (le certificat n'expire
pas) : réécrire le certificat rangé dès que le nœud adopte un profil plus récent. Il fait l'objet
d'une PR `fix/…` à part.
