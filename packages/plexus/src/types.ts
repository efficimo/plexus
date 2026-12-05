import type { BeaconProvider } from "./beacon/BeaconProvider.js";

export interface NodeIdentity {
  nodeId: string;
  userId: string;
}

export type DirectNodeState = "connecting" | "connected" | "suspected" | "failed" | "lost";
export type IndirectNodeState = "active" | "stale" | "expired";
export type NodeState = DirectNodeState | IndirectNodeState;

export type DropReason = "loop" | "maxHops" | "expired" | "noRoute" | "peerFailed";

export interface DirectConnection {
  type: "direct";
  state: DirectNodeState;
  channel: RTCDataChannel;
  failCount: number;
  nextRetry?: number;
  retryDelay?: number;
  stabilizedAt?: number;
}

export interface IndirectConnection {
  type: "indirect";
  via: string;
}

export interface NodeEntry {
  nodeId: string;
  userId: string;
  distance: number;
  latency: number;
  freeSlots: number;
  lastSeen: number;
  local: boolean;
  // Clé publique ECDH P-256 — gossippée via STATE_UPDATE
  // Utilisée par @efficimo/cipher pour chiffrer les body des messages unicast
  // destinés à ce nœud (ECIES : ECDH éphémère + AES-GCM)
  publicKey?: JsonWebKey;
  connection: DirectConnection | IndirectConnection;
}

export interface RoutingEntry {
  nextHop: string;
  distance: number;
  latency: number;
  freeSlots: number;
  lastSeen: number;
  // Clé publique ECDH P-256 propagée dans le gossip
  // TODO: inclure dans STATE_UPDATE (Router.applySplitHorizon)
  publicKey?: JsonWebKey;
}

export interface Stamps<T extends string = string> {
  from: string;
  to: string;
  type: T;
  requestId?: string;
  replyTo?: string;
}

export interface PlexusEnvelope<T extends string = string> {
  msgId: string;
  maxHops: number;
  hops: string[];
  emitAt: number;
  stamps: Stamps<T>;
  body: unknown;
}

export interface PendingMessage<T extends string = string> {
  envelope: PlexusEnvelope<T>;
  queuedAt: number;
  attempts: number;
}

export interface PendingRequest {
  resolve: (body: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  sentAt: number;
}

export type HookName = "before:forward" | "before:send" | "before:connect" | "before:publish";

export type HookFn<T> = (value: T) => T | null;

export interface PlexusConfig {
  identity: NodeIdentity;
  beacon: BeaconProvider;
  // Connexions directes
  maxDirect?: number;
  publishMinFree?: number;
  lobbySlotThresh?: number;
  lobbyJoinPollInterval?: number;
  reserve?: number;
  // Santé des pairs
  failThreshold?: number;
  maxRetries?: number;
  retryDelayInit?: number;
  retryDelayMax?: number;
  // Gateway Tab
  gatewayHeartbeat?: number;
  gatewayTimeout?: number;
  // Routage
  defaultMaxHops?: number;
  staleThreshold?: number;
  expireThreshold?: number;
  stateUpdateInterval?: number;
  // Maillage intelligent
  meshFreqThreshold?: number;
  meshWindow?: number;
  hotSlots?: number;
  diversitySlots?: number;
  minDiversity?: number;
  reconcileTicksPerWindow?: number;
  meshHysteresis?: number;
  // Déduplication
  seenMessagesMax?: number;
  // File d'attente pendante
  pendingTtl?: number;
  pendingMaxSize?: number;
  pendingRetryInterval?: number;
  pendingMaxAttempts?: number;
  // Request/response
  requestTimeout?: number;
  // Serveurs ICE
  iceServers?: RTCIceServer[];
  // Chiffrement bout-en-bout (@efficimo/cipher)
  // Les body unicast sont chiffrés avec la clé publique ECDH du destinataire (ECIES).
  // Les broadcasts restent en clair — pas de destinataire unique.
  encryptBroadcast?: boolean; // défaut : false
  // Récupération
  recoveryInterval?: number;
  recoveryParallelism?: number;
  // Beacon
  beaconReconcileInterval?: number;
  beaconTtl?: number;
  lobbyCacheTtl?: number;
  // Scheduler
  tickMs?: number;
}
