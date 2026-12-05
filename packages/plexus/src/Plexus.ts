import type { Observable, ObservableValue } from "@efficimo/observable";
import type {
  DropReason,
  HookFn,
  HookName,
  NodeEntry,
  PlexusConfig,
  PlexusEnvelope,
  Stamps,
} from "./types.js";

export class Plexus {
  // État réactif — appelé immédiatement avec la valeur courante puis à chaque changement
  readonly nodes!: ObservableValue<Record<string, NodeEntry>>;
  readonly capacity!: ObservableValue<{ freeSlots: number; publishing: boolean }>;
  readonly gatewayState!: ObservableValue<{ isGateway: boolean; tabId: string }>;

  // Événements ponctuels — pairs
  readonly onPeerConnecting!: Observable<{ nodeId: string }>;
  readonly onPeerConnected!: Observable<{ nodeId: string; latency: number; local: boolean }>;
  readonly onPeerSuspected!: Observable<{ nodeId: string; failCount: number }>;
  readonly onPeerFailed!: Observable<{ nodeId: string; reason: string }>;
  readonly onPeerReconnecting!: Observable<{ nodeId: string; attempt: number; nextRetry: number }>;
  readonly onPeerLost!: Observable<{ nodeId: string }>;

  // Événements ponctuels — messages
  readonly onMessageReceived!: Observable<{ stamps: Stamps; body: unknown }>;
  readonly onMessageForwarded!: Observable<{
    msgId: string;
    from: string;
    to: string;
    hops: string[];
  }>;
  readonly onMessageDropped!: Observable<{ msgId: string; reason: DropReason }>;
  readonly onMessagePending!: Observable<{
    envelope: PlexusEnvelope;
    reason: "noRoute" | "peerFailed";
  }>;
  readonly onMessageExpired!: Observable<{
    envelope: PlexusEnvelope;
    attempts: number;
    age: number;
  }>;
  readonly onRequest!: Observable<{
    stamps: Stamps;
    body: unknown;
    reply: (body: unknown) => void;
  }>;
  readonly onResponse!: Observable<{
    requestId: string;
    stamps: Stamps;
    body: unknown;
    latency: number;
  }>;

  // Événements ponctuels — beacon et mesh
  readonly onBeaconPublished!: Observable<{ freeSlots: number }>;
  readonly onBeaconWithdrawn!: Observable<{ reason: string }>;
  readonly onMeshProposed!: Observable<{ targetNodeId: string }>;
  readonly onMeshAccepted!: Observable<{ targetNodeId: string }>;
  readonly onGatewayElected!: Observable<{ tabId: string }>;
  readonly onGatewayLost!: Observable<{ tabId: string }>;

  constructor(_config: PlexusConfig) {
    // TODO: instancier et câbler tous les modules internes :
    //   GatewayManager, Router, RouteAuditor, Connection pool, ConnectionRecovery,
    //   MessageForwarder, PendingQueue, PendingReconciler,
    //   TopologyController, BeaconController, LobbyObserver, Scheduler
    //
    // TODO(@efficimo/cipher): générer la paire de clés ECDH P-256 du nœud
    //   const { publicKey, privateKey } = await crypto.subtle.generateKey(
    //     { name: "ECDH", namedCurve: "P-256" },
    //     false,        // privateKey non exportable — ne sort jamais du nœud
    //     ["deriveKey"]
    //   )
    //   stocker privateKey en mémoire (jamais sérialisé)
    //   exporter publicKey en JsonWebKey pour distribution (BeaconEntry + STATE_UPDATE)
    throw new Error("TODO: implement Plexus constructor");
  }

  async join(): Promise<void> {
    // TODO: publier beacon, rejoindre le lobby, démarrer le Scheduler
    // TODO(@efficimo/cipher): inclure publicKey dans BeaconEntry lors de la publication
    //   → les nœuds qui nous rejoignent connaissent notre clé dès le premier contact
    // TODO: sur visibilitychange=visible + navigator.online → scheduler.reconcileAll()
    throw new Error("TODO: implement Plexus.join");
  }

  async send(options: { to: string; type: string; body?: unknown }): Promise<void> {
    // TODO: créer l'enveloppe avec msgId (crypto.randomUUID), emitAt, hops:[myNodeId]
    // TODO(@efficimo/cipher): chiffrer body avec la clé publique ECDH du destinataire
    //   Algorithme ECIES :
    //   1. Générer une paire ECDH éphémère (jetée après envoi)
    //   2. Dériver shared secret : ECDH(ephemeralPrivKey, nodes[to].publicKey)
    //   3. Dériver clé AES-GCM depuis le shared secret (HKDF)
    //   4. Chiffrer : cipher.encrypt(JSON.stringify(body), aesKey)
    //   5. Sérialiser : { epk: ephemeralPublicKey, ct: ciphertext } → JSON → body
    //   Si nodes[to].publicKey absent → envoyer en clair avec warning
    // TODO: appeler MessageForwarder.forward()
    throw new Error("TODO: implement Plexus.send");
  }

  async broadcast(options: { type: string; body?: unknown }): Promise<void> {
    // TODO: créer l'enveloppe avec stamps.to = "broadcast"
    // Chiffrement : NON — broadcast n'a pas de destinataire unique, body reste en clair
    // Si config.encryptBroadcast === true (opt-in) : nécessite une clé symétrique
    // partagée par le réseau — hors scope initial, non implémenté
    throw new Error("TODO: implement Plexus.broadcast");
  }

  async request<T = unknown>(options: {
    to: string;
    type: string;
    body?: unknown;
    timeout?: number;
  }): Promise<T> {
    // TODO: générer requestId, enregistrer dans pendingRequests avec timer timeout
    // TODO: envoyer l'enveloppe avec stamps.requestId
    // TODO: résoudre/rejeter la Promise à réception de stamps.replyTo correspondant
    throw new Error("TODO: implement Plexus.request");
  }

  hook<T>(_event: HookName, _fn: HookFn<T>): void {
    // TODO: enregistrer l'intercepteur dans la map de hooks
    throw new Error("TODO: implement Plexus.hook");
  }

  async leave(): Promise<void> {
    // TODO: retirer le beacon, fermer toutes les connexions, arrêter le Scheduler
    throw new Error("TODO: implement Plexus.leave");
  }
}
