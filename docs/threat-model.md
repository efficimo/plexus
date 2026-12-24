# Modèle de menace de Plexus

Ce document dit contre quoi Plexus se protège, ce qui est déjà en place, et ce qui reste à faire.
Il sert de référence aux phases suivantes : fiabilité du routage (ACK, réputation), gateway par
navigateur.

## Ce qu'on protège

| Bien                                 | Pourquoi                                                       |
| ------------------------------------ | -------------------------------------------------------------- |
| L'identité d'un nœud (sa clé privée) | Qui la détient peut parler au nom du nœud                      |
| Le contenu des messages              | Il peut être confidentiel pour l'application (Core Nexus…)     |
| L'acheminement des messages          | Un message qui n'arrive pas, c'est une panne ou une censure    |
| La composition du maillage           | Qui est connecté à qui, et combien de nœuds légitimes existent |

## Qui attaque

| Adversaire                                            | Capacités                                                                                             |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Lobby malveillant** (ou quiconque peut y écrire)    | Lit, modifie, supprime, rejoue présences et signaux                                                   |
| **Pair direct malveillant**                           | Envoie ce qu'il veut sur son lien, ment sur ses capacités                                             |
| **Relais malveillant**                                | Lit les métadonnées, jette, retarde, modifie ou rejoue les messages qu'il relaie, ment sur ses routes |
| **Attaquant Sybil**                                   | Crée autant d'identités qu'il veut pour peser sur le maillage                                         |
| **Observateur réseau**                                | Voit le trafic chiffré, les adresses IP, les volumes                                                  |
| **Script sur l'origine** (XSS, dépendance compromise) | S'exécute dans la page de l'application qui embarque Plexus                                           |

Hors périmètre : un appareil ou un navigateur compromis, une application qui fuit elle-même ses
données.

## Défenses en place

- **Entrées validées par schéma.** Tout ce qui arrive d'un pair ou du lobby (trames de routage,
  messages, présences, signaux, sauvegardes) passe par un schéma Zod Mini avant d'être lu : types
  stricts, chaînes et listes bornées, champs inconnus écartés. Une trame mal formée est rejetée
  et signalée (`onError`), avant toute vérification cryptographique.
- **Identité infalsifiable.** Une paire P-256 par nœud ; le `nodeId` est l'empreinte SHA-256 de la
  clé publique. On ne peut pas revendiquer un `nodeId` sans sa clé privée.
- **Utilisateurs certifiés.** Le `userId` est l'empreinte de la clé d'un utilisateur ; chaque nœud
  présente un certificat signé par elle, et le profil public (métadonnées) est signé par la même
  clé. Ils sont vérifiés à chaque arrivée (présence, signalisation, annonces de route).
- **Présence signée.** Une entrée du lobby n'est retenue que si elle est signée par la clé dont son
  `nodeId` est l'empreinte.
- **Signalisation signée et liée au canal.** Les offres et réponses WebRTC sont signées, et la
  signature couvre le SDP, donc l'empreinte DTLS. Un lobby malveillant ne peut pas s'interposer
  entre deux nœuds : il peut seulement empêcher la connexion.
- **Invitations minimales.** Elles ne portent pas d'identité (`docs/link-join.md`, « Le format
  minimal ») : le lien s'ouvre d'abord, puis chacun signe l'offre et la réponse qu'il a vues, donc
  les empreintes DTLS. Rien n'est routé avant, et un intermédiaire ne peut pas relayer l'identité
  d'un autre. En revanche, l'adresse IP est révélée et le lien ouvert avant `acceptPeer` ; une
  application doit donc les accepter explicitement (`allowMinimal`).
- **Liens directs chiffrés** par DTLS (WebRTC).
- **Messages chiffrés de bout en bout.** Le corps d'un message adressé à un nœud (envoi, requête,
  réponse) est chiffré pour la clé de ce nœud, qu'il y ait des relais ou non : les relais ne
  voient que l'en-tête. Un message adressé en clair est refusé.
- **Messages signés par leur émetteur d'origine.** La signature couvre `msgId`, `from`, `to`, type,
  identifiants de requête, horodatage et corps ; elle exclut seulement `hops` et `maxHops`, que les
  relais modifient. La clé utilisée est celle du pair direct, de l'annonce de route, ou celle que
  porte l'enveloppe si `from` en est l'empreinte. Un relais ne peut ni modifier un message ni
  parler au nom d'un autre. Seul le destinataire d'une requête peut y répondre.
