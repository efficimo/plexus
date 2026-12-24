import type * as z from "zod/mini";
import type { PlexusIdentity, PublicKeyJwk } from "./identity/PlexusIdentity.js";
import type { PlexusUser, UserMetadata, UserProfile } from "./identity/user.js";
import type { Lobby } from "./lobby/Lobby.js";
import type { RateOptions } from "./rate/limits.js";
import type { SignalFormat } from "./signaling/invitation.js";
import type { PeerTransport } from "./transport/PeerTransport.js";
import type {
  HopAttestationSchema,
  PlexusEnvelopeSchema,
  SealedBodySchema,
  StampsSchema,
} from "./wire.js";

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

export type Stamps<T extends string = string> = Omit<z.infer<typeof StampsSchema>, "type"> & {
  type: T;
};

/** Message signé par son émetteur (voir `PlexusEnvelopeSchema`). */
export type PlexusEnvelope<T extends string = string> = Omit<
  z.infer<typeof PlexusEnvelopeSchema>,
  "stamps"
> & { stamps: Stamps<T> };

/** Corps chiffré pour le destinataire du message. */
export type SealedBody = z.infer<typeof SealedBodySchema>;

/** « J'ai reçu ce message de `from` » : signé par le relais `nodeId`. */
export type HopAttestation = z.infer<typeof HopAttestationSchema>;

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
  /**
   * Lobby d'amorçage (`HttpLobby.create`, `MemoryLobby.create`, `MultiLobby.create`…). Son rythme
   * est dans ses options. Facultatif : sans lui, le nœud rejoint le maillage par un premier lien
   * ouvert autrement, puis se relie aux autres par le maillage.
   */
  lobby?: Lobby;
  /**
   * Proposer des liens directs par le maillage (`plexus:signal`), aux nœuds que l'on joint déjà
   * par relais, sans passer par le lobby (défaut : `true`).
   */
  meshSignaling?: boolean;
  /** Fabrique de liens directs (défaut : `WebRtcTransport` avec `iceServers`). */
  transport?: PeerTransport;
  /** Serveurs ICE du `WebRtcTransport` par défaut. Ignoré si `transport` est fourni. */
  iceServers?: RTCIceServer[];
  /** Nombre maximal de connexions directes (défaut : 8). */
  maxDirect?: number;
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
  /**
   * Appelé quand l'utilisateur de ce nœud change de profil : `updateProfile`, ou profil plus
   * récent repris d'un autre nœud du même utilisateur. Sert à ranger le nouveau profil.
   */
  onUserChange?: (user: PlexusUser) => void;
  /** Émission de l'annonce de route signée du nœud (défaut : 10 s). Expiration à 3 ×. */
  routeAdvertIntervalMs?: number;
  /** Nombre maximal de sauts d'un message ; c'est aussi la distance « infinie » (défaut : 16). */
  maxHops?: number;
  /** Attente maximale d'une route pour un message en file (défaut : 30 s). */
  pendingTtlMs?: number;
  /** Écart toléré entre l'horodatage d'un message et l'horloge locale (défaut : 5 min). */
  replayWindowMs?: number;
  /**
   * Limites de débit par voisin direct et par utilisateur émetteur (`docs/rate-limit.md`) : un
   * preset, un preset surchargé champ par champ, ou `false` pour aucune limite. Défaut :
   * `"balanced"`.
   */
  rate?: RateOptions;
}

/**
 * Raison de l'abandon d'un message.
 * - `loop` : le message est déjà passé par ce nœud ;
 * - `maxHops` : nombre maximal de sauts atteint ;
 * - `expired` : horodatage hors de la fenêtre anti-rejeu ;
 * - `noRoute` : aucune route apparue avant la fin du délai d'attente ;
 * - `unknownSender` : la clé fournie n'est pas celle de l'émetteur déclaré ;
 * - `badSignature` : signature de l'émetteur invalide ;
 * - `badRoute` : chaîne d'attestations des relais invalide ou incohérente avec le lien direct ;
 * - `badPayload` : message adressé dont le corps n'est pas chiffré, ou indéchiffrable ;
 * - `duplicate` : copie d'un message déjà livré (même `dedupId`, voir `Stamps`) ;
 * - `rateLimited` : l'utilisateur émetteur dépasse sa limite de débit (`PlexusConfig.rate`).
 */
