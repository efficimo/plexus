import type { BeaconProvider } from "./beacon/BeaconProvider.js";
import type { PlexusIdentity, PublicKeyJwk } from "./identity/PlexusIdentity.js";
import type { PlexusUser, UserMetadata } from "./identity/user.js";
import type { PeerTransport } from "./transport/PeerTransport.js";

/**
 * `connecting` : signalisation en cours ; `connected` : lien direct ouvert ;
 * `routed` : joignable par l'intermédiaire d'autres nœuds.
 */
export type PeerState = "connecting" | "connected" | "routed";

/** Un nœud connu : pair direct (distance 1) ou joignable par relais (distance > 1). */
export interface NodeEntry {
  nodeId: string;
  /** Utilisateur du nœud : empreinte de sa clé, vérifiée par certificat. */
  userId: string;
  /** Métadonnées publiques de l'utilisateur, signées par sa clé (profil le plus récent). */
  metadata: UserMetadata;
  /** Nombre de sauts jusqu'au nœud. */
  distance: number;
  state: PeerState;
  /** Pour un nœud `routed` : le pair direct par lequel passent les messages. */
  via?: string;
  /** Instant de la dernière activité observée (connexion ou message reçu). */
  lastSeen: number;
  /** Clé publique vérifiée du pair (son `nodeId` en est l'empreinte). */
  publicKey: PublicKeyJwk;
}

export interface Capacity {
  maxDirect: number;
  freeSlots: number;
}

export interface Stamps<T extends string = string> {
  from: string;
  /** Identifiant du destinataire, ou `"broadcast"`. */
  to: string;
  type: T;
  requestId?: string;
  replyTo?: string;
  /** Présent sur une réponse : la requête a échoué côté distant, `body` décrit l'erreur. */
  error?: boolean;
}

export interface PlexusEnvelope<T extends string = string> {
  msgId: string;
  /** Nombre maximal de sauts (liens traversés). Hors signature. */
  maxHops: number;
  /**
   * Attestations des relais, dans l'ordre de passage (l'émetteur n'y figure pas). Chacune est
   * signée par son relais et chaînée à la précédente : un relais ne peut pas s'effacer du chemin.
   */
  hops: HopAttestation[];
  emitAt: number;
  stamps: Stamps<T>;
  body: unknown;
  /**
   * Nœuds que l'émetteur veut éviter. Signée avec le message : un relais ne peut pas la retirer.
   * Les relais honnêtes n'inondent pas ces nœuds ; le destinataire vérifie qu'ils n'ont pas été
   * traversés. Visible de tous les nœuds du chemin.
   */
  avoid?: string[];
  /**
   * Clé publique de l'émetteur, dont `stamps.from` doit être l'empreinte : un nœud qui n'a pas
   * encore reçu l'annonce de route de l'émetteur peut quand même vérifier la signature.
   */
  publicKey: PublicKeyJwk;
  /** Signature de l'émetteur d'origine (`stamps.from`) sur tout le reste. */
  signature: string;
}

/** « J'ai reçu ce message de `from` » : signé par le relais `nodeId`. */
export interface HopAttestation {
  nodeId: string;
  /** Pair direct qui a remis le message au relais : l'émetteur ou le relais précédent. */
  from: string;
  /** Clé du relais, dont `nodeId` doit être l'empreinte. */
  publicKey: PublicKeyJwk;
  /** Signature sur le `msgId`, la signature précédente de la chaîne, `from` et `nodeId`. */
  signature: string;
}

/** Chemin vérifié d'un message reçu. */
export interface MessageRoute {
  /** Relais traversés, dans l'ordre (vide si l'émetteur est un pair direct). */
  path: string[];
  /** Nœuds que l'émetteur demandait d'éviter. */
  avoid: string[];
  /** Nœuds de `avoid` que le message a pourtant traversés. */
  crossed: string[];
}