- **Anti-rejeu.** Un horodatage qui s'écarte de plus de `replayWindowMs` (5 min) de l'horloge
  locale est rejeté ; un `msgId` déjà vu est ignoré, et retenu jusqu'à `emitAt + replayWindowMs`.
  Les deux contrôles se relaient sans trou : un rejeu est soit encore en mémoire, soit hors
  fenêtre. La mémoire est plafonnée (100 000 entrées) ; un flot capable de la remplir dans la
  fenêtre ferait oublier des `msgId` encore valides, ce que `onError` signale (contexte `dedup`).
  Le `msgId` n'est retenu qu'après vérification de la signature : une copie falsifiée ne bloque
  pas l'authentique. Le `dedupId` (copies d'un même envoi logique) est signé avec le message.
- **Routes ancrées sur la destination.** Chaque nœud signe périodiquement une annonce de route
  avec un numéro de séquence croissant. Les relais la propagent sans pouvoir la modifier : ils ne
  peuvent ni inventer une destination, ni annoncer une route plus fraîche que ce que la
  destination a signé. Un voisin ne peut retirer que les routes qui passent par lui ; une route
  perdue ne revient qu'avec une annonce plus récente de la destination.
- **Boucles et inondation bornées.** Un message qui repasse par un nœud, ou qui dépasse `maxHops`
  sauts, est abandonné ; un broadcast n'est livré et relayé qu'une fois par nœud.
- **Relais responsables.** Chaque relais signe son passage : « reçu de tel pair ». Les
  attestations sont chaînées (chacune couvre la signature précédente) et la dernière doit
  désigner le pair direct qui remet le message, dont l'identité est garantie par le lien. Un relais
  ne peut donc pas s'effacer du chemin ; le destinataire reçoit le chemin vérifié.
- **Nœuds à éviter.** L'émetteur peut lister, dans la partie signée du message, des nœuds à ne
  pas traverser. Les relais honnêtes n'inondent pas un broadcast vers eux ; à l'arrivée, un
  passage par l'un d'eux est signalé (`onRouteViolation`), le message étant tout de même livré.
- **Contrôle d'accès `acceptPeer`.** L'application décide qui peut ouvrir un lien direct avec le
  nœud, dans les deux sens (initiation et offre reçue).
- **Clés privées non extractibles.** Un script peut s'en servir mais pas les lire. Exception :
  une identité créée `exportable` garde une copie lisible, nécessaire à la sauvegarde.
- **Sauvegarde chiffrée par phrase de passe** (PBKDF2 600 000 itérations + AES-GCM).

## Menaces ouvertes

### Inondation par un nœud (DoS)

Rien ne borne aujourd'hui le nombre de messages qu'un nœud envoie : il peut saturer ses voisins,
le CPU de qui vérifie ses signatures et, par `broadcast`, tout le maillage. Défense prévue :
une **limite de débit par pair**, voir [rate-limit.md](./rate-limit.md) — par voisin direct avant
toute vérification, par utilisateur émetteur après, à chaque relais ; un seau commun aux
utilisateurs étrangers borne ce que gagnent mille fausses identités.

### Trou noir (black hole) et trou gris

Un relais annonce des routes très courtes vers beaucoup de nœuds, attire le trafic, puis le jette
en totalité (trou noir) ou en partie (trou gris). Il peut aussi le faire involontairement : lien
saturé, onglet en veille.

**Risque actuel : présent.** Le routage multi-sauts est en place. Les numéros de séquence signés
empêchent d'inventer une route plus fraîche, mais un relais peut encore **annoncer une distance
plus courte que la réalité** et jeter ce qu'il reçoit. Rien ne le détecte encore.

Défenses (la 3 est en place, les autres sont prévues) :

1. **Accusés de réception signés de bout en bout.** Le destinataire renvoie un ACK signé avec sa clé
   et lié au `msgId`. Aucun relais ne peut le forger. Sans ACK dans le délai, l'expéditeur sait que
   la route a perdu le message. Conception : [accusés de réception](./ack.md).
2. **Réputation locale des voisins.** Chaque nœud note ses voisins directs d'après **ses propres
   observations** : taux d'ACK obtenus par les routes qui passent par eux, latence mesurée. Un
   voisin dont le score passe sous un seuil n'est plus utilisé comme relais, puis est déconnecté.
   On ne croit jamais un nœud qui se déclare lui-même rapide ou bien placé.
3. **Annonces de route ancrées sur la destination** (DSDV, **en place**). Le numéro de séquence d'une route est
   émis et **signé par la destination**. Un relais ne peut pas inventer une route plus fraîche que
   la réalité. Il peut encore mentir sur la distance : c'est la réputation qui le rattrape.
4. **Redondance.** Les messages marqués importants partent par deux chemins disjoints quand ils
   existent.
5. **Partage de réputation, plus tard et avec prudence.** Si les nœuds s'échangent des notes, un
   attaquant peut aussi dénigrer des nœuds honnêtes. Chaque note reçue doit donc être pondérée par
   la confiance qu'on accorde à celui qui la rapporte. Les listes `avoid`, signées et visibles des
   relais, sont un premier signal de méfiance exploitable de cette façon.