export type DropReason =
  | "loop"
  | "maxHops"
  | "expired"
  | "noRoute"
  | "unknownSender"
  | "badSignature"
  | "badRoute"
  | "badPayload"
  | "duplicate"
  | "rateLimited";

/** Pair candidat soumis à `PlexusConfig.acceptPeer`. Sa clé a déjà été vérifiée. */
export interface PeerCandidate {
  nodeId: string;
  publicKey: PublicKeyJwk;
  /** Utilisateur vérifié du nœud : une liste blanche peut porter sur des utilisateurs. */
  userId: string;
  metadata: UserMetadata;
}

/** Options de `Plexus.createOffer`. */
export interface CreateOfferOptions {
  /** Durée de validité de l'offre (défaut : 10 min, au plus 1 h). */
  ttlMs?: number;
  /**
   * `signed` (défaut) : l'offre porte l'identité signée de ce nœud, 420 à 450 octets. `minimal` :
   * 100 octets au plus, pour un canal étroit (son, petit tag NFC) entre personnes qui se voient ;
   * les identités sont vérifiées à l'ouverture du lien, et `acceptPeer` appelé à ce moment-là.
   */
  format?: SignalFormat;
  /**
   * Format `minimal` seulement : nom montré à qui reçoit l'offre, 20 octets UTF-8 au plus. Rien ne
   * le prouve avant l'ouverture du lien. Il peut coûter une adresse de repli.
   */
  label?: string;
}

/** Options de `Plexus.acceptSignal`. */
export interface AcceptSignalOptions {
  /**
   * Accepter aussi une offre minimale, dont l'auteur n'est connu qu'à l'ouverture du lien. Refusée
   * par défaut : l'application pourrait sinon croire toute offre signée.
   */
  allowMinimal?: boolean;
}

/** Une offre à remettre par l'application : au premier nœud qui y répondra. */
export interface CreatedOffer {
  sessionId: string;
  /** À transmettre tel quel ; son support (URL, QR code, tag…) revient à l'application. */
  signal: Uint8Array;
  expiresAt: number;
}

/**
 * Résultat de `Plexus.acceptSignal`. `answer` : l'offre est acceptée, `signal` est la réponse à
 * remettre à son auteur ; le lien s'ouvrira quand il l'aura reçue. `connected` : la réponse à une
 * offre de ce nœud a ouvert le lien. `from` manque pour une offre minimale, dont l'auteur n'est
 * connu qu'à l'ouverture ; `label` est alors le nom qu'elle annonce, non vérifié.
 */
export type AcceptedSignal =
  | {
      kind: "answer";
      sessionId: string;
      from?: PeerCandidate;
      label?: string;
      signal: Uint8Array;
    }
  | { kind: "connected"; sessionId: string; nodeId: string };

/**
 * Fin d'une session portée par l'application : lien ouvert avec `nodeId`, ou échec (`reason` :
 * offre expirée, annulée, refusée, délai dépassé…).
 */
export interface SessionSettled {
  sessionId: string;
  nodeId?: string;
  reason?: string;
}

/** Utilisateur connu du maillage et ses nœuds. */
export interface UserEntry {
  userId: string;
  /** Clé publique de l'utilisateur (`userId` en est l'empreinte). */
  publicKey: PublicKeyJwk;
  /** Métadonnées du profil le plus récent vu parmi ses nœuds. */
  metadata: UserMetadata;
  /** Ce profil, signé par la clé de l'utilisateur : il se vérifie seul (`verifyProfile`). */
  profile: UserProfile;
  nodeIds: string[];
  /**
   * Confiance acquise : l'un de ses nœuds est pair direct de ce nœud depuis `rate.strangerMs`.
   * Le carnet la range, pour qu'elle survive au redémarrage.
   */
  trusted?: boolean;
}
