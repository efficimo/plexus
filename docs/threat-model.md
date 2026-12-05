# Modèle de menace de Plexus

Ce document dit contre quoi Plexus se protège, ce qui est déjà en place, et ce qui reste à faire.
Il sert de référence aux phases suivantes : routage multi-sauts, gateway par navigateur,
chiffrement de bout en bout.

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
| **Relais malveillant** (avec le routage multi-sauts)  | Lit les métadonnées, jette, retarde, modifie ou rejoue les messages qu'il relaie, ment sur ses routes |
| **Attaquant Sybil**                                   | Crée autant d'identités qu'il veut pour peser sur le maillage                                         |
| **Observateur réseau**                                | Voit le trafic chiffré, les adresses IP, les volumes                                                  |
| **Script sur l'origine** (XSS, dépendance compromise) | S'exécute dans la page de l'application qui embarque Plexus                                           |

Hors périmètre : un appareil ou un navigateur compromis, une application qui fuit elle-même ses
données.

## Défenses en place

- **Identité infalsifiable.** Une paire P-256 par nœud ; le `nodeId` est l'empreinte SHA-256 de la
  clé publique. On ne peut pas revendiquer un `nodeId` sans sa clé privée.
- **Présence signée.** Une entrée du lobby n'est retenue que si elle est signée par la clé dont son
  `nodeId` est l'empreinte.
- **Signalisation signée et liée au canal.** Les offres et réponses WebRTC sont signées, et la
  signature couvre le SDP, donc l'empreinte DTLS. Un lobby malveillant ne peut pas s'interposer
  entre deux nœuds : il peut seulement empêcher la connexion.
- **Liens directs chiffrés** par DTLS (WebRTC).
- **Expéditeur fiable sur un lien direct.** `stamps.from` est forcé à l'identité du pair, quoi que
  déclare le message.
- **Clés privées non extractibles.** Un script peut s'en servir mais pas les lire. Exception :
  une identité créée `exportable` garde une copie lisible, nécessaire à la sauvegarde.
- **Sauvegarde chiffrée par phrase de passe** (PBKDF2 600 000 itérations + AES-GCM).

## Menaces ouvertes

### Trou noir (black hole) et trou gris

Un relais annonce des routes très courtes vers beaucoup de nœuds, attire le trafic, puis le jette
en totalité (trou noir) ou en partie (trou gris). Il peut aussi le faire involontairement : lien
saturé, onglet en veille.

**Risque actuel : nul**, car les messages ne passent que par lien direct. **Il apparaît avec le
routage multi-sauts**, et un routage à vecteur de distances naïf y est particulièrement exposé,
puisqu'il croit les distances annoncées.

Défenses prévues :

1. **Accusés de réception signés de bout en bout.** Le destinataire renvoie un ACK signé avec sa clé
   et lié au `msgId`. Aucun relais ne peut le forger. Sans ACK dans le délai, l'expéditeur sait que
   la route a perdu le message.
2. **Réputation locale des voisins.** Chaque nœud note ses voisins directs d'après **ses propres
   observations** : taux d'ACK obtenus par les routes qui passent par eux, latence mesurée. Un
   voisin dont le score passe sous un seuil n'est plus utilisé comme relais, puis est déconnecté.
   On ne croit jamais un nœud qui se déclare lui-même rapide ou bien placé.
3. **Annonces de route ancrées sur la destination** (DSDV). Le numéro de séquence d'une route est
   émis et **signé par la destination**. Un relais ne peut pas inventer une route plus fraîche que
   la réalité. Il peut encore mentir sur la distance : c'est la réputation qui le rattrape.
4. **Redondance.** Les messages marqués importants partent par deux chemins disjoints quand ils
   existent.
5. **Partage de réputation, plus tard et avec prudence.** Si les nœuds s'échangent des notes, un
   attaquant peut aussi dénigrer des nœuds honnêtes. Chaque note reçue doit donc être pondérée par
   la confiance qu'on accorde à celui qui la rapporte.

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
   vues. Ces mesures ralentissent l'attaque sans la bloquer.

L'API devrait offrir un point d'extension unique, par exemple
`acceptPeer(publicKey, presence) => boolean`, que l'application branche sur la stratégie de son choix.

### Confidentialité des messages relayés

Un relais lit tout message qui transite en clair. Les messages seront donc **toujours chiffrés de
bout en bout**, qu'il y ait des sauts ou non : un seul chemin de code, et aucun risque qu'un message
parte en clair parce que la route a changé.

Structure d'enveloppe recommandée :

| Partie      | En clair ? | Modifiable en route ? | Contenu                                          |
| ----------- | ---------- | --------------------- | ------------------------------------------------ |
| `header`    | Oui        | Non                   | version, `msgId`, `from`, `to`, horodatage, type |
| `route`     | Oui        | Oui (par les relais)  | sauts restants, chemin parcouru                  |
| `payload`   | Non        | Non                   | corps chiffré                                    |
| `signature` | —          | Non                   | signature de l'émetteur sur `header` + `payload` |

- Chiffrement : ECDH entre une clé **éphémère** de l'émetteur et la clé du destinataire, puis HKDF,
  puis AES-GCM. Le `header` est passé en données associées : il reste lisible mais toute
  modification est détectée.
- La signature ne couvre pas `route`, sinon chaque relais la casserait en décrémentant les sauts.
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

- `userId` est un nom d'affichage choisi par le nœud : signé mais **pas unique**. Ne jamais
  l'utiliser pour autoriser quoi que ce soit ; seul le `nodeId` fait foi.
- Les adresses IP sont visibles des pairs directs (candidats ICE) et du serveur STUN/TURN.

## Feuille de route sécurité

| Phase               | Sujet           | Défenses                                                                         |
| ------------------- | --------------- | -------------------------------------------------------------------------------- |
| Fait                | Identité        | Identité par clé, présence et signalisation signées                              |
| Routage multi-sauts | Trou noir       | ACK signés, réputation locale, numéros de séquence signés par la destination     |
| Routage multi-sauts | Rejeu           | `msgId` déjà vus, fenêtre d'horodatage, signaux trop anciens rejetés             |
| Chiffrement         | Confidentialité | Enveloppe `header` / `route` / `payload` / `signature`, chiffrement systématique |
| Contrôle d'accès    | Sybil           | Hook `acceptPeer`, liste blanche, identités parrainées                           |
| Robustesse          | Trou gris, DoS  | Redondance de chemins, plusieurs lobbys, partage de réputation pondéré           |