Limites des attestations de passage et de `avoid` :

- Un relais ne peut pas s'effacer, mais il peut **effacer les relais qui le précèdent** en
  déclarant avoir reçu le message directement de l'émetteur. Deux voisins de mèche peuvent aussi
  se couvrir l'un l'autre.
- Pas de routage par la source : un message unicast suit la table de routage, même si le prochain
  saut est à éviter. L'évitement n'est pas garanti, seulement **vérifié** à l'arrivée.
- La liste `avoid` révèle aux relais de qui l'émetteur se méfie.

### Sybil

Générer une identité prend quelques millisecondes, et le lobby accepte un nombre illimité de
présences. Un attaquant peut remplir les slots de connexion directe d'un nœud, multiplier les
relais trous noirs, ou peser sur une réputation partagée.

Défenses, de la plus forte à la plus ouverte :

1. **Liste blanche de clés publiques.** Le nœud n'accepte que des pairs dont la clé figure dans une
   liste fournie par l'application. C'est la solution recommandée pour un réseau d'équipe comme
   Core Nexus.
2. **Identités parrainées.** Une clé est acceptée si elle est signée par une clé déjà de confiance
   (invitation). Cela permet d'élargir le réseau sans liste centrale.
3. **Pour un réseau ouvert :** une preuve de travail à la création de l'identité, une limite de
   débit par IP au lobby, et un nombre maximal de connexions directes venant d'identités jamais
   vues. Ces mesures ralentissent l'attaque sans la bloquer. Le seau des étrangers de la
   [limite de débit](./rate-limit.md) borne le trafic que ces identités font passer.

Le point d'extension existe : `acceptPeer({ nodeId, userId, publicKey }) => boolean | Promise<boolean>`,
appelé avant chaque lien direct. L'application y branche la stratégie de son choix. Il ne filtre
que les liens directs : un nœud refusé peut encore être joint, et parler, par relais. Filtrer
aussi les messages relayés viendra avec les identités parrainées.

### Confidentialité des messages relayés

Un relais lirait tout message qui transite en clair. Les messages adressés à un nœud sont donc
**toujours chiffrés de bout en bout**, qu'il y ait des sauts ou non : un seul chemin de code, et
aucun risque qu'un message parte en clair parce que la route a changé. Un nœud refuse un message
adressé dont le corps est en clair (`badPayload`).

| Partie de l'enveloppe                          | En clair ? | Modifiable en route ? | Contenu                                                |
| ---------------------------------------------- | ---------- | --------------------- | ------------------------------------------------------ |
| En-tête : `msgId`, `stamps`, `emitAt`, `avoid` | Oui        | Non                   | identifiants, émetteur, destinataire, type, horodatage |
| Route : `hops`, `maxHops`                      | Oui        | Oui (par les relais)  | attestations des relais, plafond de sauts              |
| `sealed`                                       | Non        | Non                   | corps chiffré, clé éphémère, IV                        |
| `publicKey`, `signature`                       | —          | Non                   | signature de l'émetteur sur l'en-tête et `sealed`      |

- Chiffrement : ECDH entre une clé **éphémère** de l'émetteur et la clé du destinataire, puis
  HKDF-SHA-256 (sel : les deux clés publiques), puis AES-256-GCM. L'en-tête est passé en données
  associées : il reste lisible, mais un corps chiffré ne peut pas être recollé dans un autre
  message, même re-signé par un tiers.
- La clé du destinataire est celle de son identité de nœud, la même paire P-256 qui signe : rien
  de plus à distribuer ni à protéger. Elle arrive avec la route (annonce signée, `nodeId` qui en
  est l'empreinte) ; un message envoyé avant toute route attend en brouillon, puis est chiffré et
  signé dès qu'elle apparaît. Utiliser une même clé pour ECDSA et ECDH s'écarte de la séparation
  des usages recommandée ; aucune attaque pratique n'est connue sur P-256, et le gain de
  simplicité (une identité, une empreinte) l'emporte.
- Pas de confidentialité persistante (_forward secrecy_) côté destinataire : un relais qui
  enregistre les messages chiffrés adressés à un nœud pourra les lire s'il vole un jour la clé
  privée de ce nœud. Cette clé est non extractible, ce qui réserve ce risque à une compromission
  du navigateur.
- La signature ne couvre pas la route, sinon chaque relais la casserait.
- Le destinataire rejette un `msgId` déjà vu (rejeu) et un horodatage trop ancien.
- Les métadonnées (`from`, `to`, type, taille, horaires) restent visibles des relais : c'est une
  limite assumée.
- Les broadcasts ne peuvent pas être chiffrés pour un destinataire unique : ils restent signés mais
  lisibles, sauf clé de groupe fournie par l'application.

### Lobby

- **Déni de service** : le lobby peut refuser ou supprimer les présences et les signaux. Les nœuds
  déjà connectés continuent ; la découverte de nouveaux pairs s'arrête. Plusieurs lobbys en
  parallèle limiteraient ce risque.
- **Rejeu** : un vieux signal rejoué ne permet pas d'établir une connexion (l'empreinte DTLS ne
  correspond à aucune connexion en cours), mais il crée des tentatives inutiles. Il faudra rejeter
  les signaux dont `sentAt` est trop ancien.
