import type { BeaconProvider } from "./beacon/BeaconProvider.js";
import type { PlexusIdentity, PublicKeyJwk } from "./identity/PlexusIdentity.js";
import type { PeerTransport } from "./transport/PeerTransport.js";

/** `connecting` : signalisation en cours ; `connected` : lien direct ouvert. */
export type PeerState = "connecting" | "connected";

/** Un pair connu du nœud. Pour l'instant, seuls les pairs directs (distance 1) existent. */
export interface NodeEntry {
  nodeId: string;
  userId: string;
  distance: number;
  state: PeerState;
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
  maxHops: number;
  hops: string[];
  emitAt: number;
  stamps: Stamps<T>;
  body: unknown;
}

export interface PlexusConfig {
  /** Identité cryptographique du nœud : son `nodeId` est l'empreinte de sa clé publique. */
  identity: PlexusIdentity;
  /** Nom affiché aux autres nœuds (non authentifié au-delà de la signature du nœud). */
  userId: string;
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
}

// --- Types internes réservés aux phases suivantes (routage, file pendante) ---

export type DropReason = "loop" | "maxHops" | "expired" | "noRoute" | "peerFailed";

export interface RoutingEntry {
  nextHop: string;
  distance: number;
  latency: number;
  freeSlots: number;
  lastSeen: number;
}

export interface PendingMessage<T extends string = string> {
  envelope: PlexusEnvelope<T>;
  queuedAt: number;
  attempts: number;
}