export interface PlexusConfig {
  /** Identité cryptographique du nœud : son `nodeId` est l'empreinte de sa clé publique. */
  identity: PlexusIdentity;
  /**
   * Utilisateur du nœud : certificat du nœud et profil, signés par la clé utilisateur
   * (`createPlexusUser`). Le `userId` est l'empreinte de cette clé.
   */
  user: PlexusUser;
  beacon: BeaconProvider;
  /** Fabrique de liens directs (défaut : `WebRtcTransport` avec `iceServers`). */
  transport?: PeerTransport;
  /** Serveurs ICE du `WebRtcTransport` par défaut. Ignoré si `transport` est fourni. */
  iceServers?: RTCIceServer[];
  /** Nombre maximal de connexions directes (défaut : 8). */
  maxDirect?: number;
  /** Rafraîchissement de la présence dans le lobby (défaut : 20 s, sous le TTL du lobby). */
  announceIntervalMs?: number;
  /** Recherche de nouveaux pairs dans le lobby (défaut : 3 s). */
  discoveryIntervalMs?: number;
  /** Relève des signaux WebRTC adressés au nœud (défaut : 1 s). */
  signalPollIntervalMs?: number;
  /** Abandon d'une connexion qui ne s'est pas ouverte à temps (défaut : 20 s). */
  connectTimeoutMs?: number;
  /** Attente avant de retenter un pair qui a refusé ou échoué (défaut : 30 s). */
  retryDelayMs?: number;
  /** Timeout par défaut de `request()` (défaut : 10 s). */
  requestTimeoutMs?: number;
  /**
   * Contrôle d'accès : appelé avant d'ouvrir un lien direct, dans les deux sens. Retourner `false`
   * refuse le pair (liste blanche, parrainage…). Défaut : tout pair authentifié est accepté.
   */
  acceptPeer?: (peer: PeerCandidate) => boolean | Promise<boolean>;
  /** Émission de l'annonce de route signée du nœud (défaut : 10 s). Expiration à 3 ×. */
  routeAdvertIntervalMs?: number;
  /** Nombre maximal de sauts d'un message ; c'est aussi la distance « infinie » (défaut : 16). */
  maxHops?: number;
  /** Attente maximale d'une route pour un message en file (défaut : 30 s). */
  pendingTtlMs?: number;
  /** Écart toléré entre l'horodatage d'un message et l'horloge locale (défaut : 5 min). */
  replayWindowMs?: number;
}

/**
 * Raison de l'abandon d'un message.
 * - `loop` : le message est déjà passé par ce nœud ;
 * - `maxHops` : nombre maximal de sauts atteint ;
 * - `expired` : horodatage hors de la fenêtre anti-rejeu ;
 * - `noRoute` : aucune route apparue avant la fin du délai d'attente ;
 * - `unknownSender` : la clé fournie n'est pas celle de l'émetteur déclaré ;
 * - `badSignature` : signature de l'émetteur invalide ;
 * - `badRoute` : chaîne d'attestations des relais invalide ou incohérente avec le lien direct.
 */
export type DropReason =
  | "loop"
  | "maxHops"
  | "expired"
  | "noRoute"
  | "unknownSender"
  | "badSignature"
  | "badRoute";

/** Pair candidat soumis à `PlexusConfig.acceptPeer`. Sa clé a déjà été vérifiée. */
export interface PeerCandidate {
  nodeId: string;
  publicKey: PublicKeyJwk;
  /** Utilisateur vérifié du nœud : une liste blanche peut porter sur des utilisateurs. */
  userId: string;
  metadata: UserMetadata;
}

/** Utilisateur connu du maillage et ses nœuds. */
export interface UserEntry {
  userId: string;
  /** Clé publique de l'utilisateur (`userId` en est l'empreinte). */
  publicKey: PublicKeyJwk;
  /** Métadonnées du profil le plus récent vu parmi ses nœuds. */
  metadata: UserMetadata;
  nodeIds: string[];
}