- **Observation** : le lobby voit qui est présent et qui contacte qui. Le lobby HTTP local n'a ni
  authentification ni chiffrement : il est réservé au développement.

### Script sur l'origine

Un script injecté dans l'application peut **utiliser** les clés (signer, déchiffrer) tant que la
page est ouverte, même s'il ne peut pas les lire. Pour une identité exportable, il peut aussi
lire la copie extractible. Plexus ne peut pas s'en protéger seul : c'est la sécurité de
l'application (CSP, dépendances) qui compte.

### Perte d'identité

« Effacer les données du site » supprime IndexedDB, `localStorage` et OPFS. Seule une sauvegarde
exportée permet de retrouver une identité ensuite. Une identité non exportable est liée à jamais à
ce navigateur.

### Divers

- Le `userId` est l'empreinte de la clé d'un utilisateur, et chaque nœud présente un
  certificat signé par cette clé. On peut donc autoriser par utilisateur (`acceptPeer`). Les
  métadonnées du profil (`name`…) sont signées par la même clé, mais restent **déclaratives** :
  deux utilisateurs peuvent choisir le même `name`. Seul le `userId` fait foi.
- **Pas de révocation.** Un certificat de nœud reste valide tant que la clé utilisateur n'est pas
  remplacée : un appareil perdu reste rattaché à l'utilisateur. Il en va de même d'une
  délégation d'appareil : le navigateur invité peut faire certifier de nouveaux nœuds tant qu'un
  appareil qui détient la clé répond. Une liste de révocation signée (ou des certificats à durée
  limitée) viendra plus tard.
- **Invitations.** Le jeton d'invitation vaut la qualité de membre de l'utilisateur jusqu'à son
  usage ou son échéance (10 min par défaut) : qui l'intercepte avant le destinataire rejoint
  l'utilisateur à sa place. Il est à usage unique (retiré dès sa première présentation, acceptée
  ou non) et le secret ne circule que chiffré pour l'invitant. L'option `confirm` (code à 6
  chiffres comparé sur les deux écrans) ferme ce trou. Un appareil invité ne détient pas la clé
  utilisateur : il n'obtient une signature (profil, nouvelle invitation) qu'en la demandant à un
  appareil qui la détient, qui vérifie que la demande vient d'un nœud de l'utilisateur.
- Un relais peut retenir une annonce et propager un **profil plus ancien** encore valablement
  signé, jusqu'à l'annonce suivante. Il ne peut pas en fabriquer un.
- Les adresses IP sont visibles des pairs directs (candidats ICE) et du serveur STUN/TURN.

## Feuille de route sécurité

| Phase            | Sujet           | Défenses                                                                    |
| ---------------- | --------------- | --------------------------------------------------------------------------- |
| Fait             | Identité        | Identité par clé, présence et signalisation signées                         |
| Fait             | Routage         | Annonces signées par la destination, messages signés, `msgId` et horodatage |
| Fait             | Sybil           | Hook `acceptPeer` (liste blanche côté application)                          |
| Fait             | Utilisateurs    | `userId` par clé, nœuds certifiés, profil signé                             |
| Fait             | Trou noir       | Passages des relais attestés, nœuds à éviter vérifiés à l'arrivée           |
| Utilisateurs     | Révocation      | Liste de révocation signée ou certificats à durée limitée                   |
| Fiabilité        | Trou noir       | ACK signés de bout en bout, réputation locale des voisins                   |
| Fiabilité        | Rejeu (lobby)   | Signaux trop anciens rejetés                                                |
| Fait             | Confidentialité | Corps chiffré de bout en bout (ECIES) pour tout message adressé             |
| Chiffrement      | Broadcasts      | Clé de groupe fournie par l'application                                     |
| Contrôle d'accès | Sybil           | Identités parrainées, filtrage des messages relayés                         |
| Robustesse       | Inondation      | Limite de débit par voisin et par utilisateur, seau des étrangers           |
| Robustesse       | Trou gris, DoS  | Redondance de chemins, plusieurs lobbys, partage de réputation pondéré      |
